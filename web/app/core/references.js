/* 参考文献题录请求、解析与 GB/T 7714—2015 排版。v0.1（TB305、P23）。 */

import { extractJson, looksLikeRefusal } from "./card-parse.js";
import { codeOf, docKey } from "./analysis-prompt.js";
import { blocksToMarkdown } from "./report.js";

export const REFERENCE_TYPES = Object.freeze({ journal: "J", "working-paper": "R", conference: "C", book: "M", other: "Z" });
const clean = v => String(v ?? "").trim();
const sortItems = items => [...(items || [])].sort((a, b) => codeOf(a.key || a.name).localeCompare(codeOf(b.key || b.name), "zh-Hans-CN", { numeric: true }));

export function buildReferenceRequest(docs) {
  const input = sortItems(docs).map(d => ({ key: docKey(d.name), name: d.name, firstPage: clean(d.firstPage) }));
  return {
    messages: [
      { role: "system", content: "你是文献题录整理器。从每篇 PDF 的第一页文字读出题名、作者、年份、来源（期刊、会议或机构）和文献类型。读不到的字段留空，不要猜测。只返回 JSON：{\"references\":[{\"key\":\"输入文献编号\",\"title\":\"\",\"authors\":\"\",\"year\":\"\",\"source\":\"\",\"type\":\"journal|working-paper|conference|book|other\"}]}。每篇输入文献恰好一条。" },
      { role: "user", content: "请逐篇读取第一页。输入（JSON）：" + JSON.stringify(input) },
    ],
    meta: { phase: "references", docId: "references", name: "references", count: input.length },
    thinking: false,
    json: true,
  };
}

export function parseReferences(content, docs) {
  const s = String(content ?? "").trim();
  if (!s) return { ok: false, reason: "返回空的内容" };
  if (looksLikeRefusal(s)) return { ok: false, reason: "模型拒答" };
  const obj = extractJson(s);
  if (!obj || !Array.isArray(obj.references)) return { ok: false, reason: "格式读不出来：没有 references" };
  const expected = sortItems(docs).map(d => docKey(d.name));
  const byKey = new Map();
  for (const r of obj.references) {
    const key = clean(r?.key);
    if (!expected.includes(key) || byKey.has(key)) return { ok: false, reason: "引用了清单外或重复的文献：" + key };
    byKey.set(key, { id: docs.find(d => docKey(d.name) === key)?.id, key, title: clean(r.title), authors: clean(r.authors), year: clean(r.year), source: clean(r.source), type: REFERENCE_TYPES[r.type] ? r.type : "other", simulated: !!r.simulated });
  }
  const missing = expected.filter(k => !byKey.has(k));
  if (missing.length) return { ok: false, reason: "缺了文献的题录：" + missing.join("、") };
  return { ok: true, items: expected.map(k => byKey.get(k)) };
}

export function formatReference(item, index) {
  const type = REFERENCE_TYPES[item?.type] || "Z";
  let out = "[" + (index + 1) + "] ";
  if (clean(item?.authors)) out += clean(item.authors) + ". ";
  if (clean(item?.title)) out += clean(item.title);
  out += "[" + type + "]";
  if (clean(item?.source)) out += ". " + clean(item.source);
  if (clean(item?.year)) out += ", " + clean(item.year) + ".";
  else if (clean(item?.source) || clean(item?.title)) out += ".";
  return out;
}
export function referencesText(items) {
  return sortItems(items).map(formatReference).join("\n");
}
export function referenceBlocks(items) {
  return [{ type: "title", text: "参考文献表（GB/T 7714—2015）" }, { type: "p", text: "含 AI 读取的题录；导出前已由使用者预览和核对。" }, ...sortItems(items).map((item, i) => ({ type: "p", text: formatReference(item, i) }))];
}
export function referencesMarkdown(items) { return blocksToMarkdown(referenceBlocks(items)); }
