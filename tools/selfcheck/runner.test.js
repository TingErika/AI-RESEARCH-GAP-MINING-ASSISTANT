/* 自测：runner.js（调度器：停止和继续、超时、自动重新请求、限流降并发；时间用注入的假时钟，不用真等） */
import test from "node:test";
import assert from "node:assert/strict";
import { createRunner, LIMITS, createRealClock } from "../../web/app/core/runner.js";
import { createMockModel, ModelError } from "../../web/app/core/model.js";
import { createFakeClock, flush } from "./helpers.js";

const hang = () => new Promise(() => {});
const err = (kind, extra = {}) => Object.assign(new Error(kind), { kind, ...extra });

test("默认数字就是 P38 写的", () => {
  assert.equal(LIMITS.timeoutMs, 180 * 1000);
  assert.equal(LIMITS.draftTimeoutMs, 600 * 1000);
  assert.deepEqual([...LIMITS.retryDelaysMs], [10 * 1000, 30 * 1000, 60 * 1000]);
  assert.equal(LIMITS.maxRetries, 3);
  const c = createRealClock();
  assert.equal(typeof c.now, "function");
  assert.equal(typeof c.setTimer, "function");
});

test("同时最多处理 2 件：6 件都做完，最多同时 2 件，用时 3 轮", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ concurrency: 2, clock });
  let active = 0, maxActive = 0;
  const mk = id => ({ id, run: async () => { active++; maxActive = Math.max(maxActive, active); await clock.sleep(100); active--; return id; } });
  const ps = [1, 2, 3, 4, 5, 6].map(i => runner.add(mk("t" + i)));
  await clock.runAll();
  const rs = await Promise.all(ps);
  assert.equal(maxActive, 2);
  assert.ok(rs.every(r => r.ok));
  assert.equal(clock.time, 300);
  assert.equal(runner.state().done, 6);
  assert.equal(runner.state().failed.length, 0);
  assert.deepEqual(runner.events.filter(e => e.type === "task-done").map(e => e.id), ["t1", "t2", "t3", "t4", "t5", "t6"]);
});

test("停止：不再发新的请求，已经发出的等它返回、结果保存；继续：从没做完的接着做", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ concurrency: 2, clock });
  const started = [];
  const mk = id => ({ id, run: async () => { started.push(id); await clock.sleep(100); return id; } });
  const ps = [1, 2, 3, 4, 5].map(i => runner.add(mk("t" + i)));
  await flush();
  assert.deepEqual(started, ["t1", "t2"]);
  runner.stop();
  assert.equal(runner.stopped, true);
  await clock.advance(100);
  await runner.whenIdle();
  /* 发出去的两件已经返回并保存；后面三件没有开始 */
  assert.deepEqual(started, ["t1", "t2"]);
  assert.equal(runner.result("t1").ok, true);
  assert.equal(runner.result("t2").ok, true);
  assert.equal(runner.result("t3"), null);
  const s = runner.state();
  assert.equal(s.stopped, true);
  assert.equal(s.active, 0);
  assert.equal(s.queued, 3);
  assert.equal(s.done, 2);
  await clock.runAll();
  assert.deepEqual(started, ["t1", "t2"], "停止期间时间走过也不开始新的");
  assert.equal(runner.events.filter(e => e.type === "request").length, 2, "停止以后没有再发新的请求");
  /* 继续 */
  runner.resume();
  assert.equal(runner.stopped, false);
  await clock.runAll();
  const rs = await Promise.all(ps);
  assert.ok(rs.every(r => r.ok));
  assert.deepEqual(started, ["t1", "t2", "t3", "t4", "t5"]);
  assert.equal(runner.events.filter(e => e.type === "request").length, 5);
  assert.deepEqual(runner.events.filter(e => ["stopped", "resumed"].includes(e.type)).map(e => e.type), ["stopped", "resumed"]);
  assert.equal(runner.state().done, 5);
});

test("等重新请求的时候按了停止：等继续以后才发第二次", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock, retryDelaysMs: [10000] });
  let calls = 0;
  const p = runner.add({ id: "r", run: async () => { calls++; if (calls === 1) throw err("error"); return "ok"; } });
  await flush();
  assert.equal(calls, 1);
  runner.stop();
  await clock.advance(10000);
  assert.equal(calls, 1, "停止期间不发新的请求");
  await runner.whenIdle();
  runner.resume();
  await clock.runAll();
  const r = await p;
  assert.equal(calls, 2);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
});

test("超时：一直不返回的请求按 180 秒算超时，自动重新请求 3 次（间隔 10、30、60 秒），仍不行按失败处理", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  const signals = [];
  const p = runner.add({ id: "t", run: ({ signal }) => { signals.push(signal); return hang(); } });
  await flush();
  assert.equal(runner.state().active, 1);
  await clock.runAll();
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, "timeout");
  assert.equal(r.attempts, 4);
  assert.equal(clock.time, 180000 + 10000 + 180000 + 30000 + 180000 + 60000 + 180000);
  assert.equal(signals.length, 4);
  assert.ok(signals.every(s => s.aborted), "超时的时候通知请求中止");
  const retries = runner.events.filter(e => e.type === "retry");
  assert.deepEqual(retries.map(e => [e.delayMs, e.kind, e.at]), [[10000, "timeout", 180000], [30000, "timeout", 370000], [60000, "timeout", 580000]]);
  assert.equal(runner.events.filter(e => e.type === "attempt").length, 4);
  const failed = runner.events.find(e => e.type === "task-failed");
  assert.equal(failed.kind, "timeout");
  assert.equal(failed.at, 820000);
});

