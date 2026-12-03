/* 自测：process.js 第一部分（顺序、正常流程、用量和费用、预计剩余时间、停止和继续、设置锁、重试、不带它继续、新增的篇、刷新恢复；时间用假时钟） */
import test from "node:test";
import assert from "node:assert/strict";
import { createPipeline, storeAdapter, sortByPages, estimateEtaMs, settingsFingerprint, RUN_STATUS, PROC, PROC_TEXT, RESUME_CONFIRM_MSG, LOCK_MSG } from "../../web/app/core/process.js";
import { createMockCardModel } from "../../web/app/core/mock-cards.js";
import { createStore } from "../../web/app/core/store.js";
import { READ_STATUS } from "../../web/app/core/pdf-text.js";
import { createFakeClock, createFakeIdb, createFakeLocalStorage, flush } from "./helpers.js";

const zh = n => Array.from({ length: 6 }, (_, i) => `这是第 ${n} 页的第 ${i + 1} 句话，讲的是人工智能对就业的影响。`).join("");
function mkDoc(id, pageCount, extra = {}) {
  return { id, name: id + ".pdf", pageCount, status: READ_STATUS.TEXT, reason: null, ocrPages: [], pages: Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, text: zh(i + 1) })), ...extra };
}
const entry = d => ({ id: d.id, name: d.name, pageCount: d.pageCount, status: d.status, ocrPages: d.ocrPages });
function setup({ docs = [], scenario, byName, concurrency = 3, delayMs = 0, limits, prices, store, ocr, retryDelaysMs, model } = {}) {
  const clock = createFakeClock();
  const m = model || createMockCardModel({ scenario, byName, sleep: clock.sleep, now: clock.now, delayMs });
  const db = Object.fromEntries(docs.map(d => [d.id, d]));
  const p = createPipeline({ model: m, getDoc: async id => db[id] || null, clock, concurrency, limits, prices, store, ocr, retryDelaysMs });
  return { p, model: m, clock, db };
}
const types = (p, t) => p.events.filter(e => e.type === t);
const memStore = () => { const s = {}; return { s, loadRun: async () => s.run ?? null, saveRun: async v => { s.run = structuredClone(v); }, loadCards: async () => structuredClone(s.cards || {}), saveCard: async (id, c) => { (s.cards ||= {})[id] = structuredClone(c); }, loadUsage: async () => s.usage ?? null, saveUsage: async v => { s.usage = structuredClone(v); } }; };

test("处理顺序（P37）：页数少的先，超过 50 页的排最后；一样多按文件名", async () => {
  const docs = [mkDoc("a", 30), mkDoc("b", 5), mkDoc("c", 120), mkDoc("d", 12), mkDoc("e", 5)];
  assert.deepEqual(sortByPages(docs.map(entry)).map(x => x.id), ["b", "e", "d", "a", "c"]);
  const { p, clock } = setup({ docs, concurrency: 1 });
  p.enqueue(docs.map(entry));
  p.start();
  await clock.runAll();
  await p.whenIdle();
  assert.deepEqual(types(p, "start").map(e => e.docId), ["b", "e", "d", "a", "c"]);
});

test("正常处理完：每篇已完成、卡片 5 项都核实、进度数据和 P34 的用词、状态「处理结束」", async () => {
  const docs = [mkDoc("a", 3), mkDoc("b", 4), mkDoc("c", 2)];
  const { p, clock } = setup({ docs, concurrency: 2 });
  p.enqueue(docs.map(entry));
  assert.equal(p.progress().status, RUN_STATUS.IDLE);
  p.start({ vendor: "mock", model: "m", key: "k" });
  await clock.runAll();
  await p.whenIdle();
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  for (const d of docs) {
    const it = p.item(d.id);
    assert.equal(it.proc, PROC.DONE);
    const c = p.card(d.id);
    assert.equal(c.items.length, 5);
    assert.equal(c.verifiedCount, 5);
    assert.equal(c.tooFewEvidence, false);
    assert.equal(c.evidenceNote, "");
    assert.ok(c.items.every(i => i.status === "已核实" && i.page >= 1 && i.page <= d.pageCount));
    assert.ok(it.busyMs >= 0);
  }
  const g = p.progress();
  assert.equal(g.statusText, "处理结束");
  assert.equal(g.total, 3);
  assert.equal(g.done, 3);
  assert.equal(g.failed, 0);
  assert.equal(g.remaining, 0);
  assert.equal(g.pendingNew, 0);
  assert.equal(g.etaMs, 0);
  assert.equal(g.canEditSettings, true);
  assert.equal(g.procText.a, PROC_TEXT.done);
  assert.deepEqual(types(p, "finished").length, 1);
  assert.deepEqual(Object.keys(p.cards()).sort(), ["a", "b", "c"]);
});

