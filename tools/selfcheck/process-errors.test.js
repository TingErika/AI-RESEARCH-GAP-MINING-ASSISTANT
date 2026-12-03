/* 自测：process.js 第二部分（自动重新请求、限流降并发、证据太少、翻译、长文献分段、各种失败、W07 的缺陷；04 的 TB108、TB109、TB110、TB118、TB120、P8、P10、P38、P39、P48、ER12、ER13、ER47、ER48） */
import test from "node:test";
import assert from "node:assert/strict";
import { createPipeline, storeAdapter, PROC, RUN_STATUS, RATE_LIMIT_BANNER, NETWORK_BANNER, REMINDER, OCR_WAIT_REASON } from "../../web/app/core/process.js";
import { createMockCardModel, SCENARIOS } from "../../web/app/core/mock-cards.js";
import { createFakeClock, createFakeIdb, createFakeLocalStorage, flush } from "./helpers.js";
import { READ_STATUS } from "../../web/app/core/pdf-text.js";
import { createStore } from "../../web/app/core/store.js";
import { MIN_VERIFIED, TOO_FEW_EVIDENCE } from "../../web/app/core/verify.js";

const AUTO_KINDS = new Set(["bad_key", "no_balance"]);

const zh = n => Array.from({ length: 6 }, (_, i) => `这是第 ${n} 页的第 ${i + 1} 句话，讲的是人工智能对就业的影响。`).join("");
const en = n => Array.from({ length: 4 }, (_, i) => `Sentence ${i + 1} on page ${n} discusses how AI exposure changes employment in routine occupations. `).join("");
function mkDoc(id, pageCount, extra = {}) {
  return { id, name: id + ".pdf", pageCount, status: READ_STATUS.TEXT, reason: null, ocrPages: [], pages: Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, text: zh(i + 1) })), ...extra };
}
const entry = d => ({ id: d.id, name: d.name, pageCount: d.pageCount, status: d.status, ocrPages: d.ocrPages });
function setup({ docs = [], scenario, byName, concurrency = 3, limits, store, ocr, retryDelaysMs } = {}) {
  const clock = createFakeClock();
  const model = createMockCardModel({ scenario, byName, sleep: clock.sleep, now: clock.now });
  const db = Object.fromEntries(docs.map(d => [d.id, d]));
  const p = createPipeline({ model, getDoc: async id => db[id] || null, clock, concurrency, limits, store, ocr, retryDelaysMs });
  return { p, model, clock, db };
}
const types = (p, t) => p.events.filter(e => e.type === t);
const finishAll = async (p, clock) => { await clock.runAll(); await p.whenIdle(); };

test("超时（ER12）：180 秒没有返回按超时处理，自动重新请求 3 次（间隔 10、30、60 秒），仍不行按单篇失败，说明用 04 的原句；其它文献照常", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2)];
  const { p, clock, model } = setup({ docs, byName: { a: "timeout" }, concurrency: 1 });
  p.enqueue(docs.map(entry)); p.start();
  await finishAll(p, clock);
  const it = p.item("a");
  assert.equal(it.proc, PROC.FAIL);
  assert.equal(it.fail.kind, "timeout");
  assert.equal(it.fail.title, "模型响应太慢");
  assert.match(it.fail.message, /超过 180 秒没有返回，按超时处理/);
  assert.match(it.fail.message, /3 次（间隔 10、30、60 秒）仍不行/);
  assert.match(it.fail.advice, /重试.*不带它继续/);
  assert.equal(it.requestAttempts, 4, "这一篇一共发了 4 次请求");
  assert.equal(it.fail.attempts, 4);
  assert.equal(model.calls.filter(c => c.docId === "a").length, 4);
  const retries = types(p, "runner:retry").filter(e => e.docId === "a");
  assert.deepEqual(retries.map(e => [e.kind, e.delayMs, e.at]), [["timeout", 10000, 180000], ["timeout", 30000, 370000], ["timeout", 60000, 580000]]);
  assert.equal(clock.time, 820000);
  assert.equal(p.item("b").proc, PROC.DONE, "其它文献照常");
  assert.equal(p.progress().statusText, "处理结束");
});

