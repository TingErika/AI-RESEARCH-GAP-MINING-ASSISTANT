/* 提纲与初稿流程、核对、估算和恢复。v0.6（TB405、TB406、ER42；逐段生成与内容校验原因反馈重试；P20、P22、P38、P42、P45、P48）。 */

import { extractJson, looksLikeRefusal, isSimplifiedChinese } from "./card-parse.js";
import { codeOf } from "./analysis-prompt.js";
import { createRunner, createRealClock } from "./runner.js";
import { emptyUsage, addUsage, usageWithCost, costOf, isPriceTable } from "./pricing.js";
import { failureFromError } from "./failures.js";

export const DRAFT_SECTIONS = Object.freeze(["研究背景与意义", "国内外研究现状", "研究缺口与选题依据"]);
export const DRAFT_AI_NOTE = "AI 生成草稿，仅供参考，须经作者核实与改写";
export const DRAFT_SCHOOL_NOTE = "初稿能否用于提交，以所在学校的规定为准";
export const DRAFT_CLEAR_CONFIRM = "已有的提纲和初稿将被清除，重新生成要再花一次费用。确定吗？";
export const DRAFT_PHASE = Object.freeze({ IDLE: "idle", OUTLINE_RUNNING: "outline-running", OUTLINE_READY: "outline-ready", OUTLINE_FAILED: "outline-failed", DRAFT_RUNNING: "draft-running", DONE: "done", DRAFT_FAILED: "draft-failed" });
const text = v => String(v ?? "").trim();
const bad = reason => ({ ok: false, reason });
const clone = value => structuredClone(value);

function readObject(content) {
  const s = String(content ?? "").trim();
  if (!s) return { error: "返回空的内容" };
  if (looksLikeRefusal(s)) return { error: "模型拒答" };
  const value = extractJson(s);
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "格式读不出来" };
  return { value };
}

function topicDocs(topic) {
  const seen = new Set(), out = [];
  for (const q of topic?.quotes || []) {
    if (q.verified === false || seen.has(q.docId)) continue;
    seen.add(q.docId); out.push({ id: q.docId, code: codeOf(q.key), key: q.key });
  }
  return out;
}

function sectionError(section, index, minimumParagraphs = 1) {
  if (section.name !== DRAFT_SECTIONS[index]) return "三部分名称或顺序不正确";
  if (!Array.isArray(section.paragraphs) || section.paragraphs.length < minimumParagraphs || section.paragraphs.length > 4) return DRAFT_SECTIONS[index] + "的段数不符合要求";
  return "";
}

export function validateOutline(outline, topic) {
  if (!outline || !Array.isArray(outline.sections) || outline.sections.length !== DRAFT_SECTIONS.length) return bad("提纲必须按固定顺序包含三部分");
  const allowed = new Set(topicDocs(topic).map(d => d.code));
  for (const [i, section] of outline.sections.entries()) {
    const error = sectionError(section, i);
    if (error) return bad(error);
    const used = new Set();
    for (const paragraph of section.paragraphs) {
      if (!text(paragraph.text) || !Array.isArray(paragraph.docs) || !paragraph.docs.length) return bad(DRAFT_SECTIONS[i] + "每一段至少要有 1 篇文献");
      if (paragraph.docs.some(code => !allowed.has(code))) return bad("提纲含有本次选题不允许的文献");
      paragraph.docs.forEach(code => used.add(code));
    }
    if (used.size < 2) return bad(DRAFT_SECTIONS[i] + "的文献合计至少要有 2 篇");
  }
  return { ok: true };
}

export function parseOutline(content, topic) {
  const { value, error } = readObject(content);
  if (error) return bad(error);
  if (!Array.isArray(value.sections)) return bad("缺了必填的项：sections");
  const allowed = new Set(topicDocs(topic).map(d => d.code));
  const sections = [];
  for (const [i, raw] of value.sections.entries()) {
    const error = sectionError(raw, i, 2);
    if (error) return bad(error);
    const paragraphs = [];
    for (const [j, p] of raw.paragraphs.entries()) {
      const body = text(p?.text), docs = Array.isArray(p?.docs) ? [...new Set(p.docs.map(text).filter(Boolean))] : [];
      if (!body || !isSimplifiedChinese(body)) return bad("提纲段落没有中文内容");
      if (!docs.length) return bad("缺了必填的项：docs");
      if (docs.some(code => !allowed.has(code))) return bad("引用了本次清单里没有的文献");
      paragraphs.push({ id: "s" + (i + 1) + "-p" + (j + 1), text: body, docs });
    }
    sections.push({ id: "s" + (i + 1), name: DRAFT_SECTIONS[i], paragraphs });
  }
  const outline = { sections };
  const valid = validateOutline(outline, topic);
  return valid.ok ? { ok: true, outline } : valid;
}