test("写初稿那一次请求的超时是 600 秒", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  const p = runner.add({ id: "d", kind: "draft", run: () => hang() });
  await flush();
  await clock.runAll();
  const r = await p;
  assert.equal(r.error.kind, "timeout");
  assert.equal(runner.events.find(e => e.type === "retry").at, 600000);
});

test("报错后自动重新请求，第三次成功：一共 3 次，结果照常", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  const model = createMockModel({ script: ["error", "error"] });
  const p = runner.add({ id: "a", run: () => model.chat({ messages: [{ role: "user", content: "x" }] }) });
  await clock.runAll();
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.result.content, "模拟结果");
  assert.equal(r.attempts, 3);
  assert.equal(clock.time, 10000 + 30000);
  assert.equal(model.calls.length, 3);
});

test("内容不合格：不采用这一次的结果，自动重新请求；下一次合格就用", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  let n = 0;
  const p = runner.add({
    id: "v",
    run: async () => ({ title: n++ === 0 ? "" : "题目" }),
    validate: v => (v.title ? true : { ok: false, reason: "缺题目" }),
  });
  await clock.runAll();
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
  assert.equal(r.result.title, "题目");
  assert.equal(runner.events.find(e => e.type === "retry").kind, "invalid");
  /* validate 抛异常也算不合格 */
  const p2 = runner.add({ id: "v2", run: async () => ({}), validate: () => { throw new Error("格式读不出来"); } });
  await clock.runAll();
  const r2 = await p2;
  assert.equal(r2.ok, false);
  assert.equal(r2.error.kind, "invalid");
  assert.equal(r2.attempts, 4);
  assert.match(r2.error.message, /格式读不出来/);
  /* 一直不合格，3 次以后按失败处理 */
  const p3 = runner.add({ id: "v3", run: async () => ({ title: "" }), validate: v => v.title === "有" });
  await clock.runAll();
  assert.equal((await p3).attempts, 4);
  assert.equal((await p3).error.kind, "invalid");
});

test("限流（429）：自动降低同时处理的数量（减半，最少 1），等一会儿再试，最后成功", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ concurrency: 4, clock });
  assert.equal(runner.concurrency, 4);
  let n = 0;
  const ps = [
    runner.add({ id: "a", run: async () => { n++; if (n <= 2) throw new ModelError("rate_limit", { status: 429 }); return "ok"; } }),
    runner.add({ id: "b", run: async () => { await clock.sleep(100); return "ok"; } }),
    runner.add({ id: "c", run: async () => { await clock.sleep(100); return "ok"; } }),
    runner.add({ id: "d", run: async () => { await clock.sleep(100); return "ok"; } }),
  ];
  await flush();
  assert.equal(runner.concurrency, 2, "第一次 429 以后 4 → 2");
  await clock.advance(10000);
  assert.equal(runner.concurrency, 1, "第二次 429 以后 2 → 1");
  const rl = runner.events.filter(e => e.type === "rate-limit");
  assert.deepEqual(rl.map(e => [e.id, e.concurrency]), [["a", 2], ["a", 1]]);
  await clock.runAll();
  const rs = await Promise.all(ps);
  assert.ok(rs.every(r => r.ok));
  assert.equal(rs[0].attempts, 3);
  assert.deepEqual(runner.state().failed, []);
});

test("不该重新请求的错误（retryable 为 false）：一次就按失败处理", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  const p = runner.add({ id: "f", run: async () => { throw err("error", { retryable: false, message: "Key 无效" }); } });
  await clock.runAll();
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.attempts, 1);
  assert.equal(r.error.message, "Key 无效");
  assert.equal(runner.events.filter(e => e.type === "retry").length, 0);
  assert.equal(runner.state().failed[0].id, "f");
});

test("没有 kind 的普通异常按「报错」处理，会重新请求", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock, retryDelaysMs: [1000] });
  let n = 0;
  const p = runner.add({ id: "u", run: async () => { if (++n < 2) throw new Error("网络断了"); return 1; } });
  await clock.runAll();
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
  assert.equal(runner.events.find(e => e.type === "retry").kind, "error");
});

test("队列做完以后还能再加；任务编号重复会报错；没有 run 函数会报错", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  const p1 = await runner.add({ id: "x", run: async () => 1 });
  assert.equal(p1.ok, true);
  await runner.whenIdle();
  const p2 = runner.add({ id: "y", run: async () => 2 });
  await clock.runAll();
  assert.equal((await p2).result, 2);
  assert.throws(() => runner.add({ id: "y", run: async () => 3 }), /重复/);
  assert.throws(() => runner.add({ id: "z" }), TypeError);
  assert.equal(runner.state().elapsedMs >= 0, true);
});

test("监听器收到的事件和 events 里记的一致；监听器抛错不影响调度", async () => {
  const clock = createFakeClock();
  const runner = createRunner({ clock });
  const seen = [];
  runner.on(e => { seen.push(e.type); throw new Error("监听器出错"); });
  const p = runner.add({ id: "e", run: async () => "ok" });
  await clock.runAll();
  assert.equal((await p).ok, true);
  assert.deepEqual(seen, ["attempt", "request", "task-done"]);
  assert.deepEqual(runner.events.map(e => e.type), ["attempt", "request", "task-done"]);
});
