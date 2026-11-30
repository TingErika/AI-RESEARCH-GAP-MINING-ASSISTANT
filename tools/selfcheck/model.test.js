/* 自测：model.js（统一接口和按剧本返回的模拟实现） */
import test from "node:test";
import assert from "node:assert/strict";
import { createModel, createMockModel, ModelError, isModelError, OUTCOME } from "../../web/app/core/model.js";

const req = (text) => ({ messages: [{ role: "user", content: text }] });

test("默认是模拟实现：正常返回，带用量（token 数）和用时", async () => {
  const m = createModel();
  assert.equal(m.provider, "mock");
  const r = await m.chat(req("你好，共 4 个字"));
  assert.equal(r.ok, true);
  assert.equal(r.content, "模拟结果");
  assert.equal(r.outcome, OUTCOME.OK);
  assert.deepEqual(r.usage, { inputTokens: 9, outputTokens: 4 });   /* 模拟实现：1 个字符算 1 个 token，9 个字符 */
  assert.equal(typeof r.elapsedMs, "number");
  assert.equal(r.model, "mock");
  const v = await m.vision({ messages: [{ role: "user", content: [{ type: "text", text: "这一页写了什么" }] }], images: ["data:image/png;base64,AAAA"] });
  assert.equal(v.usage.inputTokens, "这一页写了什么".length + "data:image/png;base64,AAAA".length);
  assert.equal(v.usage.outputTokens, 4);
});

test("剧本：第几次调用给哪一种结果（数组写法）", async () => {
  const m = createMockModel({ script: [OUTCOME.ERROR, OUTCOME.RATE_LIMIT, OUTCOME.INVALID, OUTCOME.EMPTY] });
  const e1 = await m.chat(req("1")).catch(e => e);
  assert.ok(e1 instanceof ModelError);
  assert.equal(e1.kind, "error");
  assert.equal(e1.status, 500);
  const e2 = await m.chat(req("2")).catch(e => e);
  assert.equal(e2.kind, "rate_limit");
  assert.equal(e2.status, 429);
  const r3 = await m.chat(req("3"));
  assert.equal(r3.ok, true);
  assert.equal(r3.outcome, "invalid");
  assert.equal(r3.content, "{}");
  const r4 = await m.chat(req("4"));
  assert.equal(r4.outcome, "empty");
  assert.equal(r4.content, "");
  const r5 = await m.chat(req("5"));
  assert.equal(r5.outcome, "ok", "超出剧本的调用正常返回");
  assert.equal(m.calls.length, 5);
  assert.deepEqual(m.calls.map(c => c.outcome), ["error", "rate_limit", "invalid", "empty", "ok"]);
  assert.equal(m.calls[0].kind, "chat");
});

test("剧本：对象写法（default 加 at），chat 和 vision 合着数", async () => {
  const m = createMockModel({ script: { default: OUTCOME.OK, at: { 2: OUTCOME.TIMEOUT, 3: OUTCOME.INVALID } }, invalidContent: '{"title":""}' });
  const r1 = await m.chat(req("a"));
  assert.equal(r1.outcome, "ok");
  const p2 = m.vision(req("b"));
  const settled = await Promise.race([p2.then(() => "resolved", () => "rejected"), new Promise(r => setTimeout(() => r("pending"), 20))]);
  assert.equal(settled, "pending", "超时的调用一直不返回，由调度器按超时处理");
  const r3 = await m.chat(req("c"));
  assert.equal(r3.outcome, "invalid");
  assert.equal(r3.content, '{"title":""}');
  const r4 = await m.vision(req("d"));
  assert.equal(r4.outcome, "ok");
  assert.deepEqual(m.calls.map(c => [c.kind, c.outcome]), [["chat", "ok"], ["vision", "timeout"], ["chat", "invalid"], ["vision", "ok"]]);
});

test("报错的内容可以配置；ModelError 可以识别", async () => {
  const m = createMockModel({ script: { default: OUTCOME.ERROR }, errorStatus: 503 });
  const e = await m.chat(req("x")).catch(e => e);
  assert.equal(e.status, 503);
  assert.match(e.message, /503/);
  assert.equal(isModelError(e), true);
  assert.equal(isModelError(new Error("x")), false);
  assert.equal(e.retryable, true);
});

test("等待和计时可以注入（delayMs、sleep、now）", async () => {
  let clock = 0;
  const slept = [];
  const m = createMockModel({ delayMs: 500, sleep: async ms => { slept.push(ms); clock += ms; }, now: () => clock });
  const r = await m.chat(req("x"));
  assert.deepEqual(slept, [500]);
  assert.equal(r.elapsedMs, 500);
  const m2 = createMockModel({ estimateTokens: text => Math.ceil(text.length / 2), content: "12345678" });
  assert.deepEqual((await m2.chat(req("abcd"))).usage, { inputTokens: 2, outputTokens: 4 });
});

test("不是 mock 的厂商：这一段还没接，直接报错", () => {
  assert.throws(() => createModel({ provider: "real" }), /不支持的模型厂商/);
});
