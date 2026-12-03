/* 归类、找缺口、出选题的请求和解析（v0.4；04 的 4.10.3 至 4.10.5、TB112 至 TB114、TB204、TB205）。
   纯函数，不依赖模型和浏览器。
   四种请求（meta.phase）：group 归类；merge 主题太多时合并（P16）；gap 找缺口候选；topic 出候选选题。
   每种请求的 user 消息末尾都是「（JSON）：」加一段 JSON，模拟接口靠这个标记在请求里找输入。
   模型只能引用我们给它的编号：文献用文件名去掉 .pdf（编号），摘录用 Q1、Q2…（只有已核实的摘录才编号）。
   解析分两层：parseXxx 判格式和引用（不合格 → 调用方自动重新请求，P10）；filterXxx 是程序核对（支撑不够的不列出，不算不合格）。
   v0.2（2026-12-03）：合格候选按总分排序后最多保留 5 个。
   v0.3（2026-12-03）：研究思路保留非法 quoteId 供核对；resolveIdeas 去除无效出处并显式标未核实，不再冒充 AI 推测。 */

import { extractJson, looksLikeRefusal, isSimplifiedChinese, matchInputQuote } from "./card-parse.js";
import { GAP_TYPES, TOPIC_FIELDS, MAX_TOPIC_NAME, MAX_CONCLUSIONS, MIN_GAP_DOCS, MIN_TOPIC_QUOTES, MAX_TOPICS_PER_GAP, MAX_TOPICS, IDEA_PARTS, supportScore, totalScore, countSupport } from "./analysis-util.js";

/* 04 的 CARD_ITEMS 在 card-parse.js；这里转一手，免得 analysis-util 依赖 card-parse */
import { CARD_ITEMS as ITEMS } from "./card-parse.js";

export const ANALYSIS_INVALID = Object.freeze({
  FORMAT: "格式读不出来", MISSING: "缺了必填的项", REF: "引用了本次清单里没有的文献", QUOTE: "引用了不存在或未核实的摘录",
  LANGUAGE: "该用中文的地方不是简体中文", REFUSE: "模型拒答", EMPTY: "返回空的内容", TYPE: "缺口类型不在 6 种里", SCORE: "分数不是 1 至 5 的整数", ASSIGN: "有的文献没有归到任何主题",
});
const fail = (kind, detail) => ({ ok: false, kind, reason: ANALYSIS_INVALID[kind] + (detail ? "：" + detail : "") });
const MARK = "（JSON）：";

/* 文献的编号：文件名去掉 .pdf */
export const docKey = name => String(name || "").replace(/\.pdf$/i, "");
const CODE_RE = /^[A-Za-z]+\d+/;
export const codeOf = key => { const k = docKey(key); return (k.match(CODE_RE) || [k])[0]; };

/* ---------- 文献和摘录的输入 ---------- */
/* 文献输入：{ key, titleOnly, items: [{ item, text }] }（只给概括，不给摘录，省 token；题录文献只有名字） */
export function groupInputDoc(d) {
  const key = docKey(d.name);
  if (d.titleOnly) return { key, titleOnly: true };
  return { key, items: (d.card?.items || []).map((it, i) => ({ item: ITEMS[i] || it.item, text: it.notFound ? "文中未找到" : it.text })) };
}
/* 摘录编号表：给每条已核实的摘录一个编号 Qn。docs：[{ id, name, card }]（只传能当支撑的）。
   返回 [{ id: "Q1", docId, key, code, itemIndex, item, text, quote, page }] */
export function numberQuotes(docs) {
  const out = [];
  for (const d of docs || []) {
    (d.card?.items || []).forEach((it, i) => {
      if (it.notFound || !it.verified) return;
      const key = docKey(d.name);
      out.push({ id: "Q" + (out.length + 1), docId: d.id, key, code: codeOf(key), itemIndex: i, item: ITEMS[i] || it.item, text: it.text, quote: it.quote, page: it.page, verified: true, verifyBy: it.verifyBy || "text" });
    });
  }
  return out;
}

