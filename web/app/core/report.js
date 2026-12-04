/* 从当前分析状态生成唯一的报告数据，再渲染为安全 Markdown / 预览块。v0.3（TB303、TB304、TB406）。 */

import { escapeHtml as esc } from "./util.js";
import { codeOf, docKey, resolveIdeas } from "./analysis-prompt.js";
import { CARD_ITEMS, NOT_FOUND } from "./card-parse.js";
import { DRAFT_AI_NOTE, DRAFT_SCHOOL_NOTE } from "./draft.js";

const text = v => String(v ?? "");
const quoteStatus = q => q?.verified === false ? "未核实" : q?.verifyBy === "ocr" ? "已核实（识别文字）" : "已核实";
const byCode = (a, b) => codeOf(a.name).localeCompare(codeOf(b.name), "zh-Hans-CN", { numeric: true });

export function buildReportData({ a, files, now = new Date(), draft = null }) {
  const included = a.includedDocs().filter(d => d.card && !d.titleOnly).sort(byCode);
  const themes = a.effectiveTopics().map(t => {
    const docs = t.docs.filter(id => a.isIncluded(id) && !a.doc(id)?.titleOnly);
    const rows = docs.map(id => {
      const d = a.doc(id), items = d?.card?.items || [];
      return [docKey(d.name), ...[0, 1, 2, 3].map(i => {
        const it = items[i];
        if (!it || it.notFound || it.quote === NOT_FOUND) return NOT_FOUND;
        return text(it.text) + "（第 " + it.page + " 页；" + quoteStatus(it) + "）";
      })];
    });
    return { id: t.id, name: t.name, count: docs.length, reps: t.reps.filter(r => docs.includes(r.id)).slice(0, 3).map(r => r.name), conclusions: t.conclusions.filter(c => docs.includes(c.docId)).slice(0, 3), rows };
  }).filter(t => t.count);
  const topics = a.state().topics || [];
  const ideas = topics.map(t => ({ topicId: t.id, title: t.title, items: resolveIdeas(t, a.state().quotes || []) }));
  const evidence = new Map();
  const add = q => {
    if (!q || !q.quote) return;
    const d = a.doc(q.docId);
    const item = d?.card?.items?.find(it => it.quote === q.quote && it.page === q.page) || d?.card?.items?.find(it => it.quote === q.quote);
    const key = (q.id || "E") + "\n" + q.docId + "\n" + q.page + "\n" + q.quote;
    if (evidence.has(key)) return;
    evidence.set(key, { id: q.id || "E" + (evidence.size + 1), file: d?.name || q.key || q.docId, page: q.page, quote: q.quote, translation: item?.translationAI ? item.translation : "", status: quoteStatus(q) });
  };
  for (const g of a.state().gaps || []) for (const q of g.quotes || []) add(q);
  for (const t of topics) for (const q of t.quotes || []) add(q);
  for (const group of ideas) for (const idea of group.items) if (idea.quote) add(idea.quote);
  for (const section of draft?.sections || []) for (const p of section.paragraphs || []) for (const sentence of p.sentences || []) if (sentence.citation) {
    const c = sentence.citation, d = a.doc(c.docId);
    add({ id: c.quote, docId: c.docId, key: d?.name || c.doc, page: c.page, quote: c.text, verified: true, verifyBy: "text" });
  }
  return {
    generatedAt: now.toISOString(), N: a.state().N || included.length, themes, gaps: a.state().gaps || [], topics, ideas,
    files: (files || []).map(f => ({ id: f.id, name: f.name, status: f.status, pageCount: f.pageCount, included: !!a.isIncluded(f.id), hasCard: !!a.doc(f.id)?.card })),
    evidence: [...evidence.values()], draft,
  };
}

function evidenceFor(data, q) {
  const hit = data.evidence.find(e => e.quote === q.quote && e.page === q.page);
  return hit ? hit.id : (q.id || "");
}

function draftBodyBlocks(draft) {
  const out = [];
  for (const section of draft?.sections || []) {
    out.push({ type: "h2", text: section.name });
    for (const p of section.paragraphs || []) out.push({ type: "p", text: p.sentences.map(s => s.text + (s.citation ? " [" + s.citation.quote + "] [" + s.citation.doc + "]" : "【未核实】")).join(" ") });
  }
  return out;
}

export function draftOnlyBlocks(draft) {
  return [
    { type: "title", text: "开题初稿" },
    { type: "p", text: "含 AI 生成内容" },
    { type: "p", text: DRAFT_AI_NOTE + "；" + DRAFT_SCHOOL_NOTE },
    ...draftBodyBlocks(draft),
  ];
}