test("用量和费用（TB107）：每篇的用量从模型返回里取，累计是总和；模拟接口用「测试用」假单价算钱；真实模式没有厂商时写「还没有算」", async () => {
  const docs = [mkDoc("a", 3), mkDoc("b", 4)];
  const { p, clock, model } = setup({ docs });
  p.enqueue(docs.map(entry)); p.start(); await clock.runAll(); await p.whenIdle();
  const u = p.usageReport();
  assert.equal(u.total.requests, 2);
  assert.equal(u.perDoc.a.requests, 1);
  assert.equal(u.total.inputTokens, model.calls.reduce((s, c) => s + c.request.messages[0].content.length + c.request.messages[1].content.length, 0));
  assert.equal(u.total.outputTokens, u.perDoc.a.outputTokens + u.perDoc.b.outputTokens);
  assert.equal(u.total.inputTokens, u.perDoc.a.inputTokens + u.perDoc.b.inputTokens);
  assert.match(u.prices.label, /测试用/);
  assert.equal(u.priceText, u.prices.label);
  const want = (u.total.inputTokens + 2 * u.total.outputTokens) / 1e6;
  assert.equal(u.total.costYuan, want);
  assert.equal(u.perDoc.a.costYuan, (u.perDoc.a.inputTokens + 2 * u.perDoc.a.outputTokens) / 1e6);
  /* 真实模式：厂商不是 mock、没有单价表 */
  const real = setup({ docs: [mkDoc("r", 2)], model: { provider: "real", chat: model.chat } });
  real.p.enqueue([entry(mkDoc("r", 2))]); real.p.start(); await real.clock.runAll(); await real.p.whenIdle();
  const ru = real.p.usageReport();
  assert.equal(ru.total.costYuan, null);
  assert.equal(ru.total.costText, "还没有算");
  assert.equal(ru.priceText, "还没有算");
  assert.equal(ru.prices, null);
  /* 自己传单价表就用传的 */
  const custom = { label: "自定义", inputPerMillion: 10, outputPerMillion: 20 };
  const cp = setup({ docs: [mkDoc("r", 2)], model: { provider: "real", chat: model.chat }, prices: custom });
  cp.p.enqueue([entry(mkDoc("r", 2))]); cp.p.start(); await cp.clock.runAll(); await cp.p.whenIdle();
  assert.equal(cp.p.usageReport().prices.label, "自定义");
});

test("预计剩余时间（TB107）：还没有完成的篇时估不出来；有以后按平均每篇用时 × 剩余 ÷ 同时处理的篇数", async () => {
  assert.equal(estimateEtaMs({ done: 0, remaining: 3, avgMs: 0, concurrency: 3 }), null);
  assert.equal(estimateEtaMs({ done: 2, remaining: 0, avgMs: 100, concurrency: 3 }), 0);
  assert.equal(estimateEtaMs({ done: 2, remaining: 6, avgMs: 1000, concurrency: 3 }), 2000);
  assert.equal(estimateEtaMs({ done: 2, remaining: 2, avgMs: 1000, concurrency: 3 }), 1000, "剩 2 篇时同时最多 2 篇，一起做");
  const docs = ["a", "b", "c", "d"].map(x => mkDoc(x, 2));
  const { p, clock } = setup({ docs, concurrency: 1, delayMs: 100 });
  p.enqueue(docs.map(entry)); p.start();
  await flush();
  let g = p.progress();
  assert.equal(g.etaMs, null);
  assert.equal(g.etaText, "暂时估不出来");
  await clock.advance(100);
  g = p.progress();
  assert.equal(g.done, 1);
  assert.equal(g.remaining, 3);
  assert.equal(g.etaMs, 300);
  assert.equal(g.etaText, "不到 1 秒");
  assert.equal(g.avgMsPerDoc, 100);
  await clock.runAll(); await p.whenIdle();
  assert.equal(p.progress().etaText, "0 秒");
});