test("报错、网络断开：自动重新请求 3 次仍不行按失败；网络断开时页面顶部的提示（ER11）；第三次成功就照常用", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2)];
  const { p, clock } = setup({ docs, byName: { a: "error", b: "network" }, concurrency: 1 });
  p.enqueue(docs.map(entry)); p.start();
  await finishAll(p, clock);
  assert.equal(p.item("a").fail.kind, "error");
  assert.equal(p.item("a").fail.title, "接口报错");
  assert.equal(p.item("a").requestAttempts, 4);
  assert.equal(p.item("b").fail.kind, "network");
  assert.equal(p.item("b").fail.title, "网络断开");
  assert.match(p.item("b").fail.advice, /网络恢复|连上以后/);
  assert.ok(types(p, "banner").some(e => e.banner === NETWORK_BANNER), "出现过「网络断开」的提示");
  assert.equal(p.item("c").proc, PROC.DONE);
  /* 报错一次后成功 */
  let n = 0;
  const { p: p2, clock: c2 } = setup({ docs: [mkDoc("d", 2)], scenario: r => (++n === 1 ? "error" : "ok") });
  p2.enqueue([entry(mkDoc("d", 2))]); p2.start();
  await finishAll(p2, c2);
  assert.equal(p2.item("d").proc, PROC.DONE);
  assert.equal(p2.item("d").attempts, 1, "attempts 是这一篇处理了几轮，不是请求次数");
  assert.equal(p2.usageReport().total.requests, 1, "报错的那次没有返回，没有用量");
  assert.equal(p2.usageReport().perDoc.d.retries, 1);
});

test("返回不合格的内容（ER13、P10）：不采用这一次的结果，自动重新请求 3 次；每一种原因都归到「模型返回的内容不合格」并写明原因；期间的状态是「处理中」不报错", async () => {
  const cases = [["timeout", "invalid"], ["invalid-format", "格式读不出来"], ["invalid-missing", "缺了必填的项"], ["invalid-page", "页码超出这篇文献的页数"], ["invalid-language", "该用中文的地方不是简体中文"], ["refuse", "模型拒答"], ["empty", "返回空的内容"]];
  for (const [sc, reason] of cases.slice(1)) {
    const { p, clock, model } = setup({ docs: [mkDoc("a", 2)], byName: { a: sc } });
    p.enqueue([entry(mkDoc("a", 2))]); p.start();
    await flush();
    if (sc !== "refuse" && sc !== "empty") assert.equal(p.item("a").proc, PROC.RUN, "这一次结果不显示，这一篇还是「处理中」");
    await finishAll(p, clock);
    const it = p.item("a");
    assert.equal(it.proc, PROC.FAIL, sc);
    assert.equal(it.fail.kind, "invalid", sc);
    assert.equal(it.fail.title, "模型返回的内容不合格", sc);
    assert.ok(it.fail.message.includes(reason), sc + ": " + it.fail.message);
    assert.equal(it.requestAttempts, 4, sc);
    assert.equal(model.calls.length, 4, sc);
    assert.ok(types(p, "runner:retry").every(e => e.kind === "invalid"), sc);
    assert.equal(p.card("a"), null, "不合格的结果不采用");
  }
  /* 不合格两次后合格 */
  let n = 0;
  const { p, clock } = setup({ docs: [mkDoc("a", 2)], scenario: r => (++n <= 2 ? "invalid-format" : "ok") });
  p.enqueue([entry(mkDoc("a", 2))]); p.start();
  await finishAll(p, clock);
  assert.equal(p.item("a").proc, PROC.DONE);
  assert.equal(p.card("a").verifiedCount, 5);
  assert.equal(p.usageReport().total.requests, 3, "不合格的那两次也花了 token，计入用量");
  assert.equal(clock.time, 10000 + 30000);
});

