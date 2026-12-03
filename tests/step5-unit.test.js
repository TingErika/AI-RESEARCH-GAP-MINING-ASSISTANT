/* v0.1（2026-12-04）：独立 Test 的第 5 步单元/流程用例。
   预期直接按 04-PRD v0.5 的 TB201 至 TB205、P5/P6/P7/P9/P16/P24/P30/P37 编写。
   只用模拟 vision/OCR，不读取密钥、不联网；真实 OCR 质量不在这些用例中。 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  OCR_PAGE, EMPTY_PAGE_TEXT, requiredOcrPages, ensureOcrState, recoverOcrState,
  resetFailedOcrPages, parseOcrResponse, buildOcrRequest, mergeOcrDoc, ocrProgress,
} from "../web/app/core/ocr.js";
import { createPipeline, PROC } from "../web/app/core/process.js";
import { createMockCardModel } from "../web/app/core/mock-cards.js";
import { READ_STATUS } from "../web/app/core/pdf-text.js";
import { countEstimateFiles, estimateWorkflow, estimateWithoutScans, estimateAdvice, ESTIMATE_ASSUMPTIONS } from "../web/app/core/estimate.js";
import { usageWithCost } from "../web/app/core/pricing.js";
import { sortTopics, pickReps } from "../web/app/core/analysis-util.js";
import { createAnalysis } from "../web/app/core/analysis.js";
import { comparisonDefaultOpen } from "../web/app/ui/gaps-screen.js";
import { numberQuotes } from "../web/app/core/analysis-prompt.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, ms = 5000) {
  const start = Date.now();
  while (Date.now() - start < ms) { if (fn()) return true; await sleep(10); }
  return false;
}
async function finish(p, ms = 10000) {
  assert.equal(await waitUntil(() => p.progress().status === "finished", ms), true, "流程应到处理结束：" + JSON.stringify(p.progress()));
}
function textOf(page, marker = "识别") { return `${marker}第${page}页：人工智能影响就业，需要保留这页原文和页码。`; }
function doc(id, pages, { status = READ_STATUS.NEED_OCR, ocrPages = null, text = false } = {}) {
  return { id, name: `${id}_独立样本.pdf`, pageCount: pages, status, ocrPages: ocrPages || undefined,
    pages: Array.from({ length: pages }, (_, i) => ({ page: i + 1, text: text || ocrPages ? `原文字层第${i + 1}页。` : null })) };
}
function memoryStore({ failAfter = Infinity } = {}) {
  const data = { run: null, cards: {}, usage: null };
  let writes = 0;
  return {
    data,
    saveRun: async v => {
      const copy = structuredClone(v);
      writes++;
      if (writes > failAfter) throw Object.assign(new Error("模拟存储满"), { code: "STORAGE_FULL" });
      data.run = copy;
    },
    loadRun: async () => data.run,
    saveCard: async (id, c) => { data.cards[id] = structuredClone(c); },
    loadCards: async () => data.cards,
    saveUsage: async v => { data.usage = structuredClone(v); },
    loadUsage: async () => data.usage,
  };
}
function ocrPipeline(docs, { config = {}, store = null, onStorageFull = null, concurrency = 2 } = {}) {
  const model = createMockCardModel(config);
  const byId = Object.fromEntries(docs.map(d => [d.id, d]));
  const rendered = [];
  const renderer = {
    async renderPage(d, page) { rendered.push(`${d.id}:${page}`); return { dataUrl: `data:image/png;base64,${Buffer.from(`${d.id}:${page}`).toString("base64")}` }; },
    async release() {},
  };
  const p = createPipeline({ model, getDoc: async id => byId[id], ocr: renderer, store, onStorageFull, concurrency, retryDelaysMs: [1, 2, 3], timeoutMs: 1000 });
  p.enqueue(docs.map(d => ({ id: d.id, name: d.name, pageCount: d.pageCount, status: d.status, ocrPages: d.ocrPages })));
  return { p, model, rendered, byId };
}
const ocrCalls = model => model.calls.filter(c => c.phase === "ocr");
const pageCalls = (model, id) => ocrCalls(model).filter(c => c.docId === id).map(c => c.request.meta.page);

function ocrItem(pageCount, states) {
  const it = { pageCount, status: READ_STATUS.NEED_OCR, ocrPages: null };
  ensureOcrState(it);
  for (const [page, status] of Object.entries(states)) Object.assign(it.ocr.pages[page], { status, text: status === OCR_PAGE.DONE ? textOf(page) : status === OCR_PAGE.BLANK ? EMPTY_PAGE_TEXT : "" });
  return it;
}

test("S05-U01：整篇识别列出全部页；部分识别只列指定页，去重、排序并拒绝越界页", () => {
  assert.deepEqual(requiredOcrPages({ pageCount: 4, status: READ_STATUS.NEED_OCR }), [1, 2, 3, 4]);
  assert.deepEqual(requiredOcrPages({ pageCount: 8, status: READ_STATUS.TEXT, ocrPages: [6, 2, 6, 0, 9, 4] }), [2, 4, 6]);
  assert.deepEqual(requiredOcrPages({ pageCount: 8, status: READ_STATUS.TEXT, ocrPages: [] }), []);
});

test("S05-U02：JSON 正常文字、两种空白表示、拒答、空响应和缺 text 格式分别处理", () => {
  assert.deepEqual(parseOcrResponse({ content: JSON.stringify({ text: "  识别正文  " }) }), { ok: true, status: "done", text: "识别正文" });
  for (const input of [{ content: JSON.stringify({ text: "" }) }, { content: EMPTY_PAGE_TEXT }]) assert.equal(parseOcrResponse(input).status, OCR_PAGE.BLANK);
  assert.equal(parseOcrResponse({ content: "抱歉，我不能帮助你整理这篇文献。", outcome: "refuse" }).ok, false);
  assert.equal(parseOcrResponse({ content: "", outcome: "empty" }).ok, false);
  assert.equal(parseOcrResponse({ content: "{}" }).ok, false);
});

test("S05-U03：OCR 请求带准确 PDF 页码、单页图片、关闭思考且只请求 JSON", () => {
  const r = buildOcrRequest({ docId: "s", name: "扫描.pdf", page: 7, pageCount: 9, image: "data:image/png;base64,AA" });
  assert.equal(r.meta.phase, "ocr"); assert.equal(r.meta.page, 7); assert.equal(r.meta.pageCount, 9);
  assert.deepEqual(r.images, ["data:image/png;base64,AA"]);
  assert.equal(r.thinking, false); assert.equal(r.json, true);
  assert.match(r.messages[1].content, /第 7 页/);
});

test("S05-U04：合并整篇/部分页保持页码和原文字层；空白、失败不冒充识别成功", () => {
  const original = doc("p", 6, { status: READ_STATUS.TEXT, ocrPages: [2, 4], text: true });
  const it = ocrItem(6, {});
  it.ocrPages = [2, 4]; it.status = READ_STATUS.TEXT;
  Object.assign(it.ocr.pages[2], { status: OCR_PAGE.DONE, text: textOf(2) });
  Object.assign(it.ocr.pages[4], { status: OCR_PAGE.BLANK, text: EMPTY_PAGE_TEXT });
  const merged = mergeOcrDoc(original, it);
  assert.equal(merged.pages.length, 6);
  assert.equal(merged.pages[0].text, original.pages[0].text);
  assert.equal(merged.pages[1].text, textOf(2)); assert.equal(merged.pages[1].ocr, true);
  assert.equal(merged.pages[3].blank, true);
  assert.deepEqual(merged.ocrPages, [2]);
  assert.equal(mergeOcrDoc(original, it).pages[5].text, original.pages[5].text);
});

test("S05-U05：失败率正好 20% 不整篇失败；超过 20% 才失败；可用页不足 5 是独立门槛", () => {
  const at20 = ocrItem(25, Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i + 1, i < 5 ? OCR_PAGE.FAILED : OCR_PAGE.DONE])));
  let p = ocrProgress(at20);
  assert.equal(p.failureRatio, 0.2); assert.equal(p.wholeFailure, false);
  const over20 = ocrItem(24, Object.fromEntries(Array.from({ length: 24 }, (_, i) => [i + 1, i < 5 ? OCR_PAGE.FAILED : OCR_PAGE.DONE])));
  p = ocrProgress(over20);
  assert.ok(p.failureRatio > 0.2); assert.equal(p.wholeFailure, true); assert.match(p.reason, /超过 20%/);
  const four = ocrItem(4, { 1: OCR_PAGE.DONE, 2: OCR_PAGE.DONE, 3: OCR_PAGE.DONE, 4: OCR_PAGE.DONE });
  assert.equal(ocrProgress(four).wholeFailure, true); assert.match(ocrProgress(four).reason, /不到 5 页/);
});

test("S05-U06：空白算已处理、不算失败，但不计可用页；running 刷新恢复为待识别", () => {
  const it = ocrItem(5, { 1: OCR_PAGE.BLANK, 2: OCR_PAGE.BLANK, 3: OCR_PAGE.DONE, 4: OCR_PAGE.DONE, 5: OCR_PAGE.DONE });
  it.ocr.pages[3].status = OCR_PAGE.RUNNING;
  recoverOcrState(it);
  assert.equal(it.ocr.pages[3].status, OCR_PAGE.PENDING);
  const p = ocrProgress(it);
  assert.equal(p.blank, 2); assert.equal(p.failed, 0); assert.equal(p.usable, 2, "恢复为等待的页还没有文字，不计入可用页");
  assert.equal(resetFailedOcrPages(it).length, 0, "空白页不能当成失败重试");
});

test("S05-U07：整篇与部分页流程只请求应识别页，逐页存状态并生成卡片", async () => {
  const docs = [doc("whole", 6), doc("part", 6, { status: READ_STATUS.TEXT, ocrPages: [2, 4], text: true })];
  const store = memoryStore();
  const { p, model, rendered } = ocrPipeline(docs, { store });
  p.start({ vendor: "mock", model: "mock", key: "fake" });
  await finish(p);
  assert.deepEqual(pageCalls(model, "whole"), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(pageCalls(model, "part"), [2, 4]);
  assert.equal(rendered.length, 8);
  assert.equal(p.progress().done, 2);
  assert.ok(p.card("whole") && p.card("part"));
  assert.ok(p.card("whole").items.every(x => x.notFound || x.verifyBy === "ocr"));
  assert.equal(store.data.cards.whole.items.length, 5);
  assert.equal(store.data.run.items.whole.ocr.pages[6].status, OCR_PAGE.DONE);
  assert.equal(store.data.run.items.part.ocr.pages[4].status, OCR_PAGE.DONE);
});

test("S05-U08：单页持续失败保留其它成功页，达到可用页门槛时整篇仍可出卡", async () => {
  const { p, model } = ocrPipeline([doc("single", 10)], { config: { byName: { single: "ocr-page-fail" } } });
  p.start({ vendor: "mock", model: "mock", key: "fake" }); await finish(p);
  const it = p.item("single"), progress = p.progress().ocr;
  assert.equal(it.proc, PROC.DONE);
  assert.equal(progress.failed, 1); assert.equal(progress.recognized, 9);
  assert.equal(it.ocr.pages[2].status, OCR_PAGE.FAILED);
  assert.equal(it.ocr.pages[2].attempts, 4, "接口错误自动重试三次，共四次");
  assert.ok(Object.values(it.ocr.pages).filter(x => x.status === OCR_PAGE.DONE).every(x => x.attempts === 1));
  assert.equal(ocrCalls(model).length, 13);
});

test("S05-U09：只重试失败页，成功页和空白页不重复请求", async () => {
  const cfg = { byName: { again: "ocr-mixed" } };
  const { p, model } = ocrPipeline([doc("again", 10)], { config: cfg });
  p.start({ vendor: "mock", model: "mock", key: "fake" }); await finish(p);
  assert.equal(p.item("again").ocr.pages[2].status, OCR_PAGE.BLANK);
  assert.equal(p.item("again").ocr.pages[3].status, OCR_PAGE.FAILED);
  const before = Object.fromEntries(Object.values(p.item("again").ocr.pages).map(x => [x.page, x.attempts]));
  delete cfg.byName.again;
  model.calls.length = 0;
  assert.equal(p.retryOcrPage("again", 3).ok, true);
  await finish(p);
  assert.deepEqual(ocrCalls(model).map(c => c.request.meta.page), [3]);
  const after = Object.fromEntries(Object.values(p.item("again").ocr.pages).map(x => [x.page, x.attempts]));
  assert.equal(p.item("again").ocr.pages[2].status, OCR_PAGE.BLANK);
  for (const [page, n] of Object.entries(before)) if (Number(page) !== 3) assert.equal(after[page], n, `非失败页 ${page} 不得重复请求`);
});

test("S05-U10：24 页失败 5 页超过 20%，整篇失败；整篇重试只补 5 个失败页", async () => {
  const cfg = { byName: { many: "ocr-whole-fail" } };
  const { p, model } = ocrPipeline([doc("many", 24)], { config: cfg });
  p.start({ vendor: "mock", model: "mock", key: "fake" }); await finish(p);
  assert.equal(p.item("many").proc, PROC.FAIL);
  assert.match(p.item("many").fail.message, /超过 20%|识别/);
  const successful = Object.values(p.item("many").ocr.pages).filter(x => x.status === OCR_PAGE.DONE);
  assert.equal(successful.length, 19);
  const before = Object.fromEntries(successful.map(x => [x.page, x.attempts]));
  delete cfg.byName.many;
  p.retry("many"); await finish(p);
  assert.equal(p.item("many").proc, PROC.DONE);
  const after = Object.fromEntries(Object.values(p.item("many").ocr.pages).map(x => [x.page, x.attempts]));
  for (const [page, n] of Object.entries(before)) assert.equal(after[page], n, `成功页 ${page} 不得重试`);
  assert.equal(Object.values(p.item("many").ocr.pages).filter(x => x.status === OCR_PAGE.DONE).length, 24);
});

test("S05-U11：可用页只有 4 即使零接口失败也整篇失败；全空白不误报接口失败", async () => {
  const first = ocrPipeline([doc("four", 4)]); first.p.start({ vendor: "mock", model: "mock", key: "fake" }); await finish(first.p);
  assert.equal(first.p.item("four").proc, PROC.FAIL);
  assert.match(first.p.item("four").fail.message, /可用页|不到 5 页/);
  const blankModel = { provider: "mock", calls: [], chat: createMockCardModel().chat,
    vision: async req => { blankModel.calls.push(req); return { ok: true, content: JSON.stringify({ text: "" }), usage: { inputTokens: 1, outputTokens: 1 } }; } };
  const d = doc("blank", 5);
  const p = createPipeline({ model: blankModel, getDoc: async () => d, ocr: { renderPage: async () => ({ dataUrl: "data:image/png;base64,AA" }) }, retryDelaysMs: [1, 1, 1] });
  p.enqueue([{ id: d.id, name: d.name, pageCount: 5, status: d.status }]); p.start({ vendor: "mock", model: "mock", key: "fake" }); await finish(p);
  assert.equal(p.item("blank").proc, PROC.FAIL);
  assert.equal(ocrProgress(p.item("blank")).blank, 5);
  assert.equal(ocrProgress(p.item("blank")).failed, 0);
  assert.equal(ocrProgress(p.item("blank")).usable, 0);
});

test("S05-U12：OCR 停止后不发新页；继续只处理未完成页", async () => {
  const { p, model } = ocrPipeline([doc("pause", 8), doc("text", 1, { status: READ_STATUS.TEXT, text: true })], { config: { delayMs: 30 } });
  p.start({ vendor: "mock", model: "mock", key: "fake" });
  assert.equal(await waitUntil(() => ocrCalls(model).length >= 1), true);
  p.stop();
  await sleep(100);
  const stopped = ocrCalls(model).map(c => c.request.meta.page);
  await sleep(100);
  assert.equal(ocrCalls(model).length, stopped.length);
  assert.equal(p.progress().status, "stopped");
  p.resume({ confirm: true }); await finish(p);
  const done = Object.values(p.item("pause").ocr.pages).filter(x => x.status === OCR_PAGE.DONE);
  assert.equal(done.length, 8);
  assert.ok(done.every(x => x.attempts === 1), "没有失败场景时，成功页不得因停止继续重复");
});

test("S05-U13：识别和文字处理并行，文字卡可以先完成而不等整篇 OCR", async () => {
  const { p, model } = ocrPipeline([doc("scan", 12), doc("quick", 1, { status: READ_STATUS.TEXT, text: true })], { config: { delayMs: 40 } });
  p.start({ vendor: "mock", model: "mock", key: "fake" });
  assert.equal(await waitUntil(() => !!p.card("quick")), true);
  const at = p.item("scan").ocrProgress || ocrProgress(p.item("scan"));
  assert.ok(at.remaining > 0);
  assert.ok(ocrCalls(model).length >= 1);
  assert.ok(p.progress().ocr.active.includes("scan"));
  await finish(p);
  assert.equal(p.progress().done, 2);
});

test("S05-U14：识别中存储不足会停止后续保存/派发，已保存页和中文提示保留", async () => {
  const store = memoryStore({ failAfter: 4 });
  let noticed = false;
  const { p, model } = ocrPipeline([doc("full", 10)], { store, onStorageFull: () => { noticed = true; } });
  p.start({ vendor: "mock", model: "mock", key: "fake" });
  const stoppedSaving = await waitUntil(() => p.events.some(e => e.type === "storage-full") && p.progress().inflight === 0);
  assert.equal(stoppedSaving, true, "实际状态=" + JSON.stringify(p.progress()) + "；调用数=" + model.calls.length + "；事件=" + JSON.stringify(p.events.map(e => e.type)));
  assert.equal(noticed, true);
  assert.equal(p.item("full").proc, PROC.FAIL);
  assert.ok(p.progress().ocr.recognized > 0, "存储满以前识别成功的页仍保留");
  assert.ok(p.events.some(e => e.type === "storage-full" && /浏览器存储空间不够/.test(e.message)));
  const calls = model.calls.length;
  await sleep(80);
  assert.equal(model.calls.length, calls);
  assert.ok(store.data.run, "至少已有处理状态存档");
});

test("S05-U15：估算只算勾选文献；部分识别页计入图片，未知页数单独列出", () => {
  const files = [
    { name: "a", checked: true, checking: false, status: READ_STATUS.TEXT, pageCount: 10 },
    { name: "part", checked: true, checking: false, status: READ_STATUS.TEXT, pageCount: 20, ocrPageCount: 2 },
    { name: "scan", checked: true, checking: false, status: READ_STATUS.NEED_OCR, pageCount: 6 },
    { name: "off", checked: false, checking: false, status: READ_STATUS.NEED_OCR, pageCount: 100 },
    { name: "unknown", checked: true, checking: true, status: READ_STATUS.TEXT, pageCount: null },
  ];
  const c = countEstimateFiles(files);
  assert.deepEqual([c.docs, c.pages, c.ocrDocs, c.ocrPages], [3, 36, 1, 8]);
  assert.deepEqual(c.unknown, ["unknown"]);
});

test("S05-U16：费用手算含文字页、识别页图片/文字、卡片、翻译和归类/缺口/选题", () => {
  const assumptions = {
    ...ESTIMATE_ASSUMPTIONS,
    textPageInput: [10, 20], textDocOutput: [2, 4], translationInputPerDoc: [1, 2], translationOutputPerDoc: [1, 2],
    ocrPageImageInput: [5, 10], ocrPageOutput: [2, 4], analysisInputPerDoc: [3, 6], analysisOutputTotal: [7, 9],
  };
  const counts = { docs: 2, pages: 12, ocrDocs: 1, ocrPages: 3, unknown: [] };
  const est = estimateWorkflow({ counts, assumptions, textPrices: { inputPerMillion: 100, outputPerMillion: 200 }, visionPrices: { inputPerMillion: 400, outputPerMillion: 800 }, concurrency: 1 });
  assert.equal(est.ok, true);
  // 低：文字输入12*10+2*1=122，文字输出2*2+2*1=6，图片输入3*5=15，识别输出3*2=6，后续2*3+7=13。
  // 高：12*20+2*2=244，2*4+2*2=12，3*10=30，3*4=12，2*6+9=21。
  assert.equal(est.cost.low, 0.03);
  assert.equal(est.cost.high, 0.05);
  const analysis = est.parts.find(p => p.key === "analysis");
  assert.deepEqual(analysis.tokens, [13, 21]);
});

test("S05-U17：预计时间取识别/文字两路较大值，再加后续；缺页数、单价、并发均不可估", () => {
  const a = { ...ESTIMATE_ASSUMPTIONS, ocrPagesPerMinute: [2, 4], textSecondsPerDoc: [60, 120], groupMinutes: [1, 2], topicMinutes: [2, 3] };
  const options = { counts: { docs: 4, pages: 20, ocrDocs: 1, ocrPages: 12, unknown: [] }, assumptions: a, textPrices: { inputPerMillion: 1, outputPerMillion: 1 }, visionPrices: { inputPerMillion: 1, outputPerMillion: 1 }, concurrency: 2 };
  const est = estimateWorkflow(options);
  assert.deepEqual(est.lanes.ocrMinutes, [3, 6]);
  assert.deepEqual(est.lanes.textMinutes, [2, 4]);
  assert.deepEqual(est.lanes.laterMinutes, [5, 7]);
  assert.deepEqual(est.minutes, { low: 8, high: 13 });
  assert.equal(estimateWorkflow({ ...options, counts: { ...options.counts, unknown: ["缺页.pdf"] } }).ok, false);
  assert.equal(estimateWorkflow({ ...options, textPrices: null }).ok, false);
  assert.equal(estimateWorkflow({ ...options, visionPrices: null }).ok, false);
  assert.equal(estimateWorkflow({ ...options, concurrency: 0 }).ok, false);
});

test("S05-U18：超过 20 元给实际取消识别件后的金额和低价建议，不拦截；未超不给警告", () => {
  const files = [doc("scan", 10), doc("text", 5, { status: READ_STATUS.TEXT, text: true })].map((d, i) => ({ name: d.id, checked: true, status: i === 0 ? READ_STATUS.NEED_OCR : READ_STATUS.TEXT, pageCount: d.pageCount }));
  const options = { textPrices: { inputPerMillion: 100000, outputPerMillion: 100000 }, visionPrices: { inputPerMillion: 100000, outputPerMillion: 100000 }, concurrency: 1 };
  const current = estimateWorkflow({ ...options, files });
  assert.ok(current.cost.high > 20);
  const without = estimateWithoutScans(files, options);
  const advice = estimateAdvice(files, options);
  assert.match(advice, new RegExp(`取消勾选这 1 篇需识别文献后，预计约 ${without.cost.low} 至 ${without.cost.high} 元`));
  assert.match(advice, /价格较低.*低价时段.*不会拦着/);
  assert.equal(estimateAdvice(files, { ...options, textPrices: { inputPerMillion: 0, outputPerMillion: 0 }, visionPrices: { inputPerMillion: 0, outputPerMillion: 0 } }), null);
});

test("S05-U19：实际记账把 OCR 的输入/输出按看图单价分开算", () => {
  const u = usageWithCost({ inputTokens: 1000, outputTokens: 500, ocrInputTokens: 400, ocrOutputTokens: 100 }, { inputPerMillion: 1, outputPerMillion: 2 }, { inputPerMillion: 10, outputPerMillion: 20 });
  // 文字：(600*1+400*2)/1e6；看图：(400*10+100*20)/1e6。
  assert.equal(u.costYuan, 0.0074);
});

test("S05-U20：主题按篇数及代表编号排序；代表最多三篇且按核实数/编号；10 展开、11 收起", () => {
  const topics = [{ id: "b", docs: ["b", "a"] }, { id: "a", docs: ["c", "d"] }, { id: "small", docs: ["z"] }];
  const info = { a: { verified: 2, code: "A2" }, b: { verified: 3, code: "A10" }, c: { verified: 3, code: "A1" }, d: { verified: 1, code: "A3" }, z: { verified: 5, code: "Z1" } };
  assert.deepEqual(sortTopics(topics, info).map(t => t.id), ["a", "b", "small"]);
  assert.deepEqual(pickReps([{ id: "a", verified: 2, code: "A2" }, { id: "b", verified: 3, code: "A10" }, { id: "c", verified: 3, code: "A1" }, { id: "d", verified: 1, code: "A3" }]).map(x => x.id), ["c", "b", "a"]);
  assert.equal(comparisonDefaultOpen(10), true); assert.equal(comparisonDefaultOpen(11), false);
});

test("S05-U21：合法合并可执行多轮，最终没有单篇主题且主要结论每主题最多三条", async () => {
  const docs = Array.from({ length: 6 }, (_, i) => ({ id: `d${i}`, name: `N0${i + 1}_主题_2024.pdf`, card: { items: Array.from({ length: 5 }, (_, k) => ({ item: `项${k}`, text: "有效概括", quote: `原文${i}-${k}`, page: 1, verified: k < 4 })) } }));
  const model = { provider: "mock", calls: [], async chat(req) {
    const phase = req.meta.phase; this.calls.push({ phase });
    if (phase === "group") return { ok: true, content: JSON.stringify({ topics: docs.map((d, i) => ({ name: `主题${i + 1}`, docs: [d.name.replace(/\.pdf$/, "")], conclusions: [] })), irrelevant: [] }), usage: { inputTokens: 1, outputTokens: 1 } };
    const input = JSON.parse(req.messages[1].content.slice(req.messages[1].content.lastIndexOf("（JSON）：") + "（JSON）：".length));
    const sorted = [...input].sort((a, b) => a.docs - b.docs || a.id.localeCompare(b.id));
    const from = sorted[0], to = sorted[sorted.length - 1];
    return { ok: true, content: JSON.stringify({ merges: [{ from: from.id, to: to.id, reason: "合并单篇主题" }] }), usage: { inputTokens: 1, outputTokens: 1 } };
  } };
  const a = createAnalysis({ model, retryDelaysMs: [1, 1, 1] });
  a.setDocs(docs); await a.group();
  assert.equal(a.state().grouping.status, "done");
  assert.equal(a.effectiveTopics().length, 1);
  assert.equal(a.effectiveTopics()[0].docs.length, 6);
  assert.equal(a.state().grouping.merged.length, 5);
});

test("S05-U23：12 个主题经两轮合法合并为 10 个后停止，每篇仍只属于一个主题", async () => {
  const docs = Array.from({ length: 24 }, (_, i) => ({ id: `d${i}`, name: `N${String(i + 1).padStart(2, "0")}_主题_2024.pdf`, card: { items: Array.from({ length: 5 }, (_, k) => ({ item: `项${k}`, text: "有效概括", quote: `原文${i}-${k}`, page: 1, verified: true })) } }));
  const model = { provider: "mock", calls: [], async chat(req) {
    const phase = req.meta.phase; this.calls.push({ phase });
    if (phase === "group") {
      const topics = Array.from({ length: 12 }, (_, t) => ({ name: `主题${t + 1}`, docs: docs.slice(t * 2, t * 2 + 2).map(d => d.name.replace(/\.pdf$/, "")), conclusions: [] }));
      return { ok: true, content: JSON.stringify({ topics, irrelevant: [] }), usage: { inputTokens: 1, outputTokens: 1 } };
    }
    const marker = "（JSON）：", text = req.messages[1].content, input = JSON.parse(text.slice(text.lastIndexOf(marker) + marker.length));
    return { ok: true, content: JSON.stringify({ merges: [{ from: input[input.length - 1].id, to: input[0].id, reason: "并入最相近主题" }] }), usage: { inputTokens: 1, outputTokens: 1 } };
  } };
  const a = createAnalysis({ model, retryDelaysMs: [1, 1, 1] });
  a.setDocs(docs); await a.group();
  assert.equal(a.state().grouping.status, "done");
  assert.equal(a.effectiveTopics().length, 10);
  assert.equal(a.effectiveTopics().flatMap(t => t.docs).length, 24);
  assert.equal(new Set(a.effectiveTopics().flatMap(t => t.docs)).size, 24);
  assert.equal(a.state().grouping.merged.length, 2);
});

test("S05-U22：编号表只收已核实摘录，并保留识别文字来源供主题/对比表使用", () => {
  const docs = [{ id: "ocr", name: "N17_扫描_2024.pdf", card: { items: [
    { item: "研究问题", text: "概括", quote: "识别原文", page: 3, verified: true, verifyBy: "ocr" },
    { item: "数据或材料", text: "概括", quote: "坏摘录", page: 4, verified: false },
  ] } }];
  const q = numberQuotes(docs);
  assert.equal(q.length, 1); assert.equal(q[0].verifyBy, "ocr"); assert.equal(q[0].page, 3);
});