function parseDraftParagraphData(p, wanted, topic, allQuotes) {
  const knownDocs = new Map(topicDocs(topic).map(d => [d.code, d]));
  const allDocs = new Map((allQuotes || []).map(q => [codeOf(q.key), { id: q.docId, code: codeOf(q.key), key: q.key }]));
  const quoteById = new Map((allQuotes || []).map(q => [q.id, q]));
  if (p?.id !== wanted.id || !Array.isArray(p.sentences) || !p.sentences.length) return bad("初稿段落编号或 sentences 格式不正确");
  const allowed = new Set(wanted.docs), sentences = [];
  let chars = 0, unverifiedCount = 0;
  for (const rawSentence of p.sentences) {
    const body = text(rawSentence?.text), docCode = text(rawSentence?.doc), quoteId = text(rawSentence?.quote);
    if (!body || !docCode || !quoteId) return bad("缺了必填的项：text/doc/quote");
    if (!isSimplifiedChinese(body)) return bad("该用中文的地方不是简体中文");
    chars += Array.from(body).length;
    const doc = knownDocs.get(docCode);
    const q = quoteById.get(quoteId);
    const valid = !!doc && allowed.has(docCode) && !!q && q.verified !== false && q.docId === doc.id;
    if (!allDocs.has(docCode)) {
      /* 清单外编号是模型内容不合格；已纳入但不被该段允许的，按这一句的出处核对处理。 */
      return bad("引用了本次清单里没有的文献：" + docCode);
    }
    if (!valid) unverifiedCount++;
    sentences.push({ text: body, verified: valid, citation: valid ? { docId: doc.id, doc: docCode, quote: q.id, page: q.page, text: q.quote } : null });
  }
  if (chars < 200 || chars > 400) return bad("每段正文须为 200 至 400 字，当前为 " + chars + " 字");
  return { ok: true, paragraph: { id: wanted.id, text: wanted.text, sentences }, citations: p.sentences.length, unverifiedCount };
}

function parseDraftSections(rawSections, outline, topic, allQuotes, sectionIndex = null) {
  const sections = [];
  let unverifiedCount = 0;
  for (const [j, raw] of rawSections.entries()) {
    const i = sectionIndex === null ? j : sectionIndex, expected = outline.sections[i];
    if (!expected || !raw || raw.name !== expected.name || !Array.isArray(raw.paragraphs) || raw.paragraphs.length !== expected.paragraphs.length) return bad("初稿段落与已确认提纲不一致");
    const paragraphs = [];
    let sectionCitations = 0;
    for (const [j, p] of raw.paragraphs.entries()) {
      const parsed = parseDraftParagraphData(p, expected.paragraphs[j], topic, allQuotes);
      if (!parsed.ok) return parsed;
      sectionCitations += parsed.citations; unverifiedCount += parsed.unverifiedCount; paragraphs.push(parsed.paragraph);
    }
    if (sectionCitations < 3) return bad(expected.name + "至少要有 3 处带编号的引用");
    sections.push({ id: expected.id, name: expected.name, paragraphs });
  }
  return { ok: true, sections, unverifiedCount };
}

export function parseDraft(content, outline, topic, allQuotes) {
  const { value, error } = readObject(content);
  if (error) return bad(error);
  if (!Array.isArray(value.sections) || value.sections.length !== outline.sections.length) return bad("初稿三部分与已确认提纲不一致");
  const parsed = parseDraftSections(value.sections, outline, topic, allQuotes);
  return parsed.ok ? { ok: true, draft: { sections: parsed.sections, unverifiedCount: parsed.unverifiedCount } } : parsed;
}

export function parseDraftSection(content, outline, topic, allQuotes, sectionIndex) {
  const { value, error } = readObject(content);
  if (error) return bad(error);
  if (!Number.isInteger(sectionIndex) || !outline.sections[sectionIndex]) return bad("初稿部分编号不正确");
  if (!value.section || typeof value.section !== "object" || Array.isArray(value.section)) return bad("缺了必填的项：section");
  const parsed = parseDraftSections([value.section], outline, topic, allQuotes, sectionIndex);
  return parsed.ok ? { ok: true, section: parsed.sections[0], unverifiedCount: parsed.unverifiedCount } : parsed;
}

