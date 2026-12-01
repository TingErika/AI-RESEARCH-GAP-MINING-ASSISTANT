/* 读出 PDF 每一页的文字，并按 04 的 P5 判定读取状态。
   页码一律指 PDF 从 1 数起的第几页（04 的 P9 第①条），不是页面上印的页码。
   判定部分（classifyPage、classifyDocument）是纯函数，不依赖 pdf.js，方便单测。 */

import { toBytes } from "./fingerprint.js";

/* ---------- 读取状态和原因的用词（04 的 P34、P5、ER04） ---------- */

export const READ_STATUS = Object.freeze({
  TEXT: "能读出文字",
  NEED_OCR: "需识别",
  TITLE_ONLY: "只有题录",
  LOCKED: "带密码",
  BROKEN: "已损坏",
});
export const OCR_REASON = Object.freeze({
  IMAGE: "每一页都是图片",
  GARBLED: "读出来的文字是乱码",
});
/* 清单里「带密码」「已损坏」旁边的中文说明（04 的 ER04、TB118；句子照原型） */
export const PROBLEM_TEXT = Object.freeze({
  password: "这篇 PDF 设了打开密码，读不出文字",
  broken: "文件不完整，或者不是有效的 PDF，打不开",
});

/* ---------- P5 的三个数字 ---------- */
/* 可读的字符不到 50 个，这一页算读不出文字 */
export const MIN_READABLE_CHARS = 50;
/* 替换符、私有区字符、控制字符加起来占到一半以上，这一页算乱码 */
export const GARBLED_RATIO = 0.5;
/* 整篇合计，字母、数字、汉字以外的字符（标点、各种符号，坏字符也算在内）占到非空白字符的三成以上（含三成），整篇也算乱码
   （04 v0.5 加的一条，为了抓住 N01 这种随机字母加符号、没有汉字的乱码）。判定时用整数比「符号数 × 10 ≥ 非空白字符数 × 3」，不受小数误差影响 */
export const SYMBOL_RATIO = 0.3;

const READABLE_RE = /^[\p{L}\p{N}]$/u;       /* 字母、数字、汉字（汉字属于字母类） */
const WS_RE = /\s/u;
const TAB = String.fromCharCode(9);
const LF = String.fromCharCode(10);
const REPLACEMENT = String.fromCharCode(0xFFFD);

/* 坏字符分三类：repl 替换符（U+FFFD）；pua 私有区字符（U+E000 至 U+F8FF，以及第 15、16 平面的私有区）；
   ctrl 控制字符（换行和制表符除外）。不是坏字符返回空串。 */
export function badCharKind(ch) {
  const c = ch.codePointAt(0);
  if (ch === REPLACEMENT) return "repl";
  if ((c >= 0xE000 && c <= 0xF8FF) || (c >= 0xF0000 && c <= 0xFFFFD) || (c >= 0x100000 && c <= 0x10FFFD)) return "pua";
  if ((c < 0x20 || (c >= 0x7F && c <= 0x9F)) && ch !== LF && ch !== TAB) return "ctrl";
  return "";
}
export function isBadChar(ch) {
  return badCharKind(ch) !== "";
}

/* 一页的判定（P5）：
   - text == null 表示取不出文字层；text 为空串也是。算「读不出文字」。
   - 去掉空白以后，字母、数字、汉字是「可读的字符」，不到 50 个算「读不出文字」。
   - 可读的字符之外，替换符、私有区字符、控制字符（换行和制表符除外）是「坏字符」；
     坏字符占到这一页非空白字符的一半以上，算「乱码」。
     （P5 原文写「可读的字符里……占到一半以上」，但坏字符按定义不属于可读的字符，
       所以分母取这一页去掉空白以后的全部字符；这是对原文的唯一一处解释。）
   返回 { kind: "text" | "unreadable" | "garbled", why, readable, bad, repl, pua, ctrl, other } */
export function classifyPage(text) {
  const zero = { readable: 0, bad: 0, repl: 0, pua: 0, ctrl: 0, other: 0 };
  if (text == null || text === "") return { kind: "unreadable", why: "no-text", ...zero };
  let readable = 0, repl = 0, pua = 0, ctrl = 0, other = 0;
  for (const ch of text) {
    if (WS_RE.test(ch)) continue;
    if (READABLE_RE.test(ch)) { readable++; continue; }
    const kind = badCharKind(ch);
    if (kind === "repl") repl++;
    else if (kind === "pua") pua++;
    else if (kind === "ctrl") ctrl++;
    else other++;
  }
  const bad = repl + pua + ctrl;
  const counts = { readable, bad, repl, pua, ctrl, other };
  if (readable < MIN_READABLE_CHARS) return { kind: "unreadable", why: "few-readable", ...counts };
  const total = readable + bad + other;
  if (bad >= total * GARBLED_RATIO) return { kind: "garbled", why: "garbled", ...counts };
  return { kind: "text", why: "", ...counts };
}