/* ---------- 1. 归类（group） ---------- */
export const GROUP_SYSTEM = [
  "下面是同一批文献的要点概括（JSON，每篇文献有编号 key）。请按研究内容把它们归成若干主题。",
  "规则：",
  "1. 目标 " + 5 + " 至 10 个主题；文献不足 6 篇时可以少于 5 个，不要硬拆。每篇文献只归入最贴近的 1 个主题，不能漏掉任何一篇。",
  "2. 主题名称用简体中文，不超过 " + MAX_TOPIC_NAME + " 个字，由你来起，不要用「主题一」这种没有内容的名字。",
  "3. 和这批文献的研究内容明显无关的文献，列在 irrelevant 里（没有就写空数组）。",
  "4. 每个主题写最多 " + MAX_CONCLUSIONS + " 条主要结论：每条是一句简体中文概括（text），并指明它对应哪篇文献（key）和这篇的第几项（item，1 至 5 的整数，按输入里 items 的顺序）。",
  "5. 只返回一个 JSON 对象，不要任何别的文字。格式：",
  '{"topics":[{"name":"主题名称","docs":["文献编号 key", …],"conclusions":[{"text":"一句概括","key":"文献编号 key","item":4}]}, …],"irrelevant":["文献编号 key", …]}',
].join("\n");

export function buildGroupRequest(docs) {
  const input = (docs || []).map(groupInputDoc);
  const user = "一共 " + input.length + " 篇文献。请归类。下面是各篇的要点（JSON）：" + JSON.stringify(input);
  return { messages: [{ role: "system", content: GROUP_SYSTEM }, { role: "user", content: user }], meta: { phase: "group", docId: "analysis", name: "", count: input.length } };
}

/* 解析归类。docs：[{ id, name, titleOnly, card }]。返回 { ok, result } 或 { ok: false, kind, reason }
   result = { topics: [{ id, name, docs: [docId], conclusions: [{ docId, text, itemIndex, quote, page }] }], irrelevant: [docId] } */
export function parseGroups(content, docs) {
  const s = String(content ?? "").trim();
  if (!s) return fail("EMPTY");
  if (looksLikeRefusal(s)) return fail("REFUSE");
  const obj = extractJson(s);
  if (!obj || !Array.isArray(obj.topics)) return fail("FORMAT", "没有 topics");
  const byKey = new Map((docs || []).map(d => [docKey(d.name), d]));
  const byId = Object.fromEntries((docs || []).map(d => [d.id, d]));
  const assigned = new Set();
  const topics = [];
  for (const t of obj.topics) {
    const name = typeof t?.name === "string" ? t.name.trim() : "";
    if (!name) return fail("MISSING", "有一个主题没有名称");
    if (!isSimplifiedChinese(name)) return fail("LANGUAGE", "主题名称「" + name.slice(0, 20) + "」");
    const ids = [];
    for (const k of Array.isArray(t.docs) ? t.docs : []) {
      const d = byKey.get(String(k).trim());
      if (!d) return fail("REF", String(k).slice(0, 40));
      if (assigned.has(d.id)) return fail("ASSIGN", docKey(d.name) + " 归到了两个主题");
      assigned.add(d.id);
      ids.push(d.id);
    }
    const conclusions = [];
    for (const c of Array.isArray(t.conclusions) ? t.conclusions : []) {
      const text = typeof c?.text === "string" ? c.text.trim() : "";
      const d = byKey.get(String(c?.key ?? "").trim());
      if (!text || !d) continue;                       /* 概括空着或指到清单外的，这一条不要，不算整次不合格 */
      const idx = Number(c.item);
      const itemIndex = Number.isInteger(idx) && idx >= 1 && idx <= ITEMS.length ? idx - 1 : -1;
      const it = itemIndex >= 0 ? d.card?.items?.[itemIndex] : null;
      if (!it || it.notFound || !it.verified) continue;  /* 对应的那一项不是已核实的摘录，这一条不要（P16：主要结论要带原文摘录） */
      conclusions.push({ docId: d.id, text, itemIndex, quote: it.quote, page: it.page, verifyBy: it.verifyBy || "text" });
    }
    topics.push({ id: "t" + (topics.length + 1), name: name.length > MAX_TOPIC_NAME ? name.slice(0, MAX_TOPIC_NAME) : name, docs: ids, conclusions: conclusions.slice(0, MAX_CONCLUSIONS) });
  }
  const irrelevant = [];
  for (const k of Array.isArray(obj.irrelevant) ? obj.irrelevant : []) {
    const d = byKey.get(String(k).trim());
    if (d && !irrelevant.includes(d.id)) irrelevant.push(d.id);
  }
  /* 漏掉的文献按不合格处理（P10：引用不全），让模型重来一次 */
  const missing = (docs || []).filter(d => !assigned.has(d.id));
  if (missing.length) return fail("ASSIGN", missing.map(d => docKey(d.name)).slice(0, 3).join("、") + (missing.length > 3 ? " 等" : ""));
  return { ok: true, result: { topics, irrelevant } };
}