test("限流（ER10、P38）：同时处理的篇数减半（最少 1），页面顶部说明「厂商限制了调用次数，正在自动等待」，等一会儿自动重新请求，不要使用者手动重试", async () => {
  const docs = ["a", "b", "c", "d"].map(x => mkDoc(x, 2));
  const { p, clock } = setup({ docs, scenario: SCENARIOS.RATE_LIMIT, concurrency: 4 });
  p.enqueue(docs.map(entry)); p.start();
  await flush();
  assert.equal(p.progress().concurrency, 1, "4 篇同时各 429 一次：4 → 2 → 1，最少 1");
  assert.equal(p.progress().banner, RATE_LIMIT_BANNER);
  await clock.advance(10000);
  assert.equal(p.progress().concurrency, 1, "再 429 仍是 1，最少 1");
  const rl = types(p, "runner:rate-limit");
  assert.deepEqual(rl.map(e => e.concurrency), [2, 1, 1, 1]);
  await finishAll(p, clock);
  assert.ok(docs.every(d => p.item(d.id).proc === PROC.DONE));
  assert.equal(p.progress().banner, "", "成功以后撤掉提示");
  /* 调用次数超限（每次都 429）：降并发、重新请求 3 次仍不行，按失败处理，说明用 ER10 的原句 */
  const { p: q, clock: cq } = setup({ docs: [mkDoc("x", 2)], scenario: SCENARIOS.QUOTA });
  q.enqueue([entry(mkDoc("x", 2))]); q.start();
  await finishAll(q, cq);
  assert.equal(q.item("x").fail.kind, "rate_limit");
  assert.equal(q.item("x").fail.title, "调用次数超限");
  assert.match(q.item("x").fail.message, /厂商限制了调用次数，正在自动等待/);
  assert.match(q.item("x").fail.advice, /不用手动重新请求/);
  assert.equal(q.concurrency, 1);
});

test("已核实的摘录不到 3 条（ER48、P39）：自动重新请求一次；仍不到就写「能用的证据太少」，不当支撑；已核实的照常显示", async () => {
  const docs = [mkDoc("a", 5), mkDoc("b", 2)];
  const { p, clock, model } = setup({ docs, byName: { a: "one-verified" } });
  p.enqueue(docs.map(entry)); p.start();
  await finishAll(p, clock);
  const it = p.item("a");
  assert.equal(it.proc, PROC.DONE, "不算失败");
  assert.equal(it.rerequested, true);
  assert.equal(model.calls.filter(c => c.docId === "a" && c.phase === "card").length, 2);
  assert.deepEqual(types(p, "rerequest").map(e => [e.docId, e.verified]), [["a", 1]]);
  const c = p.card("a");
  assert.equal(c.verifiedCount, 1);
  assert.equal(c.tooFewEvidence, true);
  assert.equal(c.evidenceNote, TOO_FEW_EVIDENCE);
  assert.equal(TOO_FEW_EVIDENCE, "能用的证据太少");
  assert.equal(MIN_VERIFIED, 3);
  assert.equal(c.items.filter(i => i.verified).length, 1, "已核实的照常显示");
  assert.equal(c.items.filter(i => i.status === "未核实").length, 4);
  assert.equal(p.item("b").proc, PROC.DONE);
  assert.equal(p.card("b").tooFewEvidence, false);
  /* 第二次核实多了就用第二次 */
  let n = 0;
  const { p: p2, clock: c2 } = setup({ docs: [mkDoc("c", 5)], scenario: r => (++n === 1 ? "one-verified" : "ok") });
  p2.enqueue([entry(mkDoc("c", 5))]); p2.start();
  await finishAll(p2, c2);
  assert.equal(p2.card("c").verifiedCount, 5);
  assert.equal(p2.card("c").tooFewEvidence, false);
  /* 重新请求那一次出错：保留第一次的卡片 */
  let m = 0;
  const { p: p3, clock: c3 } = setup({ docs: [mkDoc("d", 5)], scenario: r => (++m === 1 ? "one-verified" : "timeout") });
  p3.enqueue([entry(mkDoc("d", 5))]); p3.start();
  await finishAll(p3, c3);
  assert.equal(p3.item("d").proc, PROC.DONE);
  assert.equal(p3.card("d").verifiedCount, 1);
  assert.match(p3.item("d").rerequestError, /超过 180 秒/);
});

