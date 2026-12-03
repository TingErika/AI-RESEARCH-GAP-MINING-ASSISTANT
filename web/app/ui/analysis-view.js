/* 第 4 至 7 屏共用的小块 HTML（v0.4）：证据、list/i 导航语义、识别核实、研究思路和评分。
   文字、按钮名照 05-原型/index.html 第 4 至 6 步和 04 的 4.5 至 4.7、P9、P16、P22、P48。所有显示到页面上的文字都经过 escapeHtml。
   v0.2（2026-12-03）：无效研究思路出处显示「未核实」，不使用「AI 的推测」标签。 */

import { escapeHtml as esc } from "../core/util.js";
import { aiTag, AI_TAG, vf } from "./card-view.js";
import { IDEA_FROM_DOC, IDEA_AI, SCORING_RULE } from "../core/analysis-util.js";
import { codeOf, docKey } from "../core/analysis-prompt.js";

export { aiTag, AI_TAG };
export const AI_SCORE_TAG = "AI 评分";
export const AI_SCORE_NOTE = "分数是模型和程序按规则打的，只能当参考。";
export const VERIFY_NOTE = "「已核实」只表示这句话出自原文（识别页是出自识别出的文字），不表示它一定支撑这条结论。";

/* 文献的编号（文件名去掉 .pdf 后开头的编号，如 W01）；没有编号的用文件名 */
export function shortName(name) { const k = docKey(name); const c = codeOf(k); return c && c !== k ? c : k; }
export function docLabel(name) { return "[" + esc(shortName(name)) + "] " + esc(docKey(name)); }

/* 一条证据：q 是 analysis-prompt.js 编号表里的一条（quote、page、docId、key），fileId 是原文栏要的 */
export function evidenceHtml(q, { fileId, act = "seeAnalysis", list = "", i = 0, ocrPages = [] } = {}) {
  if (!q) return "";
  const isOcr = q.verifyBy === "ocr" || (ocrPages || []).includes(q.page);
  return '<div class="it">' + docLabel(q.key) + '<span class="ex">' + esc(q.quote) + '</span><span class="meta">' + vf(true, isOcr) + " · 第 " + esc(q.page) + ' 页 · <button type="button" class="tiny" data-act="' + act + '" data-id="' + esc(fileId || q.docId) + '" data-page="' + esc(q.page) + '" data-quote="' + esc(q.quote) + '" data-list="' + esc(list) + '" data-i="' + i + '">查看原文</button></span></div>';
}

/* 研究思路提示的标识：「来自某篇文献的做法」（带出处）或「AI 的推测」（P22） */
export function ideaTag(from) {
  if (from === "doc") return '<span class="ai-tag src">' + esc(IDEA_FROM_DOC) + "</span>";
  if (from === "unverified") return '<span class="ai-tag">未核实</span>';
  return '<span class="ai-tag">' + esc(IDEA_AI) + "</span>";
}

export function scoringRuleHtml() {
  return '<details id="scoringRules"><summary>评分规则</summary><table><tbody>' + SCORING_RULE.map(r => "<tr><td><b>" + esc(r[0]) + "</b></td><td>" + esc(r[1]) + "</td></tr>").join("") + "</tbody></table></details>";
}

/* 「查看原文」统一走这里：已核实的跳页并标亮；未核实的只跳页并说明（reader 自己会写说明） */
export function openEvidence(ctx, q, fileId, nav = {}) {
  if (!q) return;
  ctx.reader.open({ fileId: fileId || q.docId, page: q.page || 1, quote: q.quote, verified: q.verified !== false, list: nav.list || "", index: Number.isInteger(nav.index) ? nav.index : null });
}