/* ---------- 1b. 主题太多时合并（merge，P16） ---------- */
export const MERGE_SYSTEM = [
  "下面是一批文献主题（JSON）。主题太多了，或者有的主题只有 1 篇文献。请把篇数最少的主题并进最相近的主题。",
  "规则：只合并到已有的主题，不新起名字；每条合并写一句理由（简体中文）。只返回一个 JSON 对象，格式：",
  '{"merges":[{"from":"要并掉的主题 id","to":"并进哪个主题 id","reason":"一句理由"}, …]}',
].join("\n");
export function buildMergeRequest(topics) {
  const input = topics.map(t => ({ id: t.id, name: t.name, docs: t.docs.length }));
  return { messages: [{ role: "system", content: MERGE_SYSTEM }, { role: "user", content: "请合并。下面是主题（JSON）：" + JSON.stringify(input) }], meta: { phase: "merge", docId: "analysis", name: "", count: topics.length } };
}
/* 返回 { ok, merges: [{ from, to, reason }] }；from、to 必须是输入里的主题，to 不能也是被并掉的 */
export function parseMerges(content, topics) {
  const s = String(content ?? "").trim();
  if (!s) return fail("EMPTY");
  if (looksLikeRefusal(s)) return fail("REFUSE");
  const obj = extractJson(s);
  if (!obj || !Array.isArray(obj.merges)) return fail("FORMAT", "没有 merges");
  const ids = new Set((topics || []).map(t => t.id));
  const merges = [];
  for (const m of obj.merges) {
    const from = String(m?.from ?? "").trim(), to = String(m?.to ?? "").trim();
    if (!ids.has(from) || !ids.has(to) || from === to) return fail("REF", from + "→" + to);
    if (merges.some(x => x.from === from)) continue;
    merges.push({ from, to, reason: typeof m.reason === "string" ? m.reason.trim() : "" });
  }
  if (merges.some(m => merges.some(x => x.from === m.to))) return fail("REF", "并进了另一个也要并掉的主题");
  return { ok: true, merges };
}

