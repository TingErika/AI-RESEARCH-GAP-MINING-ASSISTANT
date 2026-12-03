/* 第 3 屏卡片与识别状态 HTML（v0.3；新增 TB308 的 card list/i 证据导航）。
   文字、按钮名、标识照 05-原型/index.html 第 3 步和 04 的 4.4、TB108、TB109、TB110、P9、P34、P39、P48：
   - 卡片 5 项，每项带原文摘录和页码；「文中未找到」照写、不补写；
   - 每条摘录的核实状态：已核实 / 已核实（识别文字）/ 未核实；
   - 英文摘录的中文翻译旁标「AI 翻译」；翻译没有成功时写明；
   - 已核实的不到 3 条：卡片上写「能用的证据太少」；
   - 失败：这一篇上标出，中文说明和处理办法，以及「重试」；重试过一次仍失败（或重试也没用）才给「不带它继续」；
   - 需识别的篇：处理状态「等待」加一句原因，不算失败（主会话 2026-12-01 代定）。
   所有显示到页面上的文字都经过 escapeHtml（04 的 P40、TB121）。 */

import { escapeHtml as esc } from "../core/util.js";
import { CARD_ITEMS, NOT_FOUND } from "../core/card-parse.js";
import { VERIFY_EXPLANATION, MIN_VERIFIED } from "../core/verify.js";
import { PROC, PROC_TEXT, OCR_WAIT_REASON } from "../core/process-util.js";
import { OCR_PAGE, OCR_PAGE_TEXT, ocrProgress } from "../core/ocr.js";
import { term } from "./terms.js";

export const AI_TAG = "AI 生成";
export const AI_TRANSLATE_TAG = "AI 翻译";
export const CARD_AREA_NOTE = "处理完一篇显示一篇，可以先翻看。";
export const TOO_FEW_NOTE = "已核实的摘录不到 " + MIN_VERIFIED + " 条，这一篇不当缺口和选题的支撑文献。";
export const ENGLISH_NOTE = "英文摘录保留原文，后面附中文翻译（" + AI_TRANSLATE_TAG + "）。";
export const EXCLUDED_NOTE = "已取消勾选，不再纳入分析；已出的要点卡片留着";
export const REREQUEST_NOTE = "已核实的摘录不到 " + MIN_VERIFIED + " 条，已自动重新请求一次。";

export function aiTag(text) { return '<span class="ai-tag">' + esc(text) + "</span>"; }

/* 核实状态的标签 */
export function vf(verified, ocr) {
  if (verified) return '<span class="vf y">已核实' + (ocr ? "（识别文字）" : "") + "</span>";
  return '<span class="vf n">未核实</span>';
}

/* 处理状态的标签（P34 的六种用词；new 按等待显示），能带原因的后面带一句原因 */
export function procBadge(it) {
  const proc = it.proc;
  const cls = proc === PROC.FAIL ? "bad" : proc === PROC.DONE ? "ok" : proc === PROC.OCR ? "ocr" : proc === PROC.RUN ? "run" : "wait";
  const text = PROC_TEXT[proc] || proc;
  let reason = "";
  if (proc === PROC.WAIT && it.waitReason) reason = it.waitReason;
  else if (proc === PROC.WAIT && it.interrupted) reason = "排在最前，接着做";
  else if (proc === PROC.NEW) reason = "处理结束以后追加的，点了「处理新增的 N 篇」才处理";
  else if (proc === PROC.STOPPED) reason = "点「继续处理」从这一篇接着做";
  else if (proc === PROC.OCR) reason = "正在识别成文字";
  else if (proc === PROC.DONE && it.verifiedCount != null) reason = "已核实 " + it.verifiedCount + " / 5 条";
  if (proc === PROC.FAIL) return '<span class="st ' + cls + '">失败</span>';
  return '<span class="st ' + cls + '">' + esc(text) + "</span>" + (reason ? '<span class="small muted"> ' + esc(reason) + "</span>" : "") + (it.excluded ? '<span class="small muted"> ' + esc(EXCLUDED_NOTE) + "</span>" : "");
}

/* 卡片的一条 */
export function itemHtml(item, i, { fileId = "", ocrPages = [] } = {}) {
  const name = CARD_ITEMS[i] || item.item || ("第 " + (i + 1) + " 项");
  let h = '<div class="it"><b>' + esc(name) + "</b>：";
  if (item.notFound || item.quote === NOT_FOUND || !item.quote) {
    h += '<span class="ex miss">文中未找到</span><span class="meta">不补写</span></div>';
    return h;
  }
  h += esc(item.text || "") + ' <span class="small muted">（' + AI_TAG + "）</span>";
  const unv = item.verified === false;
  h += '<span class="ex' + (unv ? " unv" : "") + '">' + esc(item.quote) + "</span>";
  if (item.translationAI && item.translation) h += '<span class="tr">' + aiTag(AI_TRANSLATE_TAG) + " " + esc(item.translation) + "</span>";
  else if (item.translationError) h += '<span class="tr err">中文翻译没有成功，只显示原文。</span>';
  const isOcr = item.verifyBy === "ocr" || (ocrPages || []).includes(item.page);
  const page = Number.isInteger(item.page) && item.page > 0 ? item.page : null;
  h += '<span class="meta">' + vf(item.verified, isOcr) + (page ? " · 第 " + page + " 页" : "") + (page ? ' · <button type="button" class="tiny" data-act="seeQuote" data-id="' + esc(fileId) + '" data-i="' + i + '" data-list="' + esc(fileId ? "card:" + fileId : "") + '">查看原文</button>' : "") + "</span></div>";
  return h;
}

