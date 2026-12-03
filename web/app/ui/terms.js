/* P26 的八个首次解释。v0.1（TB309）。 */

import { escapeHtml as esc } from "../core/util.js";

export const TERM_TEXTS = Object.freeze({
  "研究缺口": "这批文献还没有回答、但值得继续研究的问题。",
  "证据": "支撑一条缺口或选题的原文摘录，带文献编号和页码。",
  "候选选题": "根据这批文献和缺口提出、还需要你判断和选择的题目。",
  "API Key": "调用大模型时要填的凭证，花的是谁的额度就用谁的。",
  "扫描版 PDF": "内容主要是页面图片，不能像普通文字 PDF 那样直接选出文字的 PDF。",
  "需识别": "这篇文献读不出文字（每一页是图片，或者读出来是乱码），要先识别成文字才能分析",
  "已核实与未核实": "已核实：这句摘录是程序在原文里逐字找到的。未核实：没找到，不计入支撑文献",
  "主题": "工具按研究内容给这批文献分的类，一篇文献只属于一个主题",
});
export function term(name) {
  const text = TERM_TEXTS[name] || "";
  return '<span class="term" data-term="' + esc(name) + '" title="' + esc(text) + '">' + esc(name) + '<sup>ⓘ</sup></span><span class="texp">（' + esc(text) + "）</span>";
}