test("英文摘录带中文翻译并标「AI 翻译」（P48 第⑤条），翻译的费用计入用量；翻译失败不影响卡片", async () => {
  const docs = [{ ...mkDoc("w", 3), pages: Array.from({ length: 3 }, (_, i) => ({ page: i + 1, text: en(i + 1) })) }];
  const { p, clock, model } = setup({ docs });
  p.enqueue(docs.map(entry)); p.start();
  await finishAll(p, clock);
  const c = p.card("w");
  assert.equal(c.verifiedCount, 5);
  assert.ok(c.items.every(i => i.translation && i.translationAI === true));
  assert.equal(model.calls.map(x => x.phase).join(), "card,translate");
  const u = p.usageReport();
  assert.equal(u.total.requests, 2);
  assert.equal(u.total.inputTokens, model.calls.reduce((s, x) => s + x.request.messages[0].content.length + x.request.messages[1].content.length, 0), "翻译的请求计入用量");
  /* 翻译不合格：卡片照常，翻译标出错 */
  const { p: p2, clock: c2 } = setup({ docs, scenario: r => (r.meta?.phase === "translate" ? "empty" : "ok") });
  p2.enqueue(docs.map(entry)); p2.start();
  await finishAll(p2, c2);
  assert.equal(p2.item("w").proc, PROC.DONE);
  assert.ok(p2.card("w").items.every(i => i.translation === null && i.translationError === true));
  assert.match(p2.item("w").translationError, /返回空的内容/);
});

test("篇幅很长（P8）：按页分段、每段抽要点、逐级汇总成一张；汇总只能从各段的摘录里挑；最后 5 项都核实", async () => {
  const doc = mkDoc("L", 30);
  const { p, clock, model } = setup({ docs: [doc], limits: { segmentChars: 600, summaryChars: 2000 } });
  p.enqueue([entry(doc)]); p.start();
  await finishAll(p, clock);
  const it = p.item("L");
  assert.equal(it.proc, PROC.DONE, it.fail?.message);
  assert.equal(it.segments, 10, "每页约 180 字，600 字一段：3 页一段，10 段");
  const phases = model.calls.map(c => c.phase);
  assert.equal(phases.filter(x => x === "card").length, 10);
  const summaries = phases.filter(x => x === "summary").length;
  assert.ok(summaries >= 3 && summaries <= 8, "逐级汇总，每一层都在变少：" + summaries + " 次");
  assert.equal(phases[10], "summary");
  assert.equal(phases[phases.length - 1], "summary");
  const c = p.card("L");
  assert.equal(c.items.length, 5);
  assert.equal(c.verifiedCount, 5);
  assert.ok(c.items.every(i => i.page >= 1 && i.page <= 30));
  assert.equal(p.usageReport().total.requests, 10 + summaries);
  assert.equal(p.usageReport().perDoc.L.requests, 10 + summaries);
});

test("分段汇总的结果不合格（ER47）：按 ER13 的办法重新请求；仍不合格按单篇失败，可以重试或不带它继续", async () => {
  const doc = mkDoc("L", 12);
  const { p, clock, model } = setup({ docs: [doc], scenario: SCENARIOS.SUMMARY_BAD, limits: { segmentChars: 500, summaryChars: 2000 } });
  p.enqueue([entry(doc)]); p.start();
  await finishAll(p, clock);
  const it = p.item("L");
  assert.equal(it.proc, PROC.FAIL);
  assert.equal(it.fail.kind, "invalid");
  assert.match(it.fail.message, /^分段汇总的结果不合格：汇总时引用了不存在的摘录/);
  const summaryCalls = model.calls.filter(c => c.phase === "summary");
  assert.equal(summaryCalls.length, 4, "汇总那一次重新请求了 3 次");
  assert.equal(types(p, "runner:retry").filter(e => e.taskId.includes(":summary:")).length, 3);
  assert.equal(p.canSkip("L"), false, "还没重试过");
});

test("W07 的缺陷（ER47）：分段汇总照抄的是输入里截短到 200 字的英文摘录，算一致、卡片用完整原文、摘录核实得到；不再重新请求", async () => {
  /* 12 页英文，每段摘录超过 200 个字符（英文一句就超过），汇总输入截到 200 字，模拟接口照抄截短的那一段 */
  const doc = mkDoc("L", 12);
  doc.pages = doc.pages.map((pg, i) => ({ page: pg.page, text: en(i + 1) + en(i + 1) + en(i + 1) + en(i + 1) }));
  const { p, clock, model } = setup({ docs: [doc], scenario: SCENARIOS.SUMMARY_TRUNCATED, limits: { segmentChars: 500, summaryChars: 2000 } });
  p.enqueue([entry(doc)]); p.start();
  await finishAll(p, clock);
  const it = p.item("L");
  assert.equal(it.proc, PROC.DONE, it.fail ? it.fail.message : "");
  assert.equal(types(p, "runner:retry").filter(e => e.taskId.includes(":summary:")).length, 0, "汇总没有重新请求");
  const c = p.card("L");
  assert.ok(c.items.some(x => !x.notFound && x.quote.length > 200), "卡片上用的是完整的原文");
  assert.ok(c.items.every(x => x.notFound || x.verified), "每条摘录都在原文里核实到");
});