/* ---------- 2. 找缺口候选（gap） ---------- */
export const GAP_SYSTEM = [
  "下面是按主题放在一起的文献要点摘录（JSON）。每个主题下是若干条编了号的摘录（id 是 Q1、Q2…），每条带文献编号、是哪一项、概括、原文和页码。",
  "请找出这批文献里的研究缺口候选。每条候选包含：一句话描述（text，简体中文）、归入 6 类中的哪一类（type，只能是这 6 个之一：" + GAP_TYPES.join("、") + "）、支撑它的摘录编号（quotes，数组，至少 2 条，而且必须来自不同的文献）。",
  "只能引用输入里已有的摘录编号，不能新写摘录。优先考虑：各篇的「主要结论」和「作者自己提到的不足与未来方向」里互相矛盾、都没研究到、或者作者自己指出要继续做的地方。",
  "每条候选写明它属于哪个主题（topic，主题 id）。目标找 5 至 15 条；确实没有就返回空数组，不要凑数。",
  "只返回一个 JSON 对象，格式：{\"gaps\":[{\"topic\":\"主题 id\",\"text\":\"一句话描述\",\"type\":\"6 类之一\",\"quotes\":[\"Q3\",\"Q7\"]}, …]}",
].join("\n");
export function buildGapRequest({ topics, quotes, direction = "", N }) {
  const input = topics.map(t => ({ id: t.id, name: t.name, quotes: quotes.filter(q => t.docs.includes(q.docId)).map(q => ({ id: q.id, doc: q.key, item: q.item, text: q.text, quote: q.quote, page: q.page })) })).filter(t => t.quotes.length);
  const user = "一共 " + N + " 篇文献纳入分析，已核实的摘录 " + quotes.length + " 条。" + (direction ? "使用者的研究方向（优先考虑）：" + direction + "。" : "") + "下面是按主题放在一起的摘录（JSON）：" + JSON.stringify(input);
  return { messages: [{ role: "system", content: GAP_SYSTEM }, { role: "user", content: user }], meta: { phase: "gap", docId: "analysis", name: "", count: N, quotes: quotes.length } };
}
/* 解析缺口候选。返回 { ok, gaps: [{ topicId, text, type, quoteIds }] }；引用了不存在的编号、类型不对、不是中文 → 不合格 */
export function parseGaps(content, { topics, quotes }) {
  const s = String(content ?? "").trim();
  if (!s) return fail("EMPTY");
  if (looksLikeRefusal(s)) return fail("REFUSE");
  const obj = extractJson(s);
  if (!obj || !Array.isArray(obj.gaps)) return fail("FORMAT", "没有 gaps");
  const qids = new Set((quotes || []).map(q => q.id));
  const tids = new Set((topics || []).map(t => t.id));
  const gaps = [];
  for (const g of obj.gaps) {
    const text = typeof g?.text === "string" ? g.text.trim() : "";
    if (!text) return fail("MISSING", "有一条缺口没有描述");
    if (!isSimplifiedChinese(text)) return fail("LANGUAGE", text.slice(0, 20));
    if (!GAP_TYPES.includes(g?.type)) return fail("TYPE", String(g?.type).slice(0, 20));
    const qs = Array.from(new Set((Array.isArray(g?.quotes) ? g.quotes : []).map(String)));
    if (!qs.length) return fail("MISSING", "有一条缺口没有支撑摘录");
    const bad = qs.find(q => !qids.has(q));
    if (bad) return fail("QUOTE", bad);
    const topicId = tids.has(g.topic) ? g.topic : (topics || [])[0]?.id;
    gaps.push({ topicId, text, type: g.type, quoteIds: qs });
  }
  return { ok: true, gaps };
}
/* 程序核对（4.10.4 第 3、4 步）：支撑文献只算已核实摘录所在的篇、至少 2 篇（疑似同一版本只算 1 篇，P12）；按支撑篇数从多到少、同按主题先后排；写明 N */
export function filterGaps(gaps, { quotes, topics, pairs, N }) {
  const byId = Object.fromEntries((quotes || []).map(q => [q.id, q]));
  const order = Object.fromEntries((topics || []).map((t, i) => [t.id, i]));
  const out = [];
  for (const g of gaps || []) {
    const qs = (g.quoteIds || []).map(id => byId[id]).filter(Boolean);
    const docs = Array.from(new Set(qs.map(q => q.docId)));
    const sup = countSupport(docs, pairs);
    if (sup.count < MIN_GAP_DOCS) continue;
    out.push({ id: "g" + (out.length + 1), topicId: g.topicId, text: g.text, type: g.type, quotes: qs, docs, supportCount: sup.count, dupGroups: sup.groups.filter(x => x.length > 1), N });
  }
  out.sort((a, b) => b.supportCount - a.supportCount || (order[a.topicId] ?? 0) - (order[b.topicId] ?? 0));
  return out.map((g, i) => ({ ...g, id: "g" + (i + 1) }));
}

