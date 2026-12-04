/* 归类、缺口、选题的流程和状态（v0.5；TB307、TB401 不相关标记协调）。
   只有核心逻辑，没有界面：页面按这里的接口画第 4、5、6 屏。

   createAnalysis({ model, clock?, retryDelaysMs?, maxRetries?, timeoutMs?, store?, prices?, now?, hasKey? }) 返回 a：
     a.setDocs(list)          页面把出过卡片的文献和只有题录的文献交给它：[{ id, name, card, titleOnly, excluded }]；改了会重新归类（没确认过的）
     a.group()                归类（模型按主题分，带主要结论）；主题太多或只有 1 篇的主题再让模型合并（P16）。结果在 a.state().grouping
     a.effectiveTopics()      现在的主题：模型给的 + 使用者改过的（移动、新建），空主题自动消失（P13），按篇数排（P16）
     a.exclude(id, on)        剔除 / 恢复纳入（P32）
     a.move(id, topicId)      把文献移到另一个主题（已有的，或者 a.createTopic(name) 新建的）；不能改主题名称（P13）
     a.createTopic(name)      新建主题，返回 id
     a.restoreAll()           「全部恢复纳入」（P25）
     a.setDirection(text)     「我的研究方向」（P19）
     a.dismissLow()           P39 的提示点「继续」
     a.canConfirm()           能不能点「确认，生成缺口」：{ ok, reason }（P31、ER42、P15 ⑤）
     a.confirm({ confirm })   点「确认，生成缺口」：缺口和选题连续生成（TB116）；已有提纲或初稿要先确认（P42）
     a.retry()                生成失败以后「重试」：从失败的那一步接着做，不重复已经成功的那一步（ER49）
     a.state() / a.snapshot() 状态（snapshot 给自测）
     a.footState(n)           第 4、5 屏页脚「下一步」的规则
     a.load() / a.reset()     页面重新加载恢复 / 清空并重来
     a.on(fn) / a.whenIdle()
   一次请求交给 runner.js：超时、报错、限流、不合格自动重新请求最多 3 次（间隔 10、30、60 秒），限流时并发减半（P38）。
   改了纳入的文献、归类或研究方向，只重算缺口和选题，要点卡片不重做（TB116）；重算进行中「确认，生成缺口」不可点（P15 ⑤）。
   v0.2（2026-12-03）：同步上传屏的取消勾选；保留生成期间的后续改动；清空时重建调度器。 */

import { createRunner, createRealClock } from "./runner.js";
import { buildGroupRequest, parseGroups, buildMergeRequest, parseMerges, buildGapRequest, parseGaps, filterGaps, buildTopicRequest, parseTopics, filterTopics, numberQuotes, docKey, codeOf } from "./analysis-prompt.js";
import { findVersions, sortTopics, pickReps, etaRange, MAX_THEMES, MAX_CONCLUSIONS, MAX_TOPIC_NAME, MIN_GAP_DOCS, P15_RECALC, ER42_NO_KEY, P31_TOO_FEW, P31_FEW } from "./analysis-util.js";
import { failureFromError, failureInfo, FAIL_KINDS } from "./failures.js";
import { emptyUsage, addUsage, usageWithCost, MOCK_PRICES, isPriceTable } from "./pricing.js";
import { isSimplifiedChinese } from "./card-parse.js";
import { isEvidence } from "./verify.js";
import { estimateRevision } from "./estimate.js";

export const GEN = Object.freeze({ IDLE: "idle", GAP: "gap", TOPIC: "topic", DONE: "done", GAP_FAILED: "gap-failed", TOPIC_FAILED: "topic-failed" });
export const GROUP = Object.freeze({ IDLE: "idle", RUNNING: "running", DONE: "done", FAILED: "failed" });
const UNASSIGNED = "未归类";
const KEY = "analysis";

const usageDiff = (after, before) => {
  const out = emptyUsage();
  for (const k of Object.keys(out)) out[k] = (after?.[k] || 0) - (before?.[k] || 0);
  if (after?.cacheHitTokens || before?.cacheHitTokens) out.cacheHitTokens = (after?.cacheHitTokens || 0) - (before?.cacheHitTokens || 0);
  return out;
};