test("Key 无效、余额不足（ER08、ER09）：不重新请求，一次就按失败处理，说明和处理办法各不相同；第一篇失败就整批自动停下（v0.2）", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2)];
  const byName = { a: "bad_key", b: "no_balance" };
  const { p, clock, model } = setup({ docs, byName });
  p.enqueue(docs.map(entry)); p.start();
  await finishAll(p, clock);
  assert.equal(p.item("a").fail.kind, "bad_key");
  assert.equal(p.item("a").fail.title, "Key 无效");
  assert.equal(p.item("a").fail.retryable, false);
  assert.equal(p.item("a").attempts, 1);
  assert.equal(p.item("b").fail.kind, "no_balance");
  assert.equal(p.item("b").fail.title, "Key 余额不足");
  assert.match(p.item("b").fail.advice, /充值.*继续处理/);
  assert.equal(model.calls.length, 2, "各只发了一次（两篇同时在处理，第二篇是发出去的，照常返回）");
  assert.equal(types(p, "runner:retry").length, 0);
  assert.equal(p.canSkip("a"), true);
  assert.equal(p.canSkip("b"), true);
  /* 整批自动停下：状态「已停止」，记下原因（第一篇失败的类别），不再发新的请求 */
  assert.equal(p.run.status, RUN_STATUS.STOPPED);
  assert.ok(p.run.autoStop && AUTO_KINDS.has(p.run.autoStop.kind), "记下了自动停止的原因：" + JSON.stringify(p.run.autoStop));
  assert.equal(p.progress().stopReason.kind, p.run.autoStop.kind);
  assert.equal(p.progress().canEditSettings, true, "停下以后可以改 Key");
  assert.equal(types(p, "auto-stop").length, 1, "只记一次自动停止");
  /* 改好以后继续：因这个原因失败的篇接着做 */
  byName.a = "ok"; byName.b = "ok";
  const r = p.resume();
  assert.equal(r.ok, true, JSON.stringify(r));
  await finishAll(p, clock);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.equal(p.item("a").proc, PROC.DONE);
  assert.equal(p.item("b").proc, PROC.DONE);
  assert.equal(p.run.autoStop, null);
  assert.ok(model.calls.length > 2, "继续以后又发了请求");
});