test("停止和继续（P3）：不再发新的请求，发出去的等它返回、结果照常保存，已出的卡片保留，状态「已停止」；继续从没做完的那一篇接着做", async () => {
  const docs = ["a", "b", "c", "d", "e"].map(x => mkDoc(x, 2));
  const { p, clock, model } = setup({ docs, concurrency: 1, delayMs: 100 });
  p.enqueue(docs.map(entry)); p.start({ vendor: "mock", model: "m", key: "k" });
  await clock.advance(100);                       /* a 做完，b 的请求已发出 */
  assert.equal(p.item("a").proc, PROC.DONE);
  assert.equal(p.item("b").proc, PROC.RUN);
  assert.equal(model.calls.length, 2);
  const r = p.stop();
  assert.equal(r.ok, true);
  assert.equal(p.run.status, RUN_STATUS.STOPPED);
  assert.equal(p.progress().statusText, "已停止");
  assert.equal(p.item("b").proc, PROC.STOPPED);
  assert.equal(p.progress().procText.b, "已停止");
  assert.ok(p.card("a"), "已出的卡片保留");
  await clock.advance(500);
  await p.whenIdle();
  assert.equal(model.calls.length, 2, "停止以后没有新的请求");
  assert.equal(p.item("b").proc, PROC.DONE, "发出去的请求等它返回，结果保存");
  assert.equal(p.item("c").proc, PROC.WAIT);
  assert.equal(p.progress().done, 2);
  assert.equal(p.run.status, RUN_STATUS.STOPPED);
  await clock.runAll();
  assert.equal(model.calls.length, 2, "时间走过也不开始新的");
  /* 继续 */
  assert.equal(p.stop().ok, false, "不在处理中不能再停");
  const rr = p.resume();
  assert.equal(rr.ok, true);
  assert.equal(p.run.status, RUN_STATUS.RUNNING);
  assert.equal(p.progress().procText.b, "已完成");
  await clock.runAll(); await p.whenIdle();
  assert.equal(model.calls.length, 5);
  assert.ok(docs.every(d => p.item(d.id).proc === PROC.DONE));
  assert.equal(p.item("b").attempts, 1, "b 没有重做");
  assert.deepEqual(types(p, "start").map(e => e.docId), ["a", "b", "c", "d", "e"]);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.deepEqual([types(p, "stopped").length, types(p, "resumed").length], [1, 1]);
});

test("等重新请求的时候按了停止：等继续以后才发第二次", async () => {
  const { p, clock, model } = setup({ docs: [mkDoc("a", 2), mkDoc("b", 2)], byName: { a: "rate_limit" }, concurrency: 1 });
  p.enqueue([entry(mkDoc("a", 2)), entry(mkDoc("b", 2))]); p.start();
  await clock.advance(10);                        /* a 第一次 429，进入 10 秒等待 */
  assert.equal(model.calls.length, 1);
  assert.equal(p.progress().banner, "厂商限制了调用次数，正在自动等待");
  p.stop();
  await clock.advance(120000);
  assert.equal(model.calls.length, 1, "停止期间不发新的请求");
  p.resume();
  await clock.runAll(); await p.whenIdle();
  assert.equal(model.calls.length, 3);
  assert.equal(p.item("a").proc, PROC.DONE);
  assert.equal(p.progress().banner, "", "成功以后提示撤掉");
});

