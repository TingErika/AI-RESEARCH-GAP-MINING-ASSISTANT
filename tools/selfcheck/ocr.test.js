/* 开发自测：第 5 步页级 OCR。全部使用模拟 vision 和假图片，不联网。v0.1。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createPipeline, PROC, RUN_STATUS } from "../../web/app/core/process.js";
import { createMockCardModel } from "../../web/app/core/mock-cards.js";
import { READ_STATUS } from "../../web/app/core/pdf-text.js";
import { StorageFullError } from "../../web/app/core/store.js";
import { OCR_PAGE, EMPTY_PAGE_TEXT, buildOcrRequest, parseOcrResponse, ensureOcrState, mergeOcrDoc, ocrProgress } from "../../web/app/core/ocr.js";
import { createFakeClock, flush } from "./helpers.js";

const zh = n => Array.from({ length: 6 }, (_, i) => `这是第 ${n} 页的第 ${i + 1} 句话，讲的是人工智能对就业的影响。`).join("");
function doc(id, n, extra = {}) {
  return { id, name: id + ".pdf", pageCount: n, status: READ_STATUS.NEED_OCR, ocrPages: Array.from({ length: n }, (_, i) => i + 1), pages: Array.from({ length: n }, (_, i) => ({ page: i + 1, text: null })), ...extra };
}
const entry = d => ({ id: d.id, name: d.name, pageCount: d.pageCount, status: d.status, ocrPages: d.ocrPages });
function setup(docs, { scenario = "", byName = {}, store = null, timeoutMs, onStorageFull } = {}) {
  const clock = createFakeClock();
  const cfg = { scenario, byName, sleep: clock.sleep, now: clock.now };
  const model = createMockCardModel(cfg);
  const rendered = [];
  const renderer = { renderPage: async (d, page) => { rendered.push(d.id + ":" + page); return { dataUrl: "data:image/png;base64,ZmFrZQ==", width: 1200, height: 1600 }; }, release: async () => {} };
  const p = createPipeline({ model, getDoc: async id => docs.find(d => d.id === id), clock, ocr: renderer, store, timeoutMs, retryDelaysMs: [1000, 1000, 1000], onStorageFull });
  return { p, model, cfg, clock, rendered };
}
async function finish(p, clock) { await clock.runAll(); await p.whenIdle(); await flush(); }
const memStore = () => { const s = {}; return { s, loadRun: async () => structuredClone(s.run ?? null), saveRun: async v => { s.run = structuredClone(v); }, loadCards: async () => structuredClone(s.cards || {}), saveCard: async (id, c) => { (s.cards ||= {})[id] = structuredClone(c); }, loadUsage: async () => structuredClone(s.usage ?? null), saveUsage: async v => { s.usage = structuredClone(v); } }; };

test("OCR 请求带页码、图片和 phase=ocr；空文字字段才是空白，拒答和空响应不算成功", () => {
  const req = buildOcrRequest({ docId: "d", name: "N17.pdf", page: 3, pageCount: 24, image: "data:image/png;base64,AA==" });
  assert.equal(req.meta.phase, "ocr"); assert.equal(req.meta.page, 3); assert.equal(req.images.length, 1); assert.equal(req.json, true);
  assert.deepEqual(parseOcrResponse({ content: JSON.stringify({ text: "第3页文字" }) }), { ok: true, status: OCR_PAGE.DONE, text: "第3页文字" });
  assert.deepEqual(parseOcrResponse({ content: JSON.stringify({ text: "" }) }), { ok: true, status: OCR_PAGE.BLANK, text: EMPTY_PAGE_TEXT });
  assert.equal(parseOcrResponse({ content: "" }).ok, false);
  assert.equal(parseOcrResponse({ content: "抱歉，我无法识别。", outcome: "refuse" }).reason, "模型拒答");
});

test("失败阈值严格为 >20% 或可用页 <5；空白算成功但没有可用文字，部分页保留原文", () => {
  const it = { pageCount: 10, status: READ_STATUS.NEED_OCR, ocrPages: Array.from({ length: 10 }, (_, i) => i + 1) };
  ensureOcrState(it);
  Object.values(it.ocr.pages).forEach(r => { r.status = OCR_PAGE.DONE; r.text = zh(r.page); });
  for (const n of [1, 2]) { it.ocr.pages[n].status = OCR_PAGE.FAILED; it.ocr.pages[n].text = ""; }
  assert.equal(ocrProgress(it).wholeFailure, false, "10 页失败 2 页正好 20%");
  it.ocr.pages[3].status = OCR_PAGE.FAILED;
  assert.equal(ocrProgress(it).wholeFailure, true, "3/10 超过 20%");
  const six = { pageCount: 6, status: READ_STATUS.NEED_OCR, ocrPages: [1, 2, 3, 4, 5, 6] };
  ensureOcrState(six); Object.values(six.ocr.pages).forEach(r => { r.status = OCR_PAGE.DONE; r.text = zh(r.page); });
  six.ocr.pages[1].status = OCR_PAGE.FAILED; six.ocr.pages[1].text = "";
  assert.equal(ocrProgress(six).wholeFailure, false, "6 页失败 1 页后可用 5 页");
  const five = { ...six, pageCount: 5, ocrPages: [1, 2, 3, 4, 5], ocr: structuredClone(six.ocr) };
  assert.equal(ocrProgress(five).wholeFailure, true, "5 页失败 1 页后可用只有 4 页");
  six.ocr.pages[1].status = OCR_PAGE.BLANK; six.ocr.pages[1].text = EMPTY_PAGE_TEXT;
  assert.equal(ocrProgress(six).wholeFailure, false);
  assert.equal(ocrProgress(six).blank, 1);
  const partial = doc("p", 6, { status: READ_STATUS.TEXT, ocrPages: [2], pages: Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: zh(i + 1) })) });
  ensureOcrState(partial); partial.ocr.pages[2].status = OCR_PAGE.BLANK; partial.ocr.pages[2].text = EMPTY_PAGE_TEXT;
  const merged = mergeOcrDoc(partial, partial);
  assert.equal(merged.pages[1].text, ""); assert.equal(merged.pages[0].text, zh(1)); assert.equal(ocrProgress(partial).usable, 5);
});

test("整篇与部分页都逐页识别后出卡片；识别摘录标已核实（识别文字）", async () => {
  const scan = doc("scan", 6);
  const partial = doc("part", 6, { status: READ_STATUS.TEXT, ocrPages: [2], pages: Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: zh(i + 1) })) });
  const { p, clock, rendered } = setup([scan, partial]);
  p.enqueue([entry(scan), entry(partial)]); p.start(); await finish(p, clock);
  assert.equal(p.run.status, RUN_STATUS.FINISHED); assert.equal(p.progress().done, 2);
  assert.equal(rendered.filter(x => x.startsWith("scan:")).length, 6); assert.deepEqual(rendered.filter(x => x.startsWith("part:")), ["part:2"]);
  assert.ok(p.card("scan").items.every(x => x.status === "已核实（识别文字）" && x.verifyBy === "ocr"));
  assert.ok(p.card("part").items.find(x => x.page === 2).verified);
  assert.ok(p.usageReport().total.ocrInputTokens > 0);
});

test("单页失败与空白分别保留；重试这一页不重发成功页或空白页", async () => {
  const d = doc("scan", 10);
  const { p, model, cfg, clock } = setup([d], { scenario: "ocr-mixed" });
  p.enqueue([entry(d)]); p.start(); await finish(p, clock);
  assert.equal(p.item("scan").proc, PROC.DONE, p.item("scan").fail?.message);
  assert.equal(p.item("scan").ocr.pages[2].status, OCR_PAGE.BLANK);
  assert.equal(p.item("scan").ocr.pages[2].text, EMPTY_PAGE_TEXT);
  assert.equal(p.item("scan").ocr.pages[3].status, OCR_PAGE.FAILED);
  const attempts2 = p.item("scan").ocr.pages[2].attempts;
  const visionBefore = model.calls.filter(c => c.kind === "vision").length;
  cfg.scenario = "";
  assert.equal(p.retryOcrPage("scan", 3).ok, true);
  await finish(p, clock);
  assert.equal(p.item("scan").proc, PROC.DONE);
  assert.equal(p.item("scan").ocr.pages[3].status, OCR_PAGE.DONE);
  assert.equal(p.item("scan").ocr.pages[2].attempts, attempts2);
  assert.equal(model.calls.filter(c => c.kind === "vision").length, visionBefore + 1);
});

test("整篇失败时保留已识别页；整篇重试只补失败页", async () => {
  const d = doc("scan", 6);
  const { p, model, cfg, clock } = setup([d], { scenario: "ocr-whole-fail" });
  p.enqueue([entry(d)]); p.start(); await finish(p, clock);
  assert.equal(p.item("scan").proc, PROC.FAIL); assert.equal(p.item("scan").fail.kind, "ocr_failed");
  assert.match(p.item("scan").fail.message, /超过 20%|不到 5 页/);
  assert.equal(p.item("scan").ocr.pages[6].status, OCR_PAGE.DONE);
  cfg.scenario = ""; p.retry("scan"); await finish(p, clock);
  assert.equal(p.item("scan").proc, PROC.DONE);
  assert.equal(p.item("scan").ocr.pages[6].attempts, 1);
  assert.equal(model.calls.filter(c => c.kind === "vision" && c.request.meta.page === 6).length, 1);
});

test("模拟 OCR 超时与限流走现有 180 秒/重试机制；单页最终失败不拖住其它合格页", async () => {
  const slow = doc("slow", 10), limited = doc("limited", 10);
  const { p, clock } = setup([slow, limited], { byName: { slow: "ocr-timeout", limited: "rate_limit" }, timeoutMs: 180000 });
  p.enqueue([entry(slow), entry(limited)]); p.start(); await finish(p, clock);
  assert.equal(p.item("slow").proc, PROC.DONE, p.item("slow").fail?.message);
  assert.equal(p.item("slow").ocr.pages[2].status, OCR_PAGE.FAILED);
  assert.equal(p.item("slow").ocr.pages[2].attempts, 4);
  assert.equal(p.item("slow").ocr.pages[2].fail.kind, "timeout");
  assert.equal(p.item("limited").proc, PROC.DONE);
  assert.ok(Object.values(p.item("limited").ocr.pages).some(r => r.attempts >= 2));
});

test("刷新恢复先用已存 OCR 页重核卡片；未完成页只补缺失，成功页 attempts 不增加", async () => {
  const store = memStore(), d = doc("scan", 10);
  const first = setup([d], { store });
  first.p.enqueue([entry(d)]); first.p.start(); await finish(first.p, first.clock);
  const savedAttempts = Object.fromEntries(Object.entries(store.s.run.items.scan.ocr.pages).map(([n, r]) => [n, r.attempts]));
  const second = setup([d], { store });
  const loaded = await second.p.load();
  assert.equal(loaded.status, RUN_STATUS.FINISHED);
  assert.ok(second.p.card("scan").items.every(x => x.status === "已核实（识别文字）"));
  store.s.run.status = RUN_STATUS.RUNNING;
  store.s.run.items.scan.proc = PROC.OCR;
  store.s.run.items.scan.ocr.pages[1].status = OCR_PAGE.RUNNING;
  store.s.run.items.scan.ocr.pages[1].text = "";
  const third = setup([d], { store });
  const r = await third.p.load();
  assert.equal(r.status, RUN_STATUS.STOPPED); assert.equal(r.interrupted, true);
  assert.equal(third.p.item("scan").ocr.pages[1].status, OCR_PAGE.PENDING);
  third.p.resume(); await finish(third.p, third.clock);
  assert.equal(third.p.item("scan").proc, PROC.DONE);
  for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 10]) assert.equal(third.p.item("scan").ocr.pages[n].attempts, savedAttempts[n]);
  assert.equal(third.model.calls.filter(c => c.kind === "vision").length, 1);
});

test("OCR 与文字处理同时有在途请求；存储不足时停止保存并标出原因", async () => {
  const scan = doc("scan", 6), text = doc("text", 6, { status: READ_STATUS.TEXT, ocrPages: [], pages: Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: zh(i + 1) })) });
  const clock = createFakeClock(), base = createMockCardModel({ sleep: clock.sleep, now: clock.now, delayMs: 100 });
  let chat = 0, vision = 0, overlap = false;
  const model = { provider: "mock", calls: base.calls,
    chat: async req => { chat++; try { return await base.chat(req); } finally { chat--; } },
    vision: async req => { vision++; try { return await base.vision(req); } finally { vision--; } },
  };
  const origChat = model.chat, origVision = model.vision;
  model.chat = async req => { const r = origChat(req); overlap ||= vision > 0; return r; };
  model.vision = async req => { const r = origVision(req); overlap ||= chat > 0; return r; };
  const renderer = { renderPage: async () => "data:image/png;base64,ZmFrZQ==" };
  const p = createPipeline({ model, getDoc: async id => id === "scan" ? scan : text, clock, ocr: renderer, concurrency: 2 });
  p.enqueue([entry(scan), entry(text)]); p.start(); await finish(p, clock);
  assert.equal(overlap, true); assert.equal(p.progress().done, 2);

  const store = memStore(); let reported = false;
  const originalSave = store.saveRun;
  store.saveRun = async v => { if (v.items?.scan?.ocr?.pages?.[1]?.status === OCR_PAGE.DONE) throw new StorageFullError(new Error("模拟")); return originalSave(v); };
  const full = setup([doc("scan", 6)], { store, onStorageFull: () => { reported = true; } });
  full.p.enqueue([entry(doc("scan", 6))]); full.p.start(); await finish(full.p, full.clock);
  assert.equal(reported, true); assert.equal(full.p.item("scan").fail.kind, "storage_full");
});