test("文件损坏、带密码、没有文字、找不到文字：各按类别失败，说明用 ER04 的原句；需识别的篇按「等待」加原因显示、不算失败（v0.2）；带识别接口时需识别的先识别再整理，摘录标「已核实（识别文字）」", async () => {
  const docs = [
    { id: "bk", name: "bk.pdf", pageCount: 0, status: READ_STATUS.BROKEN, pages: [] },
    { id: "pw", name: "pw.pdf", pageCount: 0, status: READ_STATUS.LOCKED, pages: [] },
    { id: "ocr", name: "ocr.pdf", pageCount: 2, status: READ_STATUS.NEED_OCR, ocrPages: [1, 2], pages: [{ page: 1, text: null }, { page: 2, text: null }] },
    { id: "nt", name: "nt.pdf", pageCount: 2, status: READ_STATUS.TEXT, ocrPages: [], pages: [{ page: 1, text: null }, { page: 2, text: "  " }] },
    { id: "gone", name: "gone.pdf", pageCount: 2, status: READ_STATUS.TEXT, ocrPages: [], pages: [{ page: 1, text: zh(1) }] },
  ];
  const db = Object.fromEntries(docs.map(d => [d.id, d]));
  delete db.gone;
  const clock = createFakeClock();
  const model = createMockCardModel({ sleep: clock.sleep, now: clock.now });
  const p = createPipeline({ model, getDoc: async id => db[id] || null, clock, concurrency: 2 });
  p.enqueue(docs.map(entry)); p.start();
  await finishAll(p, clock);
  const k = id => p.item(id).fail;
  assert.equal(k("bk").kind, "broken");
  assert.equal(k("bk").message, "文件不完整，或者不是有效的 PDF，打不开，做不了要点卡片。");
  assert.equal(k("pw").kind, "password");
  assert.equal(k("pw").message, "这篇 PDF 设了打开密码，读不出文字，做不了要点卡片。");
  /* v0.2：需识别的篇不按失败处理（主会话 2026-12-01 代定）：处理状态「等待」加一句原因，不算失败，也不挡着这一步结束 */
  const ocrIt = p.item("ocr");
  assert.equal(ocrIt.proc, PROC.WAIT, "需识别的篇是「等待」，不是失败");
  assert.equal(ocrIt.fail, null);
  assert.equal(ocrIt.waitReason, OCR_WAIT_REASON);
  assert.equal(ocrIt.waitReason, "需要识别，识别功能做好以后再处理");
  assert.equal(ocrIt.needsOcr, true);
  assert.equal(ocrIt.attempts, 0, "没有派给它");
  assert.equal(k("nt").kind, "no_text");
  assert.equal(k("gone").kind, "no_doc");
  assert.equal(model.calls.length, 0, "这几种都不发给模型");
  assert.ok(["bk", "pw"].every(id => !p.canSkip(id)), "损坏、带密码的按 ER04 先重试一次");
  assert.ok(["nt", "gone"].every(id => p.canSkip(id)), "重试也没用的可以直接不带它继续");
  assert.equal(p.canSkip("ocr"), false, "需识别的篇不是失败，没有「不带它继续」");
  const g = p.progress();
  assert.equal(g.failed, 4, "失败的是损坏、密码、没有文字、找不到文字四篇");
  assert.equal(g.ocrWaiting, 1);
  assert.equal(g.remaining, 0, "等识别的不算剩余");
  assert.equal(p.run.status, RUN_STATUS.FINISHED, "需识别的篇不挡着这一步结束");
  assert.equal(g.canGoNext, false, "还有没重试过的失败篇，不能进下一步");
  /* 挡着出口的是损坏、带密码两篇（要先重试一次）；没有文字、找不到文字重试也没用，可以直接不带它继续 */
  assert.match(g.nextHint, /还差：2 篇失败/);
  /* 有识别接口：识别中 → 识别 → 整理 → 已核实（识别文字） */
  const clock2 = createFakeClock();
  const model2 = createMockCardModel({ sleep: clock2.sleep, now: clock2.now });
  const seen = [];
  const ocr = { recognize: async (doc, { signal }) => { seen.push(doc.id); return [{ page: 1, text: zh(1) }, { page: 2, text: zh(2) }]; } };
  const db2 = { ocr: docs[2] };
  const p2 = createPipeline({ model: model2, getDoc: async id => db2[id] || null, clock: clock2, ocr });
  p2.on(e => { if (e.type === "ocr") seen.push("event:" + e.docId); });
  p2.enqueue([entry(docs[2])]); p2.start();
  await finishAll(p2, clock2);
  assert.equal(p2.item("ocr").proc, PROC.DONE, p2.item("ocr").fail?.message);
  assert.deepEqual(seen, ["event:ocr", "ocr"], "先标「识别中」，再调识别接口");
  assert.ok(p2.card("ocr").items.every(i => i.status === "已核实（识别文字）" && i.verifyBy === "ocr"));
  assert.equal(model2.calls[0].phase, "card", "识别以后再整理");
});

test("存储空间不够（ER26）：卡片存不下来时这一篇按失败处理，说明用原句；控制台有记录", async () => {
  const idb = createFakeIdb({ keys: { docs: "id", state: "k" }, quotaChars: 10 });
  const store = storeAdapter(createStore({ idb, ls: createFakeLocalStorage() }));
  const { p, clock } = setup({ docs: [mkDoc("a", 2)], store });
  const errs = [];
  const orig = console.error;
  console.error = (...a) => errs.push(a[0]);
  try {
    p.enqueue([entry(mkDoc("a", 2))]); p.start();
    await finishAll(p, clock);
  } finally { console.error = orig; }
  assert.equal(p.item("a").proc, PROC.FAIL);
  assert.equal(p.item("a").fail.kind, "storage_full");
  assert.match(p.item("a").fail.message, /^浏览器存储空间不够，已停止保存新的结果/);
  assert.equal(REMINDER, "处理期间不要关闭页面、不要让电脑休眠");
});