test("处理进行中不能改 Key 和模型（P2）；停止后改了的，继续之前要确认，点了确定才继续", async () => {
  const docs = ["a", "b", "c"].map(x => mkDoc(x, 2));
  const { p, clock } = setup({ docs, concurrency: 1, delayMs: 100 });
  p.enqueue(docs.map(entry)); p.start({ vendor: "mock", model: "m1", key: "k1" });
  await clock.advance(100);
  assert.deepEqual(p.canEditSettings(), { allowed: false, reason: LOCK_MSG });
  assert.equal(LOCK_MSG, "处理结束后才能修改");
  assert.deepEqual(p.noteSettings({ vendor: "mock", model: "m2", key: "k1" }), { allowed: false, reason: LOCK_MSG });
  assert.equal(p.needsConfirm(), false);
  p.stop();
  assert.deepEqual(p.canEditSettings(), { allowed: true });
  assert.deepEqual(p.noteSettings({ vendor: "mock", model: "m1", key: "k1" }), { allowed: true, changed: false }, "没改不用确认");
  assert.deepEqual(p.noteSettings({ vendor: "mock", model: "m2", key: "k1" }), { allowed: true, changed: true });
  assert.equal(p.needsConfirm(), true);
  assert.equal(p.progress().needsConfirm, true);
  const r = p.resume();
  assert.equal(r.ok, false);
  assert.equal(r.needConfirm, true);
  assert.equal(r.message, RESUME_CONFIRM_MSG);
  assert.equal(RESUME_CONFIRM_MSG, "剩下的文献将用新的模型处理，费用按新的单价算");
  assert.equal(p.run.status, RUN_STATUS.STOPPED, "没确认不继续");
  await clock.runAll();
  assert.equal(model_calls(p), 2, "没确认不发请求");
  const ok = p.resume({ confirm: true });
  assert.equal(ok.ok, true);
  assert.equal(p.needsConfirm(), false);
  await clock.runAll(); await p.whenIdle();
  assert.ok(docs.every(d => p.item(d.id).proc === PROC.DONE));
  assert.equal(types(p, "confirmed").length, 1);
  /* 没改 Key 的停止：直接继续 */
  assert.equal(p.resume().ok, false, "已结束没有可继续的");
});
function model_calls(p) { return p.events.filter(e => e.type === "runner:request").length; }

test("「重试」只重做这一篇（TB110）：失败的那篇重做，其它的不动；处理已结束的重新开始这一篇", async () => {
  let failA = true;
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2)];
  const { p, clock, model } = setup({ docs, concurrency: 1, scenario: r => (r.meta?.name === "a.pdf" && failA ? "timeout" : "ok") });
  p.enqueue(docs.map(entry)); p.start();
  await clock.runAll(); await p.whenIdle();
  assert.equal(p.item("a").proc, PROC.FAIL);
  assert.equal(p.item("a").fail.kind, "timeout");
  assert.equal(p.run.status, RUN_STATUS.FINISHED, "只剩失败的就结束");
  assert.equal(p.progress().failed, 1);
  assert.equal(p.canSkip("a"), false, "还没重试过，先不给「不带它继续」");
  const requestsBefore = model.calls.length;
  failA = false;
  assert.equal(p.retry("b").ok, false, "不是失败状态不能重试");
  assert.equal(p.retry("zz").ok, false);
  const r = p.retry("a");
  assert.equal(r.ok, true);
  assert.equal(p.run.status, RUN_STATUS.RUNNING);
  await clock.runAll(); await p.whenIdle();
  assert.equal(p.item("a").proc, PROC.DONE);
  assert.equal(p.item("a").retries, 1);
  assert.equal(p.item("a").fail, null);
  assert.equal(model.calls.length, requestsBefore + 1, "只重做了这一篇");
  assert.equal(p.item("b").attempts, 1);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  /* 停止中重试：标成等待，继续以后做 */
});

test("「不带它继续」：它保持失败、不计入剩余，其它照常结束（v0.2：Key 无效会先整批自动停下，不带它继续以后再「继续处理」）", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2)];
  const { p, clock } = setup({ docs, byName: { a: "bad_key" }, concurrency: 1 });
  p.enqueue(docs.map(entry)); p.start();
  await clock.runAll(); await p.whenIdle();
  assert.equal(p.item("a").proc, PROC.FAIL);
  assert.equal(p.run.status, RUN_STATUS.STOPPED, "第一篇 Key 无效，整批自动停下，b 还没开始");
  assert.equal(p.item("b").proc, PROC.WAIT);
  assert.equal(p.canSkip("a"), true, "Key 无效重试也没用，可以直接不带它继续");
  assert.equal(p.skip("b").ok, false, "没失败的不许");
  assert.equal(p.skip("a").ok, true);
  assert.equal(p.run.status, RUN_STATUS.STOPPED, "停着的时候不带它继续，状态还是「已停止」");
  assert.equal(p.resume().ok, true, "继续：b 接着做（a 已不带它）");
  await clock.runAll(); await p.whenIdle();
  const g = p.progress();
  assert.equal(g.total, 1);
  assert.equal(g.failed, 0);
  assert.equal(g.done, 1);
  assert.equal(g.remaining, 0);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.equal(p.item("a").proc, PROC.FAIL, "状态还是失败，页面上照常标出");
  assert.equal(g.canGoNext, true);
});