export function parseDraftParagraph(content, outline, topic, allQuotes, sectionIndex, paragraphIndex, priorCitations = 0) {
  const { value, error } = readObject(content);
  if (error) return bad(error);
  const section = outline.sections[sectionIndex], wanted = section?.paragraphs[paragraphIndex];
  if (!Number.isInteger(sectionIndex) || !Number.isInteger(paragraphIndex) || !wanted) return bad("初稿段落编号不正确");
  if (!value.paragraph || typeof value.paragraph !== "object" || Array.isArray(value.paragraph)) return bad("缺了必填的项：paragraph");
  const parsed = parseDraftParagraphData(value.paragraph, wanted, topic, allQuotes);
  if (!parsed.ok) return parsed;
  if (paragraphIndex === section.paragraphs.length - 1 && priorCitations + parsed.citations < 3) return bad(section.name + "至少要有 3 处带编号的引用");
  return { ok: true, paragraph: parsed.paragraph, unverifiedCount: parsed.unverifiedCount };
}

export function buildOutlineRequest(topic) {
  const evidence = (topic?.quotes || []).filter(q => q.verified !== false).map(q => ({ quote: q.id, doc: codeOf(q.key), page: q.page, text: q.quote }));
  const input = { title: topic?.title, question: topic?.question, gap: topic?.gap?.text, evidence };
  return { messages: [
    { role: "system", content: "根据候选选题和已核实证据先出提纲，不写全文。三部分固定为研究背景与意义、国内外研究现状、研究缺口与选题依据。每部分 2 至 4 段，每段写中文要点 text，并在 docs 数组列准备使用的文献编号；每部分至少两篇文献。只返回 JSON：{\"sections\":[{\"name\":\"固定名称\",\"paragraphs\":[{\"text\":\"\",\"docs\":[\"文献编号\"]}]}]}。" },
    { role: "user", content: "按输入证据出提纲（JSON）：" + JSON.stringify(input) },
  ], meta: { phase: "outline", docId: "draft", name: topic?.title || "" }, thinking: false, json: true };
}

export function buildDraftRequest(outline, topic) {
  const input = { outline, title: topic?.title, evidence: (topic?.quotes || []).filter(q => q.verified !== false).map(q => ({ quote: q.id, doc: codeOf(q.key), docId: q.docId, page: q.page, text: q.quote })) };
  return { messages: [
    { role: "system", content: "严格按已确认提纲写初稿，不增删段、不改变三部分顺序。每段 200 至 400 字；为了让长度要求可执行，建议每段写 3 至 5 句，每句约 70 至 110 个中文汉字，并把每段总字数目标控制在 240 至 360 字，给硬性范围留出安全边界。每句必须有 text、doc、quote；doc 只能是这一段提纲允许的文献，quote 必须是同一文献的已核实 Q 编号。三部分各至少 3 处引用。只返回 JSON：{\"sections\":[{\"name\":\"固定名称\",\"paragraphs\":[{\"id\":\"提纲段号\",\"sentences\":[{\"text\":\"\",\"doc\":\"\",\"quote\":\"Q1\"}]}]}]}。" },
    { role: "user", content: "按提纲和证据写初稿（JSON）：" + JSON.stringify(input) },
  ], meta: { phase: "draft", docId: "draft", name: topic?.title || "" }, thinking: false, json: true };
}