/* 整篇的判定（P5）。pages: [{ page: 页码（从 1 起）, text: 这一页的文字或 null }]
   先按页判，再按整篇判，顺序是：
   ① 每一页都读不出文字或乱码（按页的规则）：整篇「需识别」，原因写「每一页都是图片」（全部读不出文字）
     或「读出来的文字是乱码」（全部乱码）；两种都有的，按多的那种写，一样多写「每一页都是图片」。
   ② 不是每一页都坏，但整篇合计：把每一页读出的文字合在一起，非空白字符里字母、数字、汉字以外的字符
     （标点符号、各种符号，替换符、私有区字符、控制字符这些坏字符也算）占到三成以上（含三成）：
     整篇「需识别」，原因写「读出来的文字是乱码」，每一页都按要识别算（ocrPages 是全部页码）。
   ③ 都不是：整篇「能读出文字」，ocrPages 是按页要识别的页码，清单里写「有 N 页需识别」。
   为什么①在②前面：每一页都已经按页判出结果时，用按页的原因更准。例如扫描件的文字层只剩页码「- 1 -」，
   整篇符号占比很高，但它是图片不是乱码；每一页都按页判成乱码的，两条规则结论相同，不冲突。
   返回 { status, reason, by: "page" | "whole" | null（整篇是哪一条判出来的）, symbolRatio（整篇符号占比）,
          pageCount, ocrPages, ocrPageCount, pages }。
   pages 里每一页的 kind 仍是按页的结果，整篇乱码（②）不改写它。 */
export function classifyDocument(pages) {
  const list = Array.isArray(pages) ? pages : [];
  const infos = list.map(p => ({ page: p.page, ...classifyPage(p.text) }));
  const badInfos = infos.filter(i => i.kind !== "text");
  const totals = infos.reduce((t, i) => ({ readable: t.readable + i.readable, bad: t.bad + i.bad, other: t.other + i.other }), { readable: 0, bad: 0, other: 0 });
  const nonWs = totals.readable + totals.bad + totals.other;   /* 整篇的非空白字符数 */
  const symbols = totals.bad + totals.other;                   /* 字母、数字、汉字以外的字符数 */
  const symbolRatio = nonWs ? symbols / nonWs : 0;
  const wholeGarbled = nonWs > 0 && symbols * 10 >= nonWs * 3;   /* 即 symbolRatio >= SYMBOL_RATIO */
  if (list.length && badInfos.length === list.length) {
    const garbled = badInfos.filter(i => i.kind === "garbled").length;
    const unreadable = badInfos.length - garbled;
    const reason = garbled === 0 || unreadable >= garbled ? OCR_REASON.IMAGE : OCR_REASON.GARBLED;
    return { status: READ_STATUS.NEED_OCR, reason, by: "page", symbolRatio, pageCount: list.length, ocrPages: badInfos.map(i => i.page), ocrPageCount: list.length, pages: infos };
  }
  if (wholeGarbled) {
    return { status: READ_STATUS.NEED_OCR, reason: OCR_REASON.GARBLED, by: "whole", symbolRatio, pageCount: list.length, ocrPages: list.map(p => p.page), ocrPageCount: list.length, pages: infos };
  }
  return { status: READ_STATUS.TEXT, reason: null, by: null, symbolRatio, pageCount: list.length, ocrPages: badInfos.map(i => i.page), ocrPageCount: badInfos.length, pages: infos };
}

/* ---------- 用 pdf.js 抽文字 ---------- */

/* Node 24 的 V8 还没有两个很新的标准方法，而 pdf.js 6.5 的正式版会用到：
   - Uint8Array.prototype.toHex（PDF 缺 /ID 时算指纹用到）
   - Map.prototype.getOrInsertComputed（解密带密码的 PDF 时用到）
   Chrome 140 起浏览器里自带，下面只在缺失时按标准语义补上；网页里不会触发。 */
function ensureRuntimeMethods() {
  if (typeof Uint8Array.prototype.toHex !== "function") {
    Object.defineProperty(Uint8Array.prototype, "toHex", {
      value: function toHex() { let s = ""; for (const b of this) s += b.toString(16).padStart(2, "0"); return s; },
      enumerable: false, writable: true, configurable: true,
    });
  }
  if (typeof Map.prototype.getOrInsertComputed !== "function") {
    Object.defineProperty(Map.prototype, "getOrInsertComputed", {
      value: function getOrInsertComputed(key, callbackfn) {
        if (typeof callbackfn !== "function") throw new TypeError("getOrInsertComputed 的参数要是函数");
        if (this.has(key)) return this.get(key);
        const value = callbackfn(key);
        if (value === undefined) throw new TypeError("getOrInsertComputed 的函数返回了 undefined");
        this.set(key, value);
        return value;
      },
      enumerable: false, writable: true, configurable: true,
    });
  }
}

