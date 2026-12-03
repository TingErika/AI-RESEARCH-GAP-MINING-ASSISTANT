/* 扫描页识别的请求、解析、页级状态与文献合并。v0.1（第 5 步，TB201）。
   图片只在浏览器里短暂使用；持久化的是每页状态、页码和识别文字，不保存 data URL。 */

import { extractJson, looksLikeRefusal } from "./card-parse.js";
import { READ_STATUS } from "./pdf-text.js";

export const OCR_PAGE = Object.freeze({ PENDING: "pending", RUNNING: "running", DONE: "done", BLANK: "blank", FAILED: "failed" });
export const OCR_PAGE_TEXT = Object.freeze({ pending: "等待识别", running: "识别中", done: "已识别", blank: "本页无文字", failed: "识别失败" });
export const EMPTY_PAGE_TEXT = "本页无文字";
export const MIN_USABLE_PAGES = 5;
export const MAX_OCR_FAILURE_RATIO = 0.2;

export function requiredOcrPages(x) {
  const pageCount = Math.max(0, Number(x?.pageCount) || 0);
  const listed = Array.isArray(x?.ocrPages) ? Array.from(new Set(x.ocrPages.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= pageCount))).sort((a, b) => a - b) : [];
  if (listed.length) return listed;
  if (x?.status === READ_STATUS.NEED_OCR || x?.needsOcr) return Array.from({ length: pageCount }, (_, i) => i + 1);
  return [];
}

export function ensureOcrState(it) {
  if (!it.ocr || typeof it.ocr !== "object") it.ocr = { version: 1, pages: {} };
  if (!it.ocr.pages || typeof it.ocr.pages !== "object") it.ocr.pages = {};
  it.ocr.version = 1;
  for (const page of requiredOcrPages(it)) {
    const old = it.ocr.pages[page];
    if (!old || typeof old !== "object" || !Object.values(OCR_PAGE).includes(old.status)) {
      it.ocr.pages[page] = { page, status: OCR_PAGE.PENDING, text: "", attempts: 0, fail: null, simulated: false };
    } else {
      old.page = page;
      old.attempts = Number(old.attempts) || 0;
      old.text = typeof old.text === "string" ? old.text : "";
    }
  }
  return it.ocr;
}

export function recoverOcrState(it) {
  if (!it?.ocr) return;
  ensureOcrState(it);
  for (const rec of Object.values(it.ocr.pages)) {
    if (rec.status === OCR_PAGE.RUNNING) rec.status = OCR_PAGE.PENDING;
  }
}

export function resetFailedOcrPages(it, onlyPage = null) {
  if (!it?.ocr) return [];
  ensureOcrState(it);
  const reset = [];
  for (const rec of Object.values(it.ocr.pages)) {
    if (onlyPage != null && rec.page !== Number(onlyPage)) continue;
    if (rec.status === OCR_PAGE.FAILED) {
      rec.status = OCR_PAGE.PENDING;
      rec.fail = null;
      reset.push(rec.page);
    }
  }
  return reset;
}