export function buildDraftSectionRequest(outline, topic, sectionIndex) {
  const section = outline.sections[sectionIndex];
  if (!section || !Number.isInteger(sectionIndex)) throw new RangeError("初稿部分编号不正确");
  const allowed = new Set(section.paragraphs.flatMap(p => p.docs));
  const evidence = (topic?.quotes || []).filter(q => q.verified !== false && allowed.has(codeOf(q.key))).map(q => ({ quote: q.id, doc: codeOf(q.key), docId: q.docId, page: q.page, text: q.quote }));
  const input = { sectionIndex, title: topic?.title, question: topic?.question, gap: topic?.gap?.text, section, evidence };
  return { messages: [
    { role: "system", content: "只写已确认提纲的第 " + (sectionIndex + 1) + " 部分「" + section.name + "」，不要写其它部分。严格按该部分提纲写，不增删段、不改变段落顺序。每段 200 至 400 字；建议每段写 3 至 5 句，每句约 70 至 110 个中文汉字，并把每段总字数目标控制在 240 至 360 字，给硬性范围留出安全边界，提交前逐段检查。每句必须有 text、doc、quote；doc 只能是该段提纲允许的文献，quote 必须是同一文献的已核实 Q 编号。本部分至少 3 处引用。只返回 JSON：{\"section\":{\"name\":\"固定名称\",\"paragraphs\":[{\"id\":\"提纲段号\",\"sentences\":[{\"text\":\"\",\"doc\":\"\",\"quote\":\"Q1\"}]}]}}。" },
    { role: "user", content: "只写提纲第 " + (sectionIndex + 1) + " 部分（JSON）：" + JSON.stringify(input) },
  ], meta: { phase: "draft", docId: "draft", name: topic?.title || "", sectionIndex }, thinking: false, json: true };
}

export function buildDraftParagraphRequest(outline, topic, sectionIndex, paragraphIndex) {
  const section = outline.sections[sectionIndex], paragraph = section?.paragraphs[paragraphIndex];
  if (!section || !paragraph || !Number.isInteger(sectionIndex) || !Number.isInteger(paragraphIndex)) throw new RangeError("初稿段落编号不正确");
  const allowed = new Set(paragraph.docs);
  const evidence = (topic?.quotes || []).filter(q => q.verified !== false && allowed.has(codeOf(q.key))).map(q => ({ quote: q.id, doc: codeOf(q.key), docId: q.docId, page: q.page, text: q.quote }));
  const input = { sectionIndex, paragraphIndex, paragraphId: paragraph.id, title: topic?.title, question: topic?.question, gap: topic?.gap?.text, section: { id: section.id, name: section.name }, paragraph, evidence };
  return { messages: [
    { role: "system", content: "只写已确认提纲第 " + (sectionIndex + 1) + " 部分「" + section.name + "」的这一段，段号 " + paragraph.id + "，不要写其它段或其它部分。正文 200 至 400 字，总字数目标 240 至 320 字；建议写 3 至 4 句，每句约 70 至 110 个中文汉字，提交前自行逐句和总字数计数。每句必须有 text、doc、quote；doc 只能是本段提纲允许的文献，quote 必须是同一文献的已核实 Q 编号。若本部分只有这一段，本段至少 3 处编号引用。只返回 JSON：{\"paragraph\":{\"id\":\"提纲段号\",\"sentences\":[{\"text\":\"\",\"doc\":\"\",\"quote\":\"Q1\"}]}}。" },
    { role: "user", content: "只写当前这一段（JSON）：" + JSON.stringify(input) },
  ], meta: { phase: "draft", docId: "draft", name: topic?.title || "", sectionIndex, paragraphIndex, paragraphId: paragraph.id }, thinking: false, json: true };
}

export function estimateDraft(outline, prices) {
  const paragraphs = (outline?.sections || []).reduce((n, s) => n + (s.paragraphs || []).length, 0);
  const result = { paragraphs, words: { low: paragraphs * 200, high: paragraphs * 400 }, minutes: { low: Math.max(1, Math.ceil(paragraphs / 4)), high: Math.max(2, Math.ceil(paragraphs / 2)) }, cost: null };
  if (isPriceTable(prices)) result.cost = { low: costOf(1200 + paragraphs * 350, paragraphs * 200, prices), high: costOf(1800 + paragraphs * 600, paragraphs * 400, prices) };
  return result;
}

const fresh = () => ({ version: 1, topicId: null, title: "", phase: DRAFT_PHASE.IDLE, outline: null, draft: null, draftParts: [], draftBase: null, fail: null, notice: "", usage: emptyUsage(), outlineUsage: null, draftUsage: null, outlineMs: null, draftMs: null, phaseStartedAt: null });

function draftFailure(error) {
  const info = failureFromError(error);
  if (error?.kind === "timeout" && error.message) info.message = String(error.message) + "。自动重新请求 3 次仍不行";
  return info;
}