test("v0.2：只有需识别的篇时这一步直接结束、可以进下一步；取消勾选的篇不再派给它、已出的卡片留着、重新勾选接着排队（P32）", async () => {
  const ocrDoc = { id: "o1", name: "o1.pdf", pageCount: 3, status: READ_STATUS.NEED_OCR, ocrPages: [1, 2, 3], pages: [] };
  const docs = [ocrDoc, mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2)];
  const { p, clock, model } = setup({ docs, concurrency: 1 });
  p.enqueue([entry(ocrDoc)]); p.start();
  await finishAll(p, clock);
  assert.equal(p.run.status, RUN_STATUS.FINISHED, "只有需识别的篇也算处理结束");
  assert.equal(p.progress().canGoNext, true);
  assert.equal(model.calls.length, 0);
  /* 处理中取消勾选 b：b 不再派给它；a、c 照常 */
  const p2 = createPipeline({ model, getDoc: async id => docs.find(d => d.id === id) || null, clock, concurrency: 1 });
  p2.enqueue(docs.map(entry)); p2.start();
  p2.exclude("b", true);
  await finishAll(p2, clock);
  assert.equal(p2.item("a").proc, PROC.DONE);
  assert.equal(p2.item("b").proc, PROC.WAIT, "取消勾选的没有做");
  assert.equal(p2.item("c").proc, PROC.DONE);
  assert.equal(p2.progress().excluded, 1);
  assert.equal(p2.progress().total, 3, "取消勾选的不计入总数");
  assert.equal(p2.run.status, RUN_STATUS.FINISHED);
  /* 重新勾选：处理已经结束，算「新增」，点了「处理新增的 N 篇」才做 */
  p2.exclude("b", false);
  assert.equal(p2.item("b").proc, PROC.NEW);
  assert.equal(p2.pendingNew(), 1);
  p2.processNew();
  await finishAll(p2, clock);
  assert.equal(p2.item("b").proc, PROC.DONE);
  assert.equal(p2.progress().total, 4);
  /* 取消勾选一篇已出卡片的：卡片还在 */
  p2.exclude("a", true);
  assert.ok(p2.card("a"), "已出的卡片留着");
});

test("v0.3：取消勾选以后重新勾选（P32）：有卡片的篇直接算回来、不当新增、不重做；等待中取消的重新勾选才算新增；已处理篇数和总数只算勾选着的", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2), mkDoc("d", 2)];
  const { p, clock, model } = setup({ docs, concurrency: 1 });
  p.enqueue(docs.map(entry)); p.start();
  /* 处理中取消勾选 d（等待中，还没有卡片）：d 不做 */
  p.exclude("d", true);
  await finishAll(p, clock);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.equal(p.item("d").proc, PROC.WAIT, "等待中取消勾选的没有做");
  let g = p.progress();
  assert.equal(g.total, 3, "总数只算勾选着的");
  assert.equal(g.done, 3);
  /* 有卡片的篇 a 取消勾选：已处理篇数和总数都少一篇，卡片还在 */
  p.exclude("a", true);
  g = p.progress();
  assert.equal(g.total, 2); assert.equal(g.done, 2); assert.equal(g.excluded, 2);
  assert.ok(p.card("a"), "已出的卡片留着");
  /* 重新勾选 a：直接算回来，不当新增、不重新处理，卡片还是原来那张 */
  const cardBefore = p.card("a"), callsBefore = model.calls.length;
  p.exclude("a", false);
  g = p.progress();
  assert.equal(p.item("a").proc, PROC.DONE, "有卡片的篇重新勾选还是已完成");
  assert.equal(g.total, 3); assert.equal(g.done, 3, "已处理篇数和总数只算勾选着的");
  assert.equal(p.pendingNew(), 0, "有卡片的篇重新勾选不算新增");
  assert.equal(p.card("a"), cardBefore, "卡片还是原来那一张");
  assert.equal(model.calls.length, callsBefore, "没有重新处理");
  assert.equal(g.canGoNext, true);
  /* 重新勾选 d（没有卡片、等待中被取消的）：处理已结束，算「新增」，点了才处理 */
  p.exclude("d", false);
  assert.equal(p.item("d").proc, PROC.NEW);
  assert.equal(p.pendingNew(), 1);
  assert.equal(model.calls.length, callsBefore, "没点「处理新增的 N 篇」以前不处理");
  assert.equal(p.canGoNext(), false, "有新增没处理不能进下一步");
  /* 算了新增又取消勾选：不算新增，不出现「处理新增」 */
  p.exclude("d", true);
  assert.equal(p.item("d").proc, PROC.WAIT, "新增又取消勾选的退回等待");
  assert.equal(p.pendingNew(), 0);
  assert.equal(p.progress().total, 3, "总数仍只算勾选着的");
  assert.equal(p.canGoNext(), true);
  assert.equal(p.processNew().ok, false, "没有勾选着的新增，点了也不处理");
  /* 再勾选并点「处理新增的 1 篇」：只有 d 做了 */
  p.exclude("d", false);
  assert.equal(p.processNew().count, 1);
  await finishAll(p, clock);
  assert.equal(p.item("d").proc, PROC.DONE);
  assert.equal(p.progress().done, 4);
  assert.equal(p.card("a"), cardBefore, "a 的卡片始终是原来那一张");
});