export function ocrDetailsHtml(it) {
  const p = ocrProgress(it);
  if (!p.total || !it.ocr) return "";
  const open = it.proc === PROC.OCR || p.failed ? " open" : "";
  const rows = Object.values(it.ocr.pages || {}).sort((a, b) => a.page - b.page).map(rec => {
    const label = OCR_PAGE_TEXT[rec.status] || rec.status;
    let h = '<li data-ocr-page="' + rec.page + '"><b>第 ' + rec.page + ' 页：' + esc(label) + '</b>' + (rec.simulated ? ' <span class="st ocr">模拟</span>' : "");
    if (rec.status === OCR_PAGE.FAILED) {
      h += '<div class="small">' + esc(rec.fail?.message || "这一页没有识别成功") + ' <button type="button" class="tiny" data-act="retryOcrPage" data-id="' + esc(it.id) + '" data-page="' + rec.page + '">重试这一页</button></div>';
    } else if (rec.text) h += '<div class="small muted">' + esc(rec.text.slice(0, 180)) + (rec.text.length > 180 ? "…" : "") + "</div>";
    return h + "</li>";
  }).join("");
  return '<details class="ocr-pages"' + open + '><summary>识别页进度：已处理 ' + p.settled + ' / ' + p.total + ' 页；成功 ' + p.recognized + ' 页，空白 ' + p.blank + ' 页，失败 ' + p.failed + ' 页</summary><ol>' + rows + '</ol></details>';
}

/* 整张卡片（已完成的篇） */
export function cardHtml(it, card, { fileId = "", ocrPages = [] } = {}) {
  let h = '<div class="card" id="card-' + esc(fileId) + '"><div class="hd"><span class="nm">' + esc(it.name) + "</span>" + procBadge(it) + "</div>";
  if (it.excluded) h += '<div class="small muted">' + esc(EXCLUDED_NOTE) + "。</div>";
  const items = card?.items || [];
  const verified = items.filter(x => x.verified).length;
  h += '<div class="small muted card-title">要点卡片（5 项） ' + aiTag(AI_TAG) + (verified < MIN_VERIFIED ? ' <span class="st ocr">能用的证据太少</span>' : "") + "</div>";
  h += items.map((x, i) => itemHtml(x, i, { fileId, ocrPages })).join("");
  if (verified < MIN_VERIFIED) h += '<div class="box amber small"><b>能用的证据太少</b>：' + esc(TOO_FEW_NOTE) + "</div>";
  if (items.some(x => x.translationAI || x.translationError)) h += '<div class="small muted">' + esc(ENGLISH_NOTE) + "</div>";
  if (it.rerequested) h += '<div class="small muted">' + esc(REREQUEST_NOTE) + (it.rerequestError ? "重新请求出错：" + esc(it.rerequestError) : "") + "</div>";
  h += ocrDetailsHtml(it);
  h += "</div>";
  return h;
}

/* 失败的一篇：标出、中文说明和处理办法、「重试」；重试过一次仍失败或重试也没用时给「不带它继续」 */
export function failHtml(it, { canSkip = false, password = false } = {}) {
  const f = it.fail || {};
  let h = '<div class="card fail" id="card-' + esc(it.id) + '"><div class="hd"><span class="nm">' + esc(it.name) + "</span>" + procBadge(it) + "</div>";
  h += '<div class="box red small"><b>处理失败：' + esc(f.title || "处理失败") + "</b><br><span>" + esc(f.message || "") + "</span><br><span>处理办法：" + esc(f.advice || "") + "</span>";
  h += '<div class="row" style="margin-top:6px"><button type="button" data-act="retry" data-id="' + esc(it.id) + '">重试</button>' + (canSkip ? '<button type="button" data-act="skip" data-id="' + esc(it.id) + '">不带它继续</button>' : "") + "</div></div>";
  return h + ocrDetailsHtml(it) + "</div>";
}

/* 还没出卡片、也没失败的一篇（等待、处理中、已停止、等识别） */
export function pendingHtml(it) {
  return '<div class="card pending" id="card-' + esc(it.id) + '"><div class="hd"><span class="nm">' + esc(it.name) + "</span>" + procBadge(it) + "</div>" +
    (it.proc === PROC.WAIT && it.waitReason === OCR_WAIT_REASON ? '<div class="box amber small"><b>等待</b>：' + esc(it.waitReason) + "。不算失败，不挡着进入下一步。</div>" : "") + ocrDetailsHtml(it) + "</div>";
}

/* 「已核实」「未核实」是什么意思，写在卡片上方（04 的 P9 第⑥条、P26） */
export function verifyExplanation() {
  return '<p class="small muted verify-note">' + term("已核实与未核实") + '。' + esc(VERIFY_EXPLANATION) + "</p>";
}