export function createDraft(options = {}) {
  if (typeof options.model?.chat !== "function") throw new TypeError("初稿需要 model.chat");
  if (typeof options.hasKey !== "function") throw new TypeError("初稿需要 hasKey");
  const clock = options.clock || createRealClock();
  const runnerOptions = { concurrency: 1, clock, retryDelaysMs: options.retryDelaysMs, timeoutMs: options.timeoutMs };
  let runner = createRunner(runnerOptions), S = fresh(), seq = 0, topicCache = null;
  const listeners = new Set(), store = options.store || null;
  const emit = (type, data = {}) => { for (const fn of listeners) fn({ type, ...data }); };
  async function persist() { if (store) await store.save(clone(S)); }
  function topicNow() { return topicCache || (options.getTopic ? options.getTopic(S.topicId) : null); }
  function listenRunner(r) {
    r.on(e => { if (r !== runner) return; if (e.type === "retry") { S.usage.retries++; emit("retry", { kind: e.kind }); } });
  }
  listenRunner(runner);
  async function request(phase, req, parse) {
    let parsed = null, draftCalls = 0, lastDraftInvalid = "";
    const before = clone(S.usage), started = clock.now();
    const result = await runner.add({ id: phase + ":" + (++seq), kind: phase === "draft" ? "draft" : "card", run: async ({ signal }) => {
      const call = ++draftCalls;
      let outbound = req;
      if (phase === "draft" && call > 1 && lastDraftInvalid) outbound = { ...req, messages: [...(req.messages || []), { role: "user", content: "上一次输出未采用，校验失败原因：" + lastDraftInvalid + "。请重新输出完整这一段，并满足上述全部规则。" }] };
      let res;
      try { res = await options.model.chat({ ...outbound, signal }); }
      catch (e) { if (phase === "draft") lastDraftInvalid = ""; throw e; }
      if (res?.usage) {
        const add = { inputTokens: res.usage.inputTokens || 0, outputTokens: res.usage.outputTokens || 0, requests: 1, elapsedMs: res.elapsedMs || 0, retries: 0 };
        if (res.usage.cacheHitTokens) add.cacheHitTokens = res.usage.cacheHitTokens;
        S.usage = addUsage(S.usage, add); emit("usage", { phase, add });
      }
      return res;
    }, validate: res => {
      parsed = parse(res?.content);
      if (phase === "draft") lastDraftInvalid = parsed.ok ? "" : String(parsed.reason || "未说明原因");
      return parsed.ok ? true : { ok: false, reason: parsed.reason };
    } });
    const used = { inputTokens: S.usage.inputTokens - before.inputTokens, outputTokens: S.usage.outputTokens - before.outputTokens, requests: S.usage.requests - before.requests, elapsedMs: S.usage.elapsedMs - before.elapsedMs, retries: S.usage.retries - before.retries };
    const cacheHits = (S.usage.cacheHitTokens || 0) - (before.cacheHitTokens || 0); if (cacheHits) used.cacheHitTokens = cacheHits;
    if (result.ok && phase === "outline") { S.outlineUsage = used; S.outlineMs = Math.max(0, clock.now() - started); }
    if (phase === "draft") {
      S.draftUsage = addUsage(S.draftUsage || emptyUsage(), used);
      S.draftMs = (S.draftMs || 0) + Math.max(0, clock.now() - started);
    }
    if (!result.ok) throw result.error;
    return parsed;
  }
  async function makeOutline(topic) {
    try {
      const parsed = await request("outline", buildOutlineRequest(topic), content => parseOutline(content, topic));
      S.outline = parsed.outline; S.phase = DRAFT_PHASE.OUTLINE_READY; S.fail = null; S.notice = "提纲已生成，请核对后再写全文";
      emit("outline-done", {}); await persist();
    } catch (e) {
      S.phase = DRAFT_PHASE.OUTLINE_FAILED; S.fail = draftFailure(e); emit("outline-failed", { message: S.fail.message }); await persist();
    }
  }
  function select(topic, { confirm = false } = {}) {
    if (!options.hasKey()) return bad("先回到设置那一步填好 Key");
    if (!topic) return bad("请先选择一个候选选题");
    if (S.topicId === topic.id && (S.outline || S.draft)) return { ok: true, unchanged: true };
    if (S.draft && !confirm) return { ok: false, needConfirm: true, message: DRAFT_CLEAR_CONFIRM };
    runner.stop(); runner = createRunner(runnerOptions); listenRunner(runner);
    S = fresh(); S.topicId = topic.id; S.title = topic.title; topicCache = clone(topic); S.phase = DRAFT_PHASE.OUTLINE_RUNNING; S.phaseStartedAt = Date.now();
    emit("selected", { topicId: topic.id }); persist(); makeOutline(topic);
    return { ok: true };
  }
  function edit(fn) {
    if (!S.outline || S.phase !== DRAFT_PHASE.OUTLINE_READY) return bad("现在不能修改提纲");
    const next = clone(S.outline), result = fn(next);
    if (result === false) return bad("这个修改不符合提纲规则");
    S.outline = next; S.draft = null; S.notice = "提纲已修改，写全文会按新提纲进行"; emit("outline-edited", {}); persist();
    return { ok: true };
  }
  function removeParagraph(sectionId, paragraphId) {
    return edit(outline => { const section = outline.sections.find(s => s.id === sectionId); if (!section) return false; const before = section.paragraphs.length; section.paragraphs = section.paragraphs.filter(p => p.id !== paragraphId); return section.paragraphs.length !== before; });
  }
  function moveParagraph(sectionId, paragraphId, delta) {
    return edit(outline => {
      const section = outline.sections.find(s => s.id === sectionId); if (!section) return false;
      const at = section.paragraphs.findIndex(p => p.id === paragraphId), to = at + delta;
      if (at < 0 || to < 0 || to >= section.paragraphs.length) return false;
      const [p] = section.paragraphs.splice(at, 1); section.paragraphs.splice(to, 0, p); return true;
    });
  }
  function replaceDocument(sectionId, paragraphId, oldCode, newCode) {
    return edit(outline => {
      const p = outline.sections.find(s => s.id === sectionId)?.paragraphs.find(p => p.id === paragraphId); if (!p) return false;
      const allowed = topicDocs(topicNow()).map(d => d.code); if (!allowed.includes(newCode)) return false;
      const at = p.docs.indexOf(oldCode); if (at < 0) return false;
      p.docs = [...new Set(p.docs.map(code => code === oldCode ? newCode : code))]; return true;
    });
  }
  async function write() {
    if (!options.hasKey()) return bad("先回到设置那一步填好 Key");
    if (!S.outline || ![DRAFT_PHASE.OUTLINE_READY, DRAFT_PHASE.DRAFT_FAILED].includes(S.phase)) return bad("请先出提纲");
    const valid = validateOutline(S.outline, topicNow()); if (!valid.ok) return valid;
    const base = JSON.stringify({ topicId: S.topicId, outline: S.outline });
    if (S.draftBase !== base) { S.draftParts = []; S.draftUsage = null; S.draftMs = null; }
    S.draftBase = base; S.draft = null;
    S.phase = DRAFT_PHASE.DRAFT_RUNNING; S.phaseStartedAt = Date.now(); S.fail = null; emit("draft-started", {}); await persist();
    try {
      for (let sectionIndex = 0; sectionIndex < DRAFT_SECTIONS.length; sectionIndex++) {
        const expected = S.outline.sections[sectionIndex];
        let savedSection = S.draftParts.find(s => s.id === expected.id);
        for (let paragraphIndex = 0; paragraphIndex < expected.paragraphs.length; paragraphIndex++) {
          const wanted = expected.paragraphs[paragraphIndex];
          if (savedSection?.paragraphs.some(p => p.id === wanted.id)) continue;
          const priorCitations = savedSection?.paragraphs.reduce((n, p) => n + p.sentences.length, 0) || 0;
          const parsed = await request("draft", buildDraftParagraphRequest(S.outline, topicNow(), sectionIndex, paragraphIndex), content => parseDraftParagraph(content, S.outline, topicNow(), options.getQuotes(), sectionIndex, paragraphIndex, priorCitations));
          if (!savedSection) { savedSection = { id: expected.id, name: expected.name, paragraphs: [] }; S.draftParts.push(savedSection); }
          savedSection.paragraphs.push(parsed.paragraph);
          const completed = S.draftParts.reduce((n, s) => n + s.paragraphs.length, 0);
          emit("draft-paragraph-done", { sectionIndex, paragraphIndex, completed });
          if (savedSection.paragraphs.length === expected.paragraphs.length) emit("draft-part-done", { sectionIndex, completed: S.draftParts.filter(s => s.paragraphs.length === S.outline.sections.find(x => x.id === s.id)?.paragraphs.length).length });
          await persist();
        }
      }
      const sections = S.outline.sections.map(expected => {
        const saved = S.draftParts.find(s => s.id === expected.id);
        return { id: expected.id, name: expected.name, paragraphs: expected.paragraphs.map(wanted => saved.paragraphs.find(p => p.id === wanted.id)) };
      });
      const unverifiedCount = sections.reduce((n, section) => n + section.paragraphs.flatMap(p => p.sentences).filter(s => !s.verified).length, 0);
      S.draft = { topicId: S.topicId, title: S.title, sections, unverifiedCount, simulated: options.model.provider === "mock" };
      S.phase = DRAFT_PHASE.DONE; S.fail = null; S.notice = "初稿已生成";
      emit("draft-done", { unverified: S.draft.unverifiedCount }); await persist(); return { ok: true };
    } catch (e) {
      S.phase = DRAFT_PHASE.DRAFT_FAILED; S.fail = draftFailure(e); emit("draft-failed", { message: S.fail.message }); await persist(); return { ok: false, reason: S.fail.message };
    }
  }
  function canRetry() {
    if (!options.hasKey()) return bad("先回到设置那一步填好 Key");
    if ((S.phase === DRAFT_PHASE.OUTLINE_FAILED && topicNow()) || S.phase === DRAFT_PHASE.DRAFT_FAILED) return { ok: true };
    return bad("现在不需要重试");
  }
  function retry() {
    const allowed = canRetry(); if (!allowed.ok) return allowed;
    if (S.phase === DRAFT_PHASE.OUTLINE_FAILED && topicNow()) { S.phase = DRAFT_PHASE.OUTLINE_RUNNING; S.phaseStartedAt = Date.now(); S.fail = null; emit("outline-retry", {}); makeOutline(topicNow()); return { ok: true, step: "outline" }; }
    if (S.phase === DRAFT_PHASE.DRAFT_FAILED) { write(); return { ok: true, step: "draft" }; }
    return bad("现在不需要重试");
  }
  function reset(notice = "") {
    runner.stop(); runner = createRunner(runnerOptions); listenRunner(runner); topicCache = null; S = fresh(); S.notice = notice;
    emit("reset", { notice }); persist(); return { ok: true };
  }
  const flow = {
    select, write, retry, reset, removeParagraph, moveParagraph, replaceDocument,
    canWrite() { if (!options.hasKey()) return bad("先回到设置那一步填好 Key"); if (!S.outline || S.phase !== DRAFT_PHASE.OUTLINE_READY) return bad(S.phase === DRAFT_PHASE.DRAFT_RUNNING ? "正在写初稿" : "请先出提纲"); return validateOutline(S.outline, topicNow()); },
    canRetry,
    estimate() { return estimateDraft(S.outline, typeof options.prices === "function" ? options.prices() : options.prices); },
    usageReport() { return { ...usageWithCost(S.usage, typeof options.prices === "function" ? options.prices() : options.prices), outline: S.outlineUsage, draft: S.draftUsage, outlineMs: S.outlineMs, draftMs: S.draftMs }; },
    hasContent() { return !!(S.outline || S.draft); },
    topMessage() { return S.draft?.unverifiedCount > 3 ? "有 " + S.draft.unverifiedCount + " 句没有找到出处，请逐句核对" : ""; },
    state() { return S; }, snapshot() { return clone(S); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async load() {
      if (!store) return { restored: false };
      const saved = await store.load();
      if (saved?.version === 1) {
        S = { ...fresh(), ...saved, usage: { ...emptyUsage(), ...(saved.usage || {}) } };
        const base = JSON.stringify({ topicId: S.topicId, outline: S.outline });
        if (S.draftBase !== base && S.draftParts.length) { S.draftParts = []; S.draftBase = null; S.draftUsage = null; S.draftMs = null; }
        if ([DRAFT_PHASE.OUTLINE_RUNNING, DRAFT_PHASE.DRAFT_RUNNING].includes(S.phase)) { S.phase = S.outline ? DRAFT_PHASE.DRAFT_FAILED : DRAFT_PHASE.OUTLINE_FAILED; S.fail = failureInfoForReload(); }
        emit("loaded", { restored: true }); return { restored: true };
      }
      return { restored: false };
    },
    whenIdle() { return runner.whenIdle(); },
  };
  return flow;
}

function failureInfoForReload() { return { kind: "error", title: "页面被重新加载", message: "页面被重新加载，生成中断了；可以重试，已有提纲和初稿内容不会因此重写", advice: "点「重试」继续", retryable: true }; }