test("v0.2 Key 无效时整批自动停下：第一篇失败后不再发新的请求，状态「已停止」带原因；改好 Key 以后点「继续处理」要先确认，从没做完的接着做，因这个原因失败的篇也接着做", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2), mkDoc("d", 2), mkDoc("e", 2), mkDoc("f", 2)];
  const byName = { a: "bad_key" };
  const { p, clock, model } = setup({ docs, byName, concurrency: 3, delayMs: 50 });
  p.enqueue(docs.map(entry)); p.start({ vendor: "mock", model: "m", key: "k1" });
  await clock.runAll(); await p.whenIdle();
  /* 并发 3：a、b、c 同时开始；a 立刻失败就停下，b、c 是发出去的照常完成；d、e、f 不再发 */
  assert.equal(p.run.status, RUN_STATUS.STOPPED);
  assert.equal(p.run.autoStop.kind, "bad_key");
  assert.equal(p.run.autoStop.title, "Key 无效");
  assert.match(p.progress().stopReason.message, /^Key 无效。处理已自动停止/);
  assert.equal(p.item("a").proc, PROC.FAIL);
  assert.equal(p.item("b").proc, PROC.DONE);
  assert.equal(p.item("c").proc, PROC.DONE);
  assert.ok(["d", "e", "f"].every(id => p.item(id).proc === PROC.WAIT && p.item(id).requestAttempts === 0), "d、e、f 没有发请求");
  assert.equal(model.calls.length, 3, "一共只发了 3 次请求（a、b、c）");
  const g = p.progress();
  assert.equal(g.done, 2);
  assert.equal(g.failed, 1);
  assert.equal(g.remaining, 3, "d、e、f 是没做完的");
  assert.equal(g.canEditSettings, true);
  assert.equal(g.canGoNext, false);
  assert.match(g.nextHint, /^已停止：Key 无效/);
  /* 没改 Key 就点继续：没改过设置不用确认，但因 Key 无效失败的 a 接着做 → 又失败一次 → 又自动停下；同时发出去的 d、e 照常完成，f 仍没发 */
  const r0 = p.resume();
  assert.equal(r0.ok, true, JSON.stringify(r0));
  await clock.runAll(); await p.whenIdle();
  assert.equal(model.calls.length, 6, "又发了 a、d、e 三次（并发 3）");
  assert.equal(p.item("a").proc, PROC.FAIL);
  assert.equal(p.item("a").attempts, 1, "重新做算新一轮（attempts 从 0 数）");
  assert.equal(p.item("a").retries, 0, "不是使用者点的「重试」");
  assert.ok(["d", "e"].every(id => p.item(id).proc === PROC.DONE), "d、e 是发出去的，照常完成");
  assert.equal(p.item("f").requestAttempts, 0, "f 还是没有发");
  assert.equal(p.run.status, RUN_STATUS.STOPPED, "又自动停下");
  assert.equal(types(p, "requeued").length, 1, "继续时记了一次「因这个原因失败的篇接着做」");
  /* 改 Key：停止后改了设置，继续之前要确认（P2） */
  byName.a = "ok";
  assert.equal(p.noteSettings({ vendor: "mock", model: "m", key: "k2" }).changed, true);
  assert.equal(p.needsConfirm(), true);
  const r1 = p.resume();
  assert.equal(r1.ok, false);
  assert.equal(r1.needConfirm, true);
  assert.equal(r1.message, RESUME_CONFIRM_MSG);
  assert.equal(p.run.status, RUN_STATUS.STOPPED, "没点确定不继续");
  assert.equal(p.resume({ confirm: true }).ok, true);
  await clock.runAll(); await p.whenIdle();
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.ok(docs.every(d => p.item(d.id).proc === PROC.DONE), "a、f 都接着做完了");
  assert.equal(p.run.autoStop, null);
  assert.equal(p.run.settingsChanged, false);
  assert.equal(p.canGoNext(), true);
});