export function reportBlocks(data) {
  const b = [
    { type: "title", text: "AI 研究缺口挖掘助手：文献分析报告" },
    { type: "p", text: "含 AI 生成内容" },
    { type: "p", text: "生成时间：" + data.generatedAt + "；本次纳入 " + data.N + " 篇有要点卡片的文献。" },
    { type: "h1", text: "一、主题概览" },
  ];
  for (const t of data.themes) {
    b.push({ type: "h2", text: t.name + "（" + t.count + " 篇）" });
    b.push({ type: "p", text: "代表文献：" + (t.reps.map(n => codeOf(n)).join("、") || "无") });
    for (const c of t.conclusions) b.push({ type: "p", text: c.text + " [" + codeOf(aName(data, c.docId)) + "] 第 " + c.page + " 页：" + c.quote + "（" + quoteStatus(c) + "）" });
    b.push({ type: "table", rows: [["文献", ...CARD_ITEMS.slice(0, 4)], ...t.rows] });
  }
  b.push({ type: "h1", text: "二、研究缺口清单" });
  if (!data.gaps.length) b.push({ type: "p", text: "这次没有合格的研究缺口。" });
  data.gaps.forEach((g, i) => {
    b.push({ type: "h2", text: "缺口 " + (i + 1) + "：" + g.text });
    b.push({ type: "p", text: "类型：" + g.type + "；支撑文献 " + g.supportCount + " 篇；基于本次 " + g.N + " 篇文献。" });
    for (const q of g.quotes) b.push({ type: "p", text: "[" + evidenceFor(data, q) + "] [" + codeOf(q.key) + "] 第 " + q.page + " 页：" + q.quote + "（" + quoteStatus(q) + "）" });
  });
  b.push({ type: "h1", text: "三、候选选题" });
  b.push({ type: "table", rows: [["排序", "候选选题", "有新意", "有价值", "文献支撑", "总分", "排序理由"], ...data.topics.map(t => [t.rank, t.title, t.novelty, t.value, t.support, t.total, t.rankReason])] });
  data.topics.forEach(t => {
    b.push({ type: "h2", text: "候选 " + t.rank + "：" + t.title });
    b.push({ type: "p", text: "要回答的研究问题：" + t.question });
    b.push({ type: "p", text: "对应的缺口：" + (t.gap?.text || "") });
    b.push({ type: "p", text: "新意在哪里：" + t.noveltyText + "（" + t.novelty + " 分：" + t.noveltyReason + "）" });
    b.push({ type: "p", text: "价值在哪里：" + t.valueText + "（" + t.value + " 分：" + t.valueReason + "）" });
    b.push({ type: "p", text: "支撑文献及原文摘录：" });
    for (const q of t.quotes) b.push({ type: "p", text: "[" + evidenceFor(data, q) + "] [" + codeOf(q.key) + "] 第 " + q.page + " 页：" + q.quote + "（" + quoteStatus(q) + "）" });
    b.push({ type: "p", text: "难点与风险：" + t.risks });
  });
  b.push({ type: "h1", text: "四、研究思路提示" });
  for (const group of data.ideas) {
    b.push({ type: "h2", text: group.title });
    for (const idea of group.items) {
      const source = idea.from === "doc" && idea.quote ? "来自某篇文献的做法：[" + idea.quote.id + "] [" + codeOf(idea.quote.key) + "] 第 " + idea.quote.page + " 页" : idea.from === "unverified" ? "未核实（没有找到对应的已核实摘录）" : "AI 的推测";
      b.push({ type: "p", text: idea.name + "：" + idea.text + "（" + source + "）" });
    }
  }
  b.push({ type: "h1", text: "五、文献清单" });
  b.push({ type: "table", rows: [["文件名", "读取状态", "页数", "是否纳入分析"], ...data.files.map(f => [f.name, f.status, f.pageCount, f.included ? "纳入" : "未纳入"])] });
  b.push({ type: "h1", text: "六、证据表" });
  b.push({ type: "table", rows: [["编号", "文件名", "页码", "摘录原文", "英文翻译（AI 翻译）", "核实状态"], ...data.evidence.map(e => [e.id, e.file, e.page, e.quote, e.translation, e.status])] });
  if (data.draft) b.push({ type: "h1", text: "七、开题初稿" }, { type: "p", text: DRAFT_AI_NOTE + "；" + DRAFT_SCHOOL_NOTE }, ...draftBodyBlocks(data.draft));
  return b;
}
function aName(data, id) { return data.files.find(f => f.id === id)?.name || id; }

export function markdownText(value) {
  return text(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\\/g, "\\\\").replace(/([`*_\[\]|])/g, "\\$1").replace(/\r?\n/g, " ");
}
export function blocksToMarkdown(blocks) {
  const out = [];
  for (const b of blocks || []) {
    if (b.type === "table") {
      const rows = b.rows || [];
      if (!rows.length) continue;
      out.push(rows.map((r, i) => "| " + r.map(v => markdownText(v)).join(" | ") + " |" + (i === 0 ? "\n| " + rows[0].map(() => "---").join(" | ") + " |" : "")).join("\n"));
    } else {
      const prefix = b.type === "title" ? "# " : b.type === "h1" ? "## " : b.type === "h2" ? "### " : "";
      out.push(prefix + markdownText(b.text));
    }
  }
  return out.join("\n\n") + "\n";
}

export function blocksToHtml(blocks) {
  return (blocks || []).map(b => {
    if (b.type === "table") return '<table><tbody>' + b.rows.map((r, i) => "<tr>" + r.map(c => (i === 0 ? "<th>" : "<td>") + esc(c) + (i === 0 ? "</th>" : "</td>")).join("") + "</tr>").join("") + "</tbody></table>";
    const tag = b.type === "title" ? "h2" : b.type === "h1" ? "h3" : b.type === "h2" ? "h4" : "p";
    return "<" + tag + ">" + esc(b.text) + "</" + tag + ">";
  }).join("");
}