/* ---------- 3. 候选选题（topic） ---------- */
export const TOPIC_SYSTEM = [
  "下面是研究缺口清单和每条缺口的支撑摘录（JSON，摘录有编号 Q1、Q2…）。请以它们为依据，生成 " + 3 + " 至 " + 5 + " 个候选选题。",
  "规则：",
  "1. 每个选题对应 1 条缺口（gap，缺口 id）；一条缺口最多出 " + MAX_TOPICS_PER_GAP + " 个选题。",
  "2. 每个选题 " + TOPIC_FIELDS.length + " 项都要写，不能有空项，都用简体中文：题目 title、要回答的研究问题 question、新意在哪里 noveltyText、价值在哪里 valueText、难点与风险 risks。",
  "3. 支撑文献及原文摘录（quotes）：至少 " + MIN_TOPIC_QUOTES + " 条，只能引用输入里已有的摘录编号。",
  "4. 打分：有新意 novelty、有价值 value 各 1 至 5 的整数，并各写一句理由（noveltyReason、valueReason）。有新意：5 分是这批文献里没见到相近的研究，1 分是和已有研究基本重复；有价值：5 分是研究问题、用处、难点应对都说得清，1 分是用处说不清。",
  "5. 研究思路提示 ideas：正好 3 条，依次是「" + IDEA_PARTS.join("」「") + "」。每条写 text；如果是照某篇文献的做法，quote 填那条摘录的编号（必须已核实），否则 quote 填 null（算 AI 的推测）。",
  "6. 每个选题写一句排序理由 rankReason。",
  "7. 只返回一个 JSON 对象，格式：{\"topics\":[{\"gap\":\"缺口 id\",\"title\":\"…\",\"question\":\"…\",\"noveltyText\":\"…\",\"valueText\":\"…\",\"risks\":\"…\",\"quotes\":[\"Q3\",\"Q7\",\"Q9\"],\"novelty\":4,\"noveltyReason\":\"…\",\"value\":3,\"valueReason\":\"…\",\"ideas\":[{\"text\":\"…\",\"quote\":\"Q3\"},{\"text\":\"…\",\"quote\":null},{\"text\":\"…\",\"quote\":null}],\"rankReason\":\"…\"}, …]}",
].join("\n");
export function buildTopicRequest({ gaps, quotes, direction = "", N }) {
  const input = gaps.map(g => ({ id: g.id, topic: g.topicId, text: g.text, type: g.type, support: g.supportCount, quotes: g.quotes.map(q => ({ id: q.id, doc: q.key, item: q.item, text: q.text, quote: q.quote, page: q.page })) }));
  const user = "一共 " + N + " 篇文献纳入分析。" + (direction ? "使用者的研究方向（优先考虑）：" + direction + "。" : "") + "下面是缺口清单和支撑摘录（JSON）：" + JSON.stringify(input);
  return { messages: [{ role: "system", content: TOPIC_SYSTEM }, { role: "user", content: user }], meta: { phase: "topic", docId: "analysis", name: "", count: N, gaps: gaps.length } };
}
const score = v => (Number.isInteger(v) && v >= 1 && v <= 5 ? v : null);
/* 解析候选选题：格式、7 项没有空项、分数 1 至 5、摘录编号存在、缺口存在。返回 { ok, topics }（还没算分、没核对下限） */
export function parseTopics(content, { gaps, quotes }) {
  const s = String(content ?? "").trim();
  if (!s) return fail("EMPTY");
  if (looksLikeRefusal(s)) return fail("REFUSE");
  const obj = extractJson(s);
  if (!obj || !Array.isArray(obj.topics)) return fail("FORMAT", "没有 topics");
  const qids = new Set((quotes || []).map(q => q.id));
  const gids = new Set((gaps || []).map(g => g.id));
  const out = [];
  for (const t of obj.topics) {
    const str = k => (typeof t?.[k] === "string" ? t[k].trim() : "");
    const fields = { title: str("title"), question: str("question"), noveltyText: str("noveltyText"), valueText: str("valueText"), risks: str("risks"), noveltyReason: str("noveltyReason"), valueReason: str("valueReason"), rankReason: str("rankReason") };
    const empty = Object.entries(fields).filter(([, v]) => !v).map(([k]) => k);
    if (empty.length) return fail("MISSING", empty.join("、"));
    const notZh = Object.entries(fields).filter(([, v]) => !isSimplifiedChinese(v)).map(([k]) => k);
    if (notZh.length) return fail("LANGUAGE", notZh.join("、"));
    const novelty = score(t?.novelty), value = score(t?.value);
    if (novelty == null || value == null) return fail("SCORE", "有新意 " + t?.novelty + "，有价值 " + t?.value);
    const qs = Array.from(new Set((Array.isArray(t?.quotes) ? t.quotes : []).map(String)));
    const bad = qs.find(q => !qids.has(q));
    if (bad) return fail("QUOTE", bad);
    if (!gids.has(t?.gap)) return fail("REF", "缺口 " + t?.gap);
    if (!Array.isArray(t?.ideas) || t.ideas.length !== IDEA_PARTS.length) return fail("MISSING", "研究思路提示应为 " + IDEA_PARTS.length + " 条");
    const ideas = IDEA_PARTS.map((name, i) => {
      const it = t.ideas[i] || {};
      const q = it.quote == null ? null : String(it.quote);
      return { name, text: typeof it.text === "string" ? it.text.trim() : "", quoteId: q || null };
    });
    if (ideas.some(x => !x.text)) return fail("MISSING", "研究思路提示有空项");
    out.push({ gapId: t.gap, ...fields, novelty, value, quoteIds: qs, ideas });
  }
  return { ok: true, topics: out };
}
/* 程序核对（4.10.5 第 4 步、P17、P18）：支撑至少 2 篇文献、至少 3 条已核实摘录（疑似同一版本只算 1 篇）；一条缺口最多 2 个；
   「文献支撑」由程序算；总分、排序 */