test("v0.2 余额不足同样整批自动停下；刷新以后保持「已停止」并带着原因，不当作被打断", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2)];
  const store = memStore();
  const { p, clock } = setup({ docs, byName: { a: "no_balance" }, concurrency: 1, store });
  p.enqueue(docs.map(entry)); p.start({ vendor: "mock", model: "m", key: "k" });
  await clock.runAll(); await p.whenIdle();
  assert.equal(p.run.status, RUN_STATUS.STOPPED);
  assert.equal(p.run.autoStop.kind, "no_balance");
  assert.equal(p.item("b").proc, PROC.WAIT, "并发 1：a 失败后 b 没有开始");
  /* 页面刷新：存下来的状态是「已停止」+ 原因，恢复以后还是停止，不是被打断 */
  const second = createPipeline({ model: createMockCardModel({ sleep: clock.sleep, now: clock.now }), getDoc: async id => docs.find(d => d.id === id) || null, clock, concurrency: 1, store });
  const r = await second.load();
  assert.equal(r.restored, true);
  assert.equal(second.run.status, RUN_STATUS.STOPPED);
  assert.equal(second.run.interrupted, false, "不是刷新打断的");
  assert.equal(second.run.autoStop?.kind, "no_balance");
  assert.equal(second.progress().stopReason.title, "Key 余额不足");
  assert.equal(second.needsConfirm(), false, "没改过设置不用确认");
});

test("处理结束以后追加的文件，点了「处理新增的 N 篇」才处理（P32）；处理进行中追加的自动接着处理", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2)];
  const { p, clock, model, db } = setup({ docs, concurrency: 1, delayMs: 100 });
  Object.assign(db, { c: mkDoc("c", 2), d: mkDoc("d", 2), e: mkDoc("e", 2) });
  p.enqueue(docs.map(entry)); p.start();
  await clock.advance(50);
  p.enqueue([entry(mkDoc("c", 2))]);
  assert.equal(p.item("c").proc, PROC.WAIT, "处理中追加的自动接着处理");
  await clock.runAll(); await p.whenIdle();
  assert.ok(["a", "b", "c"].every(id => p.item(id).proc === PROC.DONE));
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  const before = model.calls.length;
  p.enqueue([entry(mkDoc("d", 2)), entry(mkDoc("e", 2))]);
  assert.equal(p.item("d").proc, PROC.NEW);
  assert.equal(p.pendingNew(), 2);
  assert.equal(p.progress().pendingNew, 2);
  assert.equal(p.progress().procText.d, "等待");
  await clock.runAll();
  assert.equal(model.calls.length, before, "不点不处理");
  assert.equal(p.resume().ok, false);
  const r = p.processNew();
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.equal(p.run.status, RUN_STATUS.RUNNING);
  await clock.runAll(); await p.whenIdle();
  assert.equal(model.calls.length, before + 2);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.equal(p.progress().total, 5);
  assert.equal(p.processNew().ok, false);
});

