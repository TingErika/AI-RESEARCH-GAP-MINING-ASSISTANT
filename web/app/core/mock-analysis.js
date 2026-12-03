/* 归类、缺口、选题这几类请求的模拟接口（v0.3；04 的 P46、TB120、TB204）。被 mock-cards.js 调用，自己不发请求。
   v0.2（2026-12-03）：主题有三篇以上时缺口也引用每篇的摘录，能模拟同一版本加其它文献的支撑。
   正常情况下返回的内容从请求里的输入来：主题按输入的文献分，缺口和选题引用的摘录编号都是输入里真有的（这样程序的核对才过得去）。
   按场景返回不合格的内容：invalid-missing 少一项、invalid-fabricated 引用不存在的摘录编号、invalid-ref 引用不存在的缺口、invalid-language 主题名是繁体。
   专用的场景：gaps-empty 一条缺口也不返回（P15 ④）；topics-few 只返回 1 个候选选题（P18）；irrelevant 归类时把最后一篇标成不相关（P25）。 */

import { GAP_TYPES } from "./analysis-util.js";

const MARK = "（JSON）：";
const NUM = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
export const ANALYSIS_PHASES = new Set(["group", "merge", "gap", "topic"]);
export const EXTRA_SCENARIOS = Object.freeze({ GAPS_EMPTY: "gaps-empty", TOPICS_FEW: "topics-few", IRRELEVANT: "irrelevant" });

function inputOf(userContent) {
  const s = String(userContent || "");
  const i = s.lastIndexOf(MARK);
  if (i < 0) return null;
  try { return JSON.parse(s.slice(i + MARK.length)); } catch { return null; }
}
const zh = s => String(s || "").replace(/[“”]/g, "");

export function mockAnalysis(phase, request, scenario) {
  const input = inputOf(request.messages?.[1]?.content);
  if (phase === "group") return group(input, scenario);
  if (phase === "merge") return merge(input);
  if (phase === "gap") return gap(input, scenario);
  if (phase === "topic") return topic(input, scenario);
  return "{}";
}