const fresh = () => ({
  version: 1,
  grouping: { status: GROUP.IDLE, topics: [], irrelevant: [], fail: null, merged: [], at: null },
  include: {},            /* docId -> false 表示剔除；没写的算纳入 */
  moves: {},              /* docId -> topicId（使用者移过的） */
  newTopics: {},          /* topicId -> name（使用者新建的） */
  irrelevantMark: {},     /* docId -> true：模型标了不相关，默认剔除（P25） */
  direction: "",
  lowDismissed: false,
  confirmed: false, confirmedAt: null, confirmedCount: 0,
  inputDocs: [],
  phase: GEN.IDLE,
  gaps: null, topics: null, N: 0,
  fail: null,             /* { step: "gap" | "topic", info } */
  timings: { gapMs: null, topicMs: null },
  usage: emptyUsage(),
  dirty: false,           /* 确认以后又改了纳入、归类或研究方向，还没重算 */
  dirtyAt: null,
  lastUsage: null, lastDurationMs: null,
});

export function createAnalysis(options = {}) {
  if (typeof options.model?.chat !== "function") throw new TypeError("analysis 需要 model.chat");
  const clock = options.clock || createRealClock();
  const now = options.now || (() => Date.now());
  const store = options.store || null;
  const runnerOptions = { concurrency: 1, clock, retryDelaysMs: options.retryDelaysMs, maxRetries: options.maxRetries, timeoutMs: options.timeoutMs };
  let runner = createRunner(runnerOptions);
  const prices = isPriceTable(options.prices) ? options.prices : (options.model.provider === "mock" ? MOCK_PRICES : null);
  const priceTable = () => { const p = typeof options.prices === "function" ? options.prices() : options.prices; return isPriceTable(p) ? p : prices; };
  const hasKey = () => (typeof options.hasKey === "function" ? !!options.hasKey() : true);

  let S = fresh();
  let docs = new Map();            /* docId -> { id, name, card, titleOnly, excluded } */
  let listeners = new Set();
  let events = [];
  let groupSeq = 0;
  let runSeq = 0;
  let reqSeq = 0;
  let changeSeq = 0;
  let activeRevision = 0;
  const busy = { group: false, gap: false, topic: false };

  function emit(type, data = {}) {
    const e = { ...data, type, at: now() };
    events.push(e);
    if (events.length > 500) events.splice(0, events.length - 500);
    for (const fn of listeners) { try { fn(e); } catch { /* 监听器的错误不影响流程 */ } }
  }
  function listenRunner(r) { r.on(e => { if (r === runner) emit("runner:" + e.type, { ...e }); }); }
  listenRunner(runner);
  const persist = async () => { if (store) { try { await store.save(S); } catch (e) { console.error("保存归类、缺口、选题失败：", e); } } };

  /* ---------- 一次请求（交给 runner：超时、报错、限流、不合格自动重新请求，P38、P10） ---------- */
  const verdict = p => (p.ok ? true : { ok: false, reason: p.reason });
  async function request(phase, build, parse) {
    let req = null;
    const r = await runner.add({ id: "analysis:" + phase + ":" + (++reqSeq), kind: "card",
      run: () => { req = build(); req.meta = { ...(req.meta || {}), phase }; return metered(req); },
      validate: res => verdict(parse(res?.content)) });
    if (!r.ok) throw r.error;
    const p = parse(r.result.content);
    if (!p.ok) throw Object.assign(new Error(p.reason), { kind: "invalid", reason: p.reason });
    return p;
  }
  async function metered(req) {
    let res;
    try { res = await options.model.chat(req); } catch (e) { throw e; }
    if (res?.usage) {
      const add = { inputTokens: res.usage.inputTokens || 0, outputTokens: res.usage.outputTokens || 0, requests: 1, elapsedMs: res.elapsedMs || 0, retries: 0 };
      if (res.usage.cacheHitTokens) add.cacheHitTokens = res.usage.cacheHitTokens;
      S.usage = addUsage(S.usage, add);
      emit("usage", { phase: req.meta.phase, add });
    }
    return res;
  }
  const toFailure = e => (e?.name === "ModelError" || e?.name === "TaskError" ? failureFromError(e, { attempts: 0 }) : failureInfo(FAIL_KINDS.ERROR));

  /* ---------- 文献 ---------- */
  const docList = () => [...docs.values()];
  const cardDocs = () => docList().filter(d => !d.titleOnly && d.card);
  const verifiedOf = d => (d.card?.items || []).filter(x => x.verified && !x.notFound).length;
  const infoOf = () => Object.fromEntries(docList().map(d => [d.id, { verified: verifiedOf(d), code: codeOf(docKey(d.name)), name: d.name }]));
  const isIncluded = id => { const d = docs.get(id); return !!d && !d.titleOnly && (S.include[id] !== false); };

  /* 模型给的归类，加上使用者的改动 */
  function effectiveTopics() {
    const base = S.grouping.topics || [];
    const info = infoOf();
    const topics = [];
    const assigned = new Map();
    for (const t of base) {
      for (const id of t.docs || []) if (!S.moves[id]) assigned.set(id, t.id);
    }
    for (const [id, tid] of Object.entries(S.moves)) if (docs.has(id)) assigned.set(id, tid);
    const names = Object.fromEntries(base.map(t => [t.id, t.name]));
    for (const [tid, nm] of Object.entries(S.newTopics)) names[tid] = nm;
    const concl = Object.fromEntries(base.map(t => [t.id, t.conclusions || []]));
    const seen = new Set();
    for (const [id, tid] of assigned) {
      if (seen.has(tid)) continue;
      seen.add(tid);
      const ids = [...assigned.entries()].filter(([, t]) => t === tid).map(([d]) => d);
      topics.push({ id: tid, name: names[tid] || UNASSIGNED, docs: ids, conclusions: (concl[tid] || []).filter(c => ids.includes(c.docId)), userMade: !!S.newTopics[tid] });
    }
    /* 模型没归到任何主题的（剔除过、后来又纳入的，或者归类以后才出卡片的）：进「未归类」 */
    const rest = docList().filter(d => !assigned.has(d.id)).map(d => d.id);
    if (rest.length) topics.push({ id: "t-unassigned", name: UNASSIGNED, docs: rest, conclusions: [], userMade: false });
    const sorted = sortTopics(topics, info).map(t => {
      const list = t.docs.map(id => ({ id, ...info[id] })).filter(x => x.name);
      return { ...t, name: t.name.slice(0, MAX_TOPIC_NAME), count: list.length, reps: pickReps(list), verifiedTotal: list.reduce((s, x) => s + x.verified, 0) };
    });
    return sorted;
  }
  const includedDocs = () => docList().filter(d => isIncluded(d.id));
  const evidenceDocs = () => includedDocs().filter(d => isEvidence(d.card));
  const versions = () => findVersions(docList().map(d => ({ id: d.id, name: d.name })));

  /* ---------- 归类 ---------- */
  async function group() {
    if (busy.group || S.grouping.status === GROUP.RUNNING) return S.grouping;
    busy.group = true;
    S.grouping = { ...S.grouping, status: GROUP.RUNNING, fail: null };
    emit("group-started", {});
    const seq = ++groupSeq;
    try {
      const input = docList().filter(d => S.include[d.id] !== false || d.titleOnly);
      const p = await request("group", () => buildGroupRequest(input), c => parseGroups(c, input));
      if (seq !== groupSeq) return S.grouping;
      let { topics, irrelevant } = p.result;
      const merged = [];
      /* P16：合法合并可以执行多轮；没有合并、合并失败或达到上限时保留最近一次可用结果。 */
      let mergeRounds = 0;
      while (topics.length > 1 && (topics.length > MAX_THEMES || (docList().length >= 3 && topics.some(t => t.docs.length === 1))) && mergeRounds < 20) {
        try {
          const m = await request("merge", () => buildMergeRequest(topics), c => parseMerges(c, topics));
          if (seq !== groupSeq) return S.grouping;
          if (!m.merges.length) break;
          const before = topics.length;
          for (const x of m.merges) {
            const from = topics.find(t => t.id === x.from), to = topics.find(t => t.id === x.to);
            if (!from || !to) continue;
            to.docs.push(...from.docs);
            to.conclusions = [...to.conclusions, ...from.conclusions].slice(0, MAX_CONCLUSIONS);
            merged.push({ from: from.name, to: to.name, reason: x.reason });
          }
          topics = topics.filter(t => !m.merges.some(x => x.from === t.id) && t.docs.length);
          mergeRounds++;
          if (topics.length === before) break;
        } catch (e) { if (seq !== groupSeq) return S.grouping; emit("merge-failed", { message: toFailure(e).message }); break; }
      }
      S.grouping = { status: GROUP.DONE, topics, irrelevant, fail: null, merged, at: now() };
      /* 模型标了不相关的：默认剔除，标出原因（P25）；使用者勾回来就算纳入 */
      S.irrelevantMark = {};
      for (const id of irrelevant) { S.irrelevantMark[id] = true; if (S.include[id] === undefined) S.include[id] = false; }
      for (const d of docList()) if (d.irrelevant) { S.irrelevantMark[d.id] = true; if (S.include[d.id] === undefined) S.include[d.id] = false; }
      emit("group-done", { topics: topics.length });
    } catch (e) {
      if (seq !== groupSeq) return S.grouping;
      S.grouping = { ...S.grouping, status: GROUP.FAILED, fail: toFailure(e) };
      emit("group-failed", { message: S.grouping.fail.message });
    } finally {
      busy.group = false;
      await persist();
    }
    return S.grouping;
  }

  /* ---------- 缺口和选题 ---------- */
  function gapInput() {
    const pairs = versions();
    const ev = evidenceDocs();
    const quotes = numberQuotes(ev);
    const topics = effectiveTopics().map(t => ({ ...t, docs: t.docs.filter(id => isIncluded(id)) })).filter(t => t.docs.length);
    return { pairs, ev, quotes, topics, N: includedDocs().length };
  }
  async function genGaps() {
    const { pairs, quotes, topics, N } = gapInput();
    const t0 = clock.now();
    emit("gap-started", { N });
    const p = await request("gap", () => buildGapRequest({ topics, quotes, direction: S.direction, N }), c => parseGaps(c, { topics, quotes }));
    S.gaps = filterGaps(p.gaps, { quotes, topics, pairs, N });
    S.N = N;
    S.quotes = quotes;
    S.timings.gapMs = clock.now() - t0;
    S.phase = GEN.TOPIC;
    S.fail = null;
    emit("gap-done", { count: S.gaps.length, N, ms: S.timings.gapMs });
    await persist();
  }
  async function genTopics() {
    const t0 = clock.now();
    emit("topic-started", { gaps: S.gaps.length });
    if (!S.gaps.length) {           /* 一条合格的缺口也没有：没有依据，不出选题（P15 ④） */
      S.topics = [];
      S.timings.topicMs = 0;
      S.phase = GEN.DONE;
      S.dirty = changeSeq !== activeRevision;
      emit("topic-done", { count: 0, ms: 0 });
      await persist();
      return;
    }
    const p = await request("topic", () => buildTopicRequest({ gaps: S.gaps, quotes: S.quotes, direction: S.direction, N: S.N }), c => parseTopics(c, { gaps: S.gaps, quotes: S.quotes }));
    S.topics = filterTopics(p.topics, { quotes: S.quotes, gaps: S.gaps, pairs: versions() });
    S.timings.topicMs = clock.now() - t0;
    S.phase = GEN.DONE;
    S.dirty = changeSeq !== activeRevision;
    S.fail = null;
    emit("topic-done", { count: S.topics.length, ms: S.timings.topicMs });
    await persist();
  }
  async function generate(from = "gap") {
    const seq = ++runSeq;
    const usageAtStart = S.usage, startedC = clock.now();
    activeRevision = changeSeq;
    const recalc = S.confirmed && (S.gaps != null || from === "topic");
    S.recalc = recalc;
    S.phase = from === "gap" ? GEN.GAP : GEN.TOPIC;
    S.fail = null;
    emit("generate-started", { from, recalc });
    await persist();
    try {
      if (from === "gap") await genGaps();
      if (seq !== runSeq) return;
      await genTopics();
      if (S.phase === GEN.DONE) { S.lastUsage = usageDiff(S.usage, usageAtStart); S.lastDurationMs = Math.max(0, clock.now() - startedC); }
    } catch (e) {
      if (seq !== runSeq) return;
      const step = S.phase === GEN.TOPIC ? "topic" : "gap";
      S.phase = step === "gap" ? GEN.GAP_FAILED : GEN.TOPIC_FAILED;
      S.fail = { step, info: toFailure(e) };
      emit("generate-failed", { step, message: S.fail.info.message });
    } finally {
      S.recalc = false;
      await persist();
    }
  }

  /* ---------- 使用者的改动 ---------- */
  const touch = (quiet = false) => { changeSeq++; if (S.confirmed) { S.dirty = true; S.dirtyAt = now(); } if (!quiet) emit("changed", {}); };

  const a = {
    setDocs(list) {
      const previous = docs;
      const before = docs.size;
      docs = new Map((list || []).filter(d => d && d.id != null).map(d => [d.id, { id: d.id, name: d.name, card: d.card || null, titleOnly: !!d.titleOnly, excluded: !!d.excluded, irrelevant: !!d.irrelevant }]));
      for (const [id, d] of docs) {
        const old = previous.get(id);
        if (old && old.excluded === d.excluded && old.irrelevant === d.irrelevant) continue;
        if (d.irrelevant && (!old || !old.irrelevant)) { S.irrelevantMark[id] = true; if (S.include[id] === undefined) S.include[id] = false; }
        if (!d.irrelevant && old?.irrelevant) { delete S.irrelevantMark[id]; S.include[id] = true; }
        if (d.excluded) { if (old || S.include[id] === undefined) S.include[id] = false; }
        else if (old?.excluded && S.include[id] === false) delete S.include[id];
      }
      for (const id of Object.keys(S.moves)) if (!docs.has(id)) delete S.moves[id];
      for (const id of Object.keys(S.include)) if (!docs.has(id)) delete S.include[id];
      if (before !== docs.size && S.grouping.status === GROUP.DONE && !S.confirmed) { S.grouping = { ...S.grouping, status: GROUP.IDLE }; }
      emit("docs", { count: docs.size });
    },
    group,
    effectiveTopics,
    includedDocs, evidenceDocs, versions,
    doc: id => docs.get(id) || null,
    docName: id => docs.get(id)?.name || "",
    titleOnlyDocs: () => docList().filter(d => d.titleOnly),
    isIncluded,
    hasKey: () => hasKey(),
    /* 缺口生成以后（P32 ②）：「上传」只能查看 */
    gapsGenerated: () => S.confirmed,
    hasOutline: typeof options.hasOutline === "function" ? options.hasOutline : () => false,
    exclude(id, on) {
      if (!docs.has(id)) return { ok: false, reason: "没有这一篇" };
      S.include[id] = !on;
      if (!on) delete S.irrelevantMark[id];
      touch(); persist();
      return { ok: true };
    },
    createTopic(name) {
      const nm = String(name || "").trim();
      if (!nm) return { ok: false, reason: "请先给主题起个名字" };
      if (!isSimplifiedChinese(nm)) return { ok: false, reason: "主题名称要用简体中文" };
      const id = "x" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      S.newTopics[id] = nm.slice(0, MAX_TOPIC_NAME);
      return { ok: true, id, name: S.newTopics[id] };
    },
    move(id, topicId) {
      if (!docs.has(id)) return { ok: false, reason: "没有这一篇" };
      /* 目标可以是已有的主题，也可以是刚新建、还没有文献的主题 */
      const t = a.effectiveTopics().find(x => x.id === topicId) || (S.newTopics[topicId] ? { id: topicId } : null);
      if (!t) return { ok: false, reason: "没有这个主题" };
      S.moves[id] = topicId;
      touch(); persist();
      return { ok: true };
    },
    setIrrelevant(id, on) {
      if (!docs.has(id)) return { ok: false, reason: "没有这一篇" };
      if (on) { S.irrelevantMark[id] = true; S.include[id] = false; }
      else { delete S.irrelevantMark[id]; S.include[id] = true; }
      touch(); persist();
      return { ok: true };
    },
    restoreAll() {
      S.irrelevantMark = {};
      for (const id of Object.keys(S.include)) if (S.include[id] === false) S.include[id] = true;
      touch(); persist();
      return { ok: true };
    },
    setDirection(text) { const v = String(text || "").trim(); if (v === S.direction) return; S.direction = v; touch(true); persist(); },
    dismissLow() { S.lowDismissed = true; emit("changed", {}); persist(); },
    canConfirm() {
      if (a.busy()) return { ok: false, reason: P15_RECALC };
      if (!hasKey()) return { ok: false, reason: ER42_NO_KEY };
      const n = includedDocs().length;
      if (n < MIN_GAP_DOCS) return { ok: false, reason: P31_TOO_FEW(n) };
      return { ok: true, reason: n < 5 ? P31_FEW : "" };
    },
    busy() { return busy.group || S.phase === GEN.GAP || S.phase === GEN.TOPIC; },
    /* 同步返回：能不能确认立刻知道；生成本身在后台进行（看 state().phase） */
    confirm({ confirm = false } = {}) {
      const c = a.canConfirm();
      if (!c.ok) return { ok: false, reason: c.reason };
      if (typeof options.hasOutline === "function" && options.hasOutline() && !confirm) return { ok: false, needConfirm: true, message: "已有的提纲和初稿将被清除，重新生成要再花一次费用。确定吗？" };
      S.confirmed = true;
      S.confirmedAt = now();
      S.confirmedCount++;
      S.inputDocs = includedDocs().map(d => d.id);
      emit("confirmed", { count: S.confirmedCount });
      generate("gap");   /* 改了确认内容：缺口和选题都重算，要点卡片不动（TB116） */
      return { ok: true };
    },
    retry() {
      if (a.busy()) return { ok: false, reason: P15_RECALC };
      if (!hasKey()) return { ok: false, reason: ER42_NO_KEY };
      if (S.grouping.status !== GROUP.FAILED && S.phase !== GEN.GAP_FAILED && S.phase !== GEN.TOPIC_FAILED) return { ok: false, reason: "现在不需要重试" };
      if (S.grouping.status === GROUP.FAILED) { group(); return { ok: true, step: "group" }; }
      const from = S.phase === GEN.TOPIC_FAILED && S.gaps ? "topic" : "gap";
      generate(from);
      return { ok: true, step: from };
    },
    /* 页脚「下一步」（第 4、5 屏）；第 6 屏由 frame.js 提供直接导出路线 */
    footState(n) {
      if (n === 4) {
        if (S.confirmed && S.phase === GEN.DONE) return [true, "下一步", true, "缺口和候选选题已生成，可以进入下一步" + (S.dirty ? "（确认内容改过，还没重算）" : "")];
        if (S.confirmed) return [true, "下一步", false, "点「确认，生成缺口」继续"];
        return [true, "下一步", false, "还差：还没有确认纳入分析的文献"];
      }
      if (n === 5) {
        if (S.phase === GEN.GAP) return [true, "下一步", false, "还差：正在生成缺口"];
        if (S.phase === GEN.TOPIC) return [true, "下一步", false, "还差：正在生成候选选题"];
        if (S.phase === GEN.GAP_FAILED) return [true, "下一步", false, "还差：生成缺口失败，点「重试」"];
        if (S.phase === GEN.TOPIC_FAILED) return [true, "下一步", false, "还差：生成候选选题失败，点「重试」"];
        if (S.phase === GEN.DONE) return [true, "下一步", true, "候选选题已生成，可以进入下一步" + (S.dirty ? "（确认内容改过，回到「确认」点「确认，生成缺口」重算）" : "")];
        return [true, "下一步", false, "还差：回到「确认」点「确认，生成缺口」"];
      }
      return null;
    },
    /* 预计要等多久（P15）：kind 是 gap 或 topic */
    eta(kind) {
      if (kind === "gap" && S.timings.gapMs) return etaRange("gap", S.N, S.timings.gapMs);
      if (kind === "topic" && S.timings.topicMs) return etaRange("topic", S.N, S.timings.topicMs);
      return etaRange(kind, includedDocs().length, null);
    },
    usageReport() {
      const pt = priceTable();
      return { ...usageWithCost(S.usage, pt), priceText: pt ? pt.label : "还没有算" };
    },
    recalcEstimate() { return estimateRevision({ docs: includedDocs().length, prices: priceTable() }); },
    lastRunReport() {
      const pt = priceTable();
      return { ...usageWithCost(S.lastUsage || emptyUsage(), pt), priceText: pt ? pt.label : "还没有算", durationMs: S.lastDurationMs };
    },
    state() { return S; },
    snapshot() {
      const topics = a.effectiveTopics();
      return {
        grouping: { status: S.grouping.status, topics: S.grouping.topics.length, merged: S.grouping.merged.length, fail: S.grouping.fail ? { kind: S.grouping.fail.kind, message: S.grouping.fail.message } : null },
        confirmed: S.confirmed, phase: S.phase, dirty: S.dirty, N: S.N, direction: S.direction,
        included: includedDocs().map(d => d.name), excluded: docList().filter(d => !isIncluded(d.id)).map(d => d.name),
        topics: topics.map(t => ({ id: t.id, name: t.name, count: t.count, docs: t.docs.map(id => docs.get(id)?.name), reps: t.reps.map(r => r.name), conclusions: t.conclusions.length, userMade: t.userMade })),
        irrelevant: Object.keys(S.irrelevantMark),
        gaps: S.gaps, topicList: S.topics,
        versions: versions().map(p => [docs.get(p.a.id)?.name, docs.get(p.b.id)?.name]),
        fail: S.fail ? { step: S.fail.step, kind: S.fail.info.kind, message: S.fail.info.message } : null,
        timings: { ...S.timings }, usage: { ...S.usage }, lastUsage: S.lastUsage ? { ...S.lastUsage } : null, lastDurationMs: S.lastDurationMs, canConfirm: a.canConfirm(), busy: a.busy(), requests: options.model.calls?.length ?? null,
        requestsByPhase: (options.model.calls || []).reduce((m, c) => { if (c.phase !== "card" && c.phase !== "summary" && c.phase !== "translate") m[c.phase] = (m[c.phase] || 0) + 1; return m; }, {}),
      };
    },
    async load() {
      if (!store) return { restored: false };
      let saved = null;
      try { saved = await store.load(); } catch (e) { console.error("恢复归类、缺口、选题失败：", e); return { restored: false }; }
      if (saved && saved.version === 1) S = { ...fresh(), ...saved, usage: { ...emptyUsage(), ...(saved.usage || {}) }, timings: { gapMs: null, topicMs: null, ...(saved.timings || {}) } };
      /* 存下来时正在生成的，是页面被刷新打断的：按失败处理，页面上给「重试」（4.4「刷新或中断」同一办法） */
      if (S.phase === GEN.GAP || S.phase === GEN.TOPIC) { const step = S.phase === GEN.TOPIC && S.gaps ? "topic" : "gap"; S.phase = step === "topic" ? GEN.TOPIC_FAILED : GEN.GAP_FAILED; S.fail = { step, info: failureInfo(FAIL_KINDS.ERROR, { reason: "页面被重新加载，生成中断了" }) }; }
      emit("loaded", { restored: !!saved });
      return { restored: !!saved, phase: S.phase };
    },
    /* 清空并重来：还在跑的归类、生成立刻作废（序号加一，它们回来发现不是自己那一次就不再写状态）， busy 标记清掉 */
    reset() { runner.stop(); runner = createRunner(runnerOptions); listenRunner(runner); S = fresh(); docs = new Map(); runSeq++; groupSeq++; busy.group = false; emit("reset", {}); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get events() { return events; },
    whenIdle() { return runner.whenIdle(); },
  };
  return a;
}