test("刷新接着做（TB111、TB109）：处理状态、卡片、用量都恢复；存下来的摘录重新核对，被改过的标「未核实」；没做完的篇排在前头接着做", async () => {
  const docs = ["a", "b", "c"].map(x => mkDoc(x, 2));
  const store = createStore({ idb: createFakeIdb({ keys: { docs: "id", state: "k" } }), ls: createFakeLocalStorage() });
  const adapter = storeAdapter(store);
  const first = setup({ docs, concurrency: 1, delayMs: 100, store: adapter });
  first.p.enqueue(docs.map(entry)); first.p.start({ vendor: "mock", model: "m", key: "k" });
  await first.clock.advance(100);                    /* a 做完，b 刚开始 */
  assert.equal(first.p.item("a").proc, PROC.DONE);
  /* 模拟页面刷新：正在处理中直接存下的状态（b 处理中） */
  await adapter.saveRun(structuredClone(first.p.run));
  await adapter.saveCard("a", structuredClone(first.p.card("a")));
  const u1 = first.p.usageReport();
  await adapter.saveUsage({ total: u1.total, perDoc: u1.perDoc });
  /* 偷偷改掉存下来的一条摘录（AC21 的做法） */
  const saved = await adapter.loadCards();
  saved.a.items[1].quote = "被改过的摘录，原文里没有。";
  await adapter.saveCard("a", saved.a);
  const second = setup({ docs, concurrency: 1, delayMs: 100, store: adapter });
  assert.equal(second.p.card("a"), null, "恢复以前没有卡片");
  const r = await second.p.load();
  assert.equal(r.restored, true);
  assert.equal(r.reverified, 1);
  assert.equal(r.unfinished, 2);
  assert.equal(r.status, RUN_STATUS.STOPPED);
  assert.equal(second.p.run.interrupted, true);
  const c = second.p.card("a");
  assert.equal(c.items[1].status, "未核实", "重新核对以后被改过的标「未核实」");
  assert.equal(c.items[1].verified, false);
  assert.equal(c.verifiedCount, 4);
  assert.equal(c.items[0].status, "已核实");
  assert.equal(second.p.item("b").proc, PROC.WAIT);
  assert.equal(second.p.item("b").interrupted, true, "被打断的排在前头");
  assert.equal(second.p.progress().statusText, "已停止");
  assert.equal(r.needsConfirm, false, "没改设置不用确认");
  assert.equal(second.p.usageReport().total.requests, 1, "用量恢复");
  second.p.resume();
  await second.clock.runAll(); await second.p.whenIdle();
  assert.deepEqual(types(second.p, "start").map(e => e.docId), ["b", "c"], "从没做完的那一篇接着做");
  assert.equal(second.p.run.status, RUN_STATUS.FINISHED);
  assert.ok(["a", "b", "c"].every(id => second.p.item(id).proc === PROC.DONE));
  assert.equal(second.p.usageReport().total.requests, 3, "用量接着累计");
  const again = await store.cards.all();
  assert.equal(Object.keys(again).sort().join(), "a,b,c", "卡片都存进了存储层");
});

test("v0.2 开始处理就存盘、每篇做完也存盘：处理到一半直接刷新（没有点停止），回来恢复成「已停止、被打断」接着做，已完成的篇不重做", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2)];
  const store = memStore();
  const { p, clock } = setup({ docs, concurrency: 1, store, delayMs: 50 });
  p.enqueue(docs.map(entry));
  assert.equal((await store.loadRun())?.items?.a?.proc, PROC.WAIT, "加进清单就存了");
  p.start();
  await flush();
  assert.equal((await store.loadRun())?.status, RUN_STATUS.RUNNING, "一开始处理就存了「处理中」（请求还在路上）");
  await clock.runAll(); await flush();
  await p.whenIdle();
  const saved = await store.loadRun();
  assert.equal(saved.status, RUN_STATUS.FINISHED);
  assert.ok(["a", "b", "c"].every(id => saved.items[id].proc === PROC.DONE), "每篇做完都存了");
  /* 处理到一半：让第一篇做完、第二篇卡在请求里，这时另一条 pipeline 来恢复（相当于刷新） */
  const clock2 = createFakeClock();
  const model2 = createMockCardModel({ byName: { b: "timeout" }, sleep: clock2.sleep, now: clock2.now });
  const store2 = memStore();
  const p1 = createPipeline({ model: model2, getDoc: async id => docs.find(d => d.id === id) || null, clock: clock2, concurrency: 1, store: store2 });
  p1.enqueue(docs.map(entry)); p1.start();
  /* 只等到第一篇做完（b 的请求一直不返回，不拨时钟），这时存下来的应该是「处理中」 */
  for (let i = 0; i < 30 && p1.item("a").proc !== PROC.DONE; i++) await flush();
  const mid = await store2.loadRun();
  assert.equal(mid.status, RUN_STATUS.RUNNING, "存下来的是处理中");
  assert.equal(mid.items.a.proc, PROC.DONE, "第一篇做完已存");
  assert.ok([PROC.RUN, PROC.WAIT].includes(mid.items.b.proc), "第二篇还没做完（刚排到或者正在处理）");
  const p2 = createPipeline({ model: createMockCardModel({ sleep: clock2.sleep, now: clock2.now }), getDoc: async id => docs.find(d => d.id === id) || null, clock: clock2, concurrency: 1, store: store2 });
  const r = await p2.load();
  assert.equal(r.restored, true);
  assert.equal(p2.run.status, RUN_STATUS.STOPPED);
  assert.equal(p2.run.interrupted, true, "被刷新打断的");
  assert.equal(p2.item("a").proc, PROC.DONE, "已完成的不重做");
  assert.equal(p2.item("b").proc, PROC.WAIT, "没做完的回到等待，继续时先做它");
  p2.resume();
  await clock2.runAll(); await p2.whenIdle();
  assert.equal(p2.item("a").attempts, 1, "a 没有重做");
  assert.equal(p2.run.status, RUN_STATUS.FINISHED);
});