test("v0.2 出口（4.4）：都处理完，或只剩重试后仍失败的篇目（重试也没用的那几种）时可以进下一步；「下一步」旁边的话", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2), mkDoc("c", 2), mkDoc("d", 2)];
  const byName = { a: "error", b: "refuse" };
  const { p, clock } = setup({ docs, byName, concurrency: 3, retryDelaysMs: [1, 1, 1] });
  p.enqueue(docs.slice(0, 3).map(entry));
  assert.equal(p.canGoNext(), false);
  assert.equal(p.nextHint(), "还差：回到「上传」点「开始分析」");
  p.start();
  await finishAll(p, clock);
  assert.equal(p.run.status, RUN_STATUS.FINISHED);
  assert.equal(p.progress().failed, 2);
  assert.equal(p.canGoNext(), false, "两篇失败都还没重试过");
  assert.match(p.nextHint(), /^还差：2 篇失败了/);
  /* 重试 a 一次仍失败：a 可以不带它继续（出口条件对 a 成立），b 还没重试 */
  p.retry("a");
  await finishAll(p, clock);
  assert.equal(p.item("a").proc, PROC.FAIL);
  assert.equal(p.canSkip("a"), true);
  assert.equal(p.canGoNext(), false, "b 还没重试过");
  byName.b = "ok";
  p.retry("b");
  await finishAll(p, clock);
  assert.equal(p.item("b").proc, PROC.DONE);
  assert.equal(p.canGoNext(), true, "只剩重试后仍失败的 a");
  assert.match(p.nextHint(), /勾选的文献都处理完了/);
  /* 处理结束后追加的篇没点「处理新增」时不能进下一步 */
  p.enqueue([entry(docs[3])]);
  assert.equal(p.canGoNext(), false);
  assert.match(p.nextHint(), /1 篇新增的文献没有处理/);
  p.processNew();
  await finishAll(p, clock);
  assert.equal(p.canGoNext(), true);
  /* 处理中、停止中的话 */
  const model3 = createMockCardModel({ sleep: clock.sleep, now: clock.now });
  const p3 = createPipeline({ model: model3, getDoc: async id => docs.find(d => d.id === id) || null, clock, concurrency: 1 });
  p3.enqueue(docs.map(entry)); p3.start();
  assert.match(p3.nextHint(), /^还差：还有 4 篇在处理/);
  /* 马上停止：第一篇的请求还没发出去，停下以后不再发；等着继续 */
  p3.stop();
  assert.equal(p3.nextHint(), "已停止。点「继续处理」接着做");
  assert.equal(p3.canGoNext(), false);
  await clock.advance(5);
  assert.equal(model3.calls.length, 0, "停止以后一个请求都没有发出去");
  p3.resume();
  await finishAll(p3, clock);
  assert.equal(model3.calls.length, 4, "继续以后 4 篇都发了");
});

test("清空并重来以后能重新开始：上一轮处理中被重置，新一轮不能卡在全部等待", async () => {
  const docs = [mkDoc("a", 2), mkDoc("b", 2)];
  const { p, model, clock } = setup({ docs });
  p.enqueue(docs.map(entry)); p.start();
  p.stop();
  p.reset();
  p.enqueue(docs.map(entry)); p.start();
  await flush();
  assert.equal(model.calls.length, 2, "新一轮的两篇都真正发给模拟接口");
  await finishAll(p, clock);
  assert.equal(p.progress().status, RUN_STATUS.FINISHED);
  assert.equal(p.progress().done, 2);
  assert.ok(docs.every(d => p.item(d.id).proc === PROC.DONE));
});