export function filterTopics(topics, { quotes, gaps, pairs }) {
  const byId = Object.fromEntries((quotes || []).map(q => [q.id, q]));
  const gapById = Object.fromEntries((gaps || []).map(g => [g.id, g]));
  const perGap = {};
  const out = [];
  for (const t of topics || []) {
    const qs = (t.quoteIds || []).map(id => byId[id]).filter(Boolean);
    const docs = Array.from(new Set(qs.map(q => q.docId)));
    const sup = countSupport(docs, pairs);
    const support = supportScore(sup.count, qs.length);
    if (support === 0 || qs.length < MIN_TOPIC_QUOTES) continue;
    if ((perGap[t.gapId] || 0) >= MAX_TOPICS_PER_GAP) continue;
    perGap[t.gapId] = (perGap[t.gapId] || 0) + 1;
    out.push({ ...t, id: "c" + (out.length + 1), quotes: qs, docs, supportCount: sup.count, dupGroups: sup.groups.filter(x => x.length > 1), support, total: totalScore(t.novelty, t.value, support) });
  }
  out.sort((a, b) => b.total - a.total || String(a.title).localeCompare(String(b.title), "zh-Hans-CN"));
  return out.slice(0, MAX_TOPICS).map((t, i) => ({ ...t, rank: i + 1, id: "c" + (i + 1), gap: gapById[t.gapId] || null }));
}
/* 研究思路提示的出处：quoteId 对应一条已核实的摘录才是「来自某篇文献的做法」；没填编号的才是「AI 的推测」。
   填了但不存在或已经未核实的，去掉出处并保留「未核实」状态，不能伪装成 AI 推测（P22、AC64）。 */
export function resolveIdeas(topic, quotes) {
  const byId = Object.fromEntries((quotes || []).map(q => [q.id, q]));
  return (topic?.ideas || []).map(idea => {
    const requested = !!idea.quoteId;
    const q = requested ? byId[idea.quoteId] : null;
    if (q && q.verified !== false) return { name: idea.name, text: idea.text, from: "doc", quote: q, unverified: false };
    if (requested) return { name: idea.name, text: idea.text, from: "unverified", quote: null, unverified: true, status: "未核实" };
    return { name: idea.name, text: idea.text, from: "ai", quote: null, unverified: false };
  });
}

export { ITEMS as CARD_ITEMS };