export function parseOcrResponse(result) {
  const content = typeof result === "string" ? result : result?.content;
  const outcome = typeof result === "object" ? result?.outcome : "";
  if (outcome === "refuse") return { ok: false, reason: "模型拒答" };
  if (outcome === "empty") return { ok: false, reason: "返回空的内容；空白页也要明确返回空文字字段" };
  const s = String(content ?? "").trim();
  if (!s) return { ok: false, reason: "返回空的内容；空白页也要明确返回空文字字段" };
  if (looksLikeRefusal(s)) return { ok: false, reason: "模型拒答" };
  const obj = extractJson(s);
  if (obj && typeof obj === "object" && !Array.isArray(obj) && typeof obj.text === "string") {
    const text = obj.text.trim();
    return text && text !== EMPTY_PAGE_TEXT ? { ok: true, status: OCR_PAGE.DONE, text } : { ok: true, status: OCR_PAGE.BLANK, text: EMPTY_PAGE_TEXT };
  }
  if (s === EMPTY_PAGE_TEXT) return { ok: true, status: OCR_PAGE.BLANK, text: EMPTY_PAGE_TEXT };
  if (/^[{[]/.test(s)) return { ok: false, reason: "识别结果里没有 text 文字字段" };
  return { ok: true, status: OCR_PAGE.DONE, text: s };
}

export function buildOcrRequest({ docId, name, page, pageCount = null, image }) {
  return {
    messages: [
      { role: "system", content: "你是文献扫描页的文字识别器。逐字识别图片里看得见的文字，保持原有阅读顺序和段落；不要概括、翻译或补写。只返回 JSON 对象：{\"text\":\"识别文字\"}。如果这一页确实没有文字，返回 {\"text\":\"\"}。" },
      { role: "user", content: "请识别文献「" + String(name || "") + "」的 PDF 第 " + page + " 页。不要识别其它页。" },
    ],
    images: [image],
    meta: { phase: "ocr", docId, name, page, pageCount },
    thinking: false,
    json: true,
  };
}

export function mergeOcrDoc(doc, it) {
  const pageCount = Math.max(0, Number(doc?.pageCount ?? it?.pageCount) || 0);
  const required = requiredOcrPages({ ...doc, ...it, pageCount });
  if (!required.length) return doc;
  ensureOcrState(it);
  const wanted = new Set(required);
  const raw = new Map((doc?.pages || []).map((p, i) => [Number(p.page) || i + 1, p]));
  const pages = [];
  for (let page = 1; page <= pageCount; page++) {
    const original = raw.get(page) || { page, text: null };
    if (!wanted.has(page)) { pages.push({ ...original, page }); continue; }
    const rec = it.ocr.pages[page];
    if (rec?.status === OCR_PAGE.DONE) pages.push({ ...original, page, text: rec.text, ocr: true, simulated: !!rec.simulated });
    else if (rec?.status === OCR_PAGE.BLANK) pages.push({ ...original, page, text: "", ocr: true, blank: true, simulated: !!rec.simulated });
    else pages.push({ ...original, page, text: "", ocrFailed: rec?.status === OCR_PAGE.FAILED });
  }
  return { ...doc, pageCount, pages, ocrPages: required.filter(page => it.ocr.pages[page]?.status === OCR_PAGE.DONE) };
}

export function ocrProgress(it, doc = null) {
  const required = requiredOcrPages(it);
  if (!required.length || !it?.ocr) return { total: 0, settled: 0, recognized: 0, blank: 0, failed: 0, running: 0, remaining: 0, usable: 0, failedPages: [], failureRatio: 0, wholeFailure: false, reason: "" };
  ensureOcrState(it);
  const records = required.map(page => it.ocr.pages[page]);
  const recognized = records.filter(r => r.status === OCR_PAGE.DONE).length;
  const blank = records.filter(r => r.status === OCR_PAGE.BLANK).length;
  const failedPages = records.filter(r => r.status === OCR_PAGE.FAILED).map(r => r.page);
  const running = records.filter(r => r.status === OCR_PAGE.RUNNING).length;
  const settled = recognized + blank + failedPages.length;
  const merged = doc ? mergeOcrDoc(doc, it) : null;
  const usable = merged ? (merged.pages || []).filter(p => typeof p.text === "string" && p.text.trim() && p.text.trim() !== EMPTY_PAGE_TEXT).length :
    Math.max(0, (Number(it.pageCount) || 0) - required.length) + records.filter(r => r.status === OCR_PAGE.DONE && r.text.trim()).length;
  const totalPages = Math.max(1, Number(it.pageCount) || required.length);
  const failureRatio = failedPages.length / totalPages;
  const tooManyFailures = failureRatio > MAX_OCR_FAILURE_RATIO;
  const tooFewUsable = usable < MIN_USABLE_PAGES;
  const wholeFailure = settled === required.length && (tooManyFailures || tooFewUsable);
  const reasons = [];
  if (tooManyFailures) reasons.push("失败页 " + failedPages.length + " / " + totalPages + " 页，超过 20%");
  if (tooFewUsable) reasons.push("可用页只有 " + usable + " 页，不到 " + MIN_USABLE_PAGES + " 页");
  return { total: required.length, settled, recognized, blank, failed: failedPages.length, running, remaining: required.length - settled, usable, failedPages, failureRatio, wholeFailure, reason: reasons.join("；") };
}