/* 归类：按输入顺序切成若干组（3 篇一组，最多 8 组），主题名「模拟主题一」；每组的文献里前 3 篇各给一条主要结论（指到第 4 项「主要结论」） */
function group(input, scenario) {
  const docs = Array.isArray(input) ? input : [];
  const n = docs.length;
  const k = n <= 3 ? Math.max(1, n) : Math.min(8, Math.ceil(n / 3));
  const topics = [];
  for (let g = 0; g < k; g++) topics.push({ name: "模拟主题" + NUM[g], docs: [], conclusions: [] });
  docs.forEach((d, i) => {
    const t = topics[Math.min(k - 1, Math.floor(i * k / Math.max(1, n)))];
    t.docs.push(d.key);
    if (!d.titleOnly && t.conclusions.length < 3) {
      const it = (d.items || [])[3] || (d.items || [])[0];
      if (it && it.text && it.text !== "文中未找到") t.conclusions.push({ text: "（模拟概括）" + String(it.text).slice(0, 30), key: d.key, item: (d.items || [])[3] ? 4 : 1 });
    }
  });
  const nonEmpty = topics.filter(t => t.docs.length);
  /* 标成不相关的仍在主题里（每篇都要归到一个主题），只是列进 irrelevant */
  const irrelevant = scenario === EXTRA_SCENARIOS.IRRELEVANT && n >= 3 ? [docs[n - 1].key] : [];
  if (scenario === "invalid-language" && nonEmpty.length) nonEmpty[0].name = "模擬主題一";
  return JSON.stringify({ topics: nonEmpty, irrelevant });
}
/* 合并：单篇主题全部并进大主题；仍超过 10 个时，每轮再并掉一个篇数最少的 */
function merge(input) {
  const ts = Array.isArray(input) ? input : [];
  if (ts.length < 2) return JSON.stringify({ merges: [] });
  const big = [...ts].sort((a, b) => b.docs - a.docs || String(a.id).localeCompare(String(b.id)))[0];
  let merges = ts.filter(t => t.id !== big.id && t.docs <= 1).map(t => ({ from: t.id, to: big.id, reason: "（模拟）篇数最少，并进篇数最多的主题" }));
  if (!merges.length && ts.length > 10) {
    const small = [...ts].sort((a, b) => a.docs - b.docs || String(a.id).localeCompare(String(b.id)))[0];
    if (small.id !== big.id) merges = [{ from: small.id, to: big.id, reason: "（模拟）主题超过 10 个，合并篇数最少的主题" }];
  }
  return JSON.stringify({ merges });
}
/* 缺口：每个主题里文献最多的两篇各出一条摘录，组成 1 条缺口；再加一条只有 1 篇支撑的（程序要滤掉）。故意倒着给，看程序排不排序 */
function gap(input, scenario) {
  const topics = Array.isArray(input) ? input : [];
  if (scenario === EXTRA_SCENARIOS.GAPS_EMPTY) return JSON.stringify({ gaps: [] });
  const gaps = [];
  topics.forEach((t, ti) => {
    /* 每篇都取一条，再从第二篇里多取一条：两篇时有 3 条，三篇以上也不会漏掉后面的文献 */
    const byDoc = new Map();
    const second = new Map();
    for (const q of t.quotes || []) { if (!byDoc.has(q.doc)) byDoc.set(q.doc, q); else if (!second.has(q.doc)) second.set(q.doc, q); }
    const qs = [...byDoc.values()];
    const extra = second.get(qs[1] ? qs[1].doc : "") || second.get(qs[0] ? qs[0].doc : "");
    if (qs.length >= 2) gaps.push({ topic: t.id, text: "（模拟缺口）" + zh(t.name) + "：各篇的结论和不足放在一起看，还有没人回答的问题。", type: GAP_TYPES[ti % GAP_TYPES.length], quotes: scenario === "invalid-fabricated" ? ["Q999"] : [...qs.map(q => q.id), ...(extra ? [extra.id] : [])] });
    if (qs.length >= 1 && ti === 0) gaps.push({ topic: t.id, text: "（模拟缺口）只有一篇文献提到，不该列出来。", type: GAP_TYPES[0], quotes: [qs[0].id, qs[0].id] });
  });
  return JSON.stringify({ gaps: gaps.reverse() });
}
/* 选题：每条缺口出 1 个（最多 3 个），引用这条缺口的前 3 条摘录；研究思路第 1 条来自文献、第 2 条 AI 的推测、第 3 条来自文献 */
function topic(input, scenario) {
  const gaps = Array.isArray(input) ? input : [];
  if (scenario === EXTRA_SCENARIOS.GAPS_EMPTY || !gaps.length) return JSON.stringify({ topics: [] });
  const use = gaps.filter(g => (g.quotes || []).length >= 3).slice(0, scenario === EXTRA_SCENARIOS.TOPICS_FEW ? 1 : 3);
  const topics = use.map((g, i) => {
    const q = g.quotes.map(x => x.id);
    const t = {
      gap: scenario === "invalid-ref" ? "g999" : g.id,
      title: "（模拟选题）" + zh(g.text).replace("（模拟缺口）", "").slice(0, 18) + "的研究",
      question: "（模拟）" + zh(g.text).slice(0, 30) + "，在国内情境下是否成立？",
      noveltyText: "（模拟）这批文献里没有直接回答这个问题的研究。",
      valueText: "（模拟）回答了这个问题，能说明" + zh(g.type) + "对政策的意义。",
      risks: "（模拟）数据不好找，样本期短。",
      quotes: scenario === "invalid-fabricated" ? ["Q999"] : [q[0], q[1], q[2]],
      novelty: [4, 3, 5][i % 3], noveltyReason: "（模拟）相近的研究只有一篇。", value: [3, 4, 5][i % 3], valueReason: "（模拟）用处说得清，难点有一条办法不确定。",
      ideas: [{ text: "（模拟）可以沿用某篇文献的数据来源。", quote: q[0] }, { text: "（模拟）也可以用问卷补充。", quote: null }, { text: "（模拟）主要难点是样本的代表性。", quote: q[1] }],
      rankReason: "（模拟）总分排在第 " + (i + 1) + "。",
    };
    if (scenario === "invalid-missing") delete t.risks;
    return t;
  });
  return JSON.stringify({ topics });
}