test("存储不足后清空并重来：新会话重新保存完整处理状态，刷新恢复不再从清单重新排队", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2)];
  const idb = createFakeIdb({ keys: { docs: "id", state: "k" } });
  const store = createStore({ idb, ls: createFakeLocalStorage() });
  const raw = storeAdapter(store);
  let full = false;
  const adapter = Object.fromEntries(Object.entries(raw).map(([key, fn]) => [key, async (...args) => {
    if (full && key.startsWith("save")) throw Object.assign(new Error("模拟存储不足"), { code: "STORAGE_FULL" });
    return fn(...args);
  }]));
  const first = setup({ docs, store: adapter, concurrency: 1 });
  first.p.enqueue(docs.map(entry)); first.p.start();
  await first.clock.runAll(); await first.p.whenIdle();
  full = true;
  first.p.enqueue([entry(mkDoc("full", 2))]);
  await flush();
  assert.equal(first.p.progress().status, RUN_STATUS.FINISHED);
  first.p.reset();
  await store.clearOnClose();
  full = false;
  const nextDocs = ["c", "d", "e", "f"].map(id => mkDoc(id, 2));
  Object.assign(first.db, Object.fromEntries(nextDocs.map(d => [d.id, d])));
  first.p.enqueue(nextDocs.map(entry)); first.p.start();
  await first.clock.runAll(); await first.p.whenIdle(); await flush();
  const saved = await raw.loadRun();
  assert.equal(saved?.status, RUN_STATUS.FINISHED, "新一轮不能只留在内存");
  assert.ok(nextDocs.every(d => saved?.items?.[d.id]?.proc === PROC.DONE));
  const restored = setup({ docs: nextDocs, store: adapter, concurrency: 1 });
  const r = await restored.p.load();
  assert.equal(r.restored, true);
  assert.ok(nextDocs.every(d => restored.p.item(d.id)?.proc === PROC.DONE));
});

test("pipeline 的参数检查；事件可以订阅；whenIdle 在发出去的请求都返回后结束", async () => {
  assert.throws(() => createPipeline({ getDoc: async () => null }), /model\.chat/);
  assert.throws(() => createPipeline({ model: { chat() {} } }), /getDoc/);
  const { p, clock } = setup({ docs: [mkDoc("a", 2)] });
  const seen = [];
  p.on(e => seen.push(e.type));
  p.enqueue([entry(mkDoc("a", 2))]);
  p.start();
  await clock.runAll();
  await p.whenIdle();
  for (const t of ["queued", "started", "start", "usage", "done", "finished", "runner:request", "runner:task-done"]) assert.ok(seen.includes(t), t);
  assert.equal(seen.includes("card-saved"), false, "没有存储层就没有 card-saved 事件");
  assert.equal(settingsFingerprint({ vendor: "v", model: "m", key: "abc" }) !== settingsFingerprint({ vendor: "v", model: "m", key: "abd" }), true);
  assert.equal(settingsFingerprint({ key: "abc" }).includes("abc"), false, "指纹里看不出 Key");
  assert.equal(p.enqueue([{ id: null }]), 0);
});