const isNode = typeof process === "object" && !!process.versions?.node;
let pdfjsPromise = null;

/* 相对路径，发布在子路径下也能用 */
const WORKER_URL = new URL("../../vendor/pdfjs/pdf.worker.mjs", import.meta.url).href;
const CMAP_URL = new URL("../../vendor/pdfjs/cmaps/", import.meta.url).href;
const FONT_URL = new URL("../../vendor/pdfjs/standard_fonts/", import.meta.url).href;

async function loadPdfjs() {
  ensureRuntimeMethods();
  if (!pdfjsPromise) {
    pdfjsPromise = import("../../vendor/pdfjs/pdf.mjs").then(lib => {
      if (!lib.GlobalWorkerOptions.workerSrc) lib.GlobalWorkerOptions.workerSrc = WORKER_URL;
      return lib;
    });
  }
  return pdfjsPromise;
}

/* pdf.js 在 Node 里用 fs.readFile 读 cMap 和字体文件，所以要给文件系统路径（斜杠、以 / 结尾）；
   浏览器里给网址。调用方也可以自己传 cMapUrl / standardFontDataUrl 覆盖。 */
async function resolvePaths(opts) {
  let cMapUrl = opts.cMapUrl || CMAP_URL;
  let standardFontDataUrl = opts.standardFontDataUrl || FONT_URL;
  if (isNode && !(opts.cMapUrl && opts.standardFontDataUrl)) {
    const { fileURLToPath } = await import("node:url");
    const toFsPath = url => fileURLToPath(url).split("\\").join("/") + "/";
    if (!opts.cMapUrl) cMapUrl = toFsPath(CMAP_URL);
    if (!opts.standardFontDataUrl) standardFontDataUrl = toFsPath(FONT_URL);
  }
  return { cMapUrl, standardFontDataUrl };
}

/* 把 pdf.js 的文字项拼成一段文字：项与项之间加空格，遇到行末加换行 */
export function itemsToText(items) {
  let out = "";
  for (const it of items) {
    if (typeof it?.str !== "string") continue;
    out += it.str;
    out += it.hasEOL ? LF : " ";
  }
  return out;
}

/* pdf.js 库对象（加载一次，以后复用）。原文栏画页面时用它 */
export function getPdfjs() {
  return loadPdfjs();
}

/* 用同一套参数打开一个 PDF，返回 pdf.js 的 loadingTask（task.promise 得到 doc；用完 task.destroy()）。
   抽文字和原文栏画页面都走这里，保证两边的 cMap、字体、worker 设置一致。 */
export async function openPdfDocument(data, opts = {}) {
  const lib = await loadPdfjs();
  const paths = await resolvePaths(opts);
  /* 复制一份交给 pdf.js：它会把这份数据的缓冲区转移给 worker（缓冲区被拿走），复制一份，调用方手里的数据不受影响 */
  return lib.getDocument({
    data: toBytes(data).slice(),
    password: opts.password || null,
    cMapUrl: paths.cMapUrl,
    cMapPacked: true,
    standardFontDataUrl: paths.standardFontDataUrl,
    isEvalSupported: false,
    verbosity: lib.VerbosityLevel.ERRORS,
  });
}

/* 读出每一页的文字。
   data：Uint8Array 或 ArrayBuffer（整个 PDF 文件）。
   opts.password：使用者给的密码（可省）。
   返回 { ok: true, pageCount, pages: [{ page, text }], pageErrors: [] }
   或   { ok: false, kind: "password" | "broken", error: { name, message } } */
export async function extractPdfText(data, opts = {}) {
  const task = await openPdfDocument(data, opts);
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    try { await task.destroy(); } catch { /* 忽略 */ }
    const kind = e?.name === "PasswordException" ? "password" : "broken";
    return { ok: false, kind, error: { name: String(e?.name || "Error"), message: String(e?.message || e) } };
  }
  const pages = [];
  const pageErrors = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      let text = null;
      try {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        text = itemsToText(content.items);
        page.cleanup();
      } catch (e) {
        pageErrors.push({ page: i, name: String(e?.name || "Error"), message: String(e?.message || e) });
      }
      pages.push({ page: i, text });
    }
  } finally {
    try { await task.destroy(); } catch { /* 忽略 */ }
  }
  return { ok: true, pageCount: doc.numPages, pages, pageErrors };
}
