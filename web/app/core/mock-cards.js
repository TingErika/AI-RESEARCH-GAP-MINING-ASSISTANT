/* 卡片、分析、OCR、题录与初稿的模拟接口（v0.6；TB120、TB201、TB305、TB405、TB406、P46）。只在 ?mock=1 使用，不发网络请求。
   和 model.js 的 createMockModel 同一套调用方式（chat(request) → { ok, content, usage, elapsedMs, model } 或抛 ModelError），
   不同的是：正常情况下返回的卡片，摘录真的取自这一篇文献在请求里读出的文字（每一页前面的【第 N 页】标记之后），页码也对，这样核实才过得去。

   场景（SCENARIOS）怎么选，按先后：
   ① 按篇：config.byId[docId] 或 config.byName[文件名或编号]（"N17" 能对上 "N17.pdf"、"N17 - xxx.pdf"，不会对上 "N170.pdf"）；
   ② 全局：config.scenario，写场景名，或者一个函数 (request) => 场景名；
   ③ 都没写：正常（ok）。
   网址上的写法（parseMockScenarios）：?mock=1&mockScenario=rate_limit&mockFile=N17:timeout,W05:refuse&mockDelay=200
   第二段的测试条按篇设置时，就是把 mockFile 的写法拼出来。

   场景一览：
     ok                正常：摘录取自请求里的文字
     timeout           一直不返回（由调度器按 180 秒超时处理）
     error             接口报错（HTTP 500）
     network           网络断开（ER11）
     rate_limit        这一篇的这一个阶段第一次 429，重新请求就正常
     quota             调用次数超限：每次都 429（ER10）
     refuse            拒答（P10 算不合格）
     empty             返回空的内容
     invalid-format    格式读不出来（不是 JSON）
     invalid-missing   缺了必填的项（只有 4 项）
     invalid-page      页码超出这篇文献的页数
     invalid-language  概括是繁体中文（该用简体中文却不是）
     invalid-fabricated 摘录是编造的，页码在范围内（P10 查不出，核实时标「未核实」）
     invalid-ref       引用了本次清单外的文献
     bad_key           Key 无效（HTTP 401，不重新请求）
     no_balance        Key 余额不足（HTTP 402，不重新请求）
     one-verified      只返回 1 条能核实的摘录（另 4 条是编造的），重新请求还是这样（ER48）
     summary-bad       分段汇总时改写了一条摘录（ER47）；只对汇总请求起作用，其它请求正常
     summary-truncated 分段汇总时照抄的是输入里截短到 200 字的摘录（W07 的缺陷：以前误判成不合格，v0.3 起算一致、用完整原文）
     gaps-empty        找缺口时一条也不返回（P15 ④ 的空结果）
     topics-few        出选题时只返回 1 个合格的候选（P18）
     irrelevant        归类时把最后一篇标成「不相关」（P25）
   归类、合并、找缺口、出选题这四类请求（phase 是 group、merge、gap、topic）：超时、报错、网络断开、限流、拒答、返回空、格式读不出来、缺项、
   编造引用、清单外的编号、繁体中文这些场景都照常起作用；正常返回的内容从输入来（mock-analysis.js）。
   场景还可以按请求种类设：config.byPhase = { gap: "timeout" }，按篇设置以后、全局以前生效（测试条的第二个下拉框）。
   v0.2（第二段）：rate_limit、invalid-fabricated、one-verified 在汇总那一次按汇总的规矩返回（以前会变成整张「文中未找到」）。 */

import { OUTCOME, ModelError } from "./model.js";
import { unmarkPages } from "./card-prompt.js";
import { CARD_ITEMS, NOT_FOUND, INVALID } from "./card-parse.js";
import { mockAnalysis, ANALYSIS_PHASES, EXTRA_SCENARIOS } from "./mock-analysis.js";
import { mockReferences } from "./mock-references.js";
import { mockOutline, mockDraft } from "./mock-draft.js";

export const SCENARIOS = Object.freeze({
  OK: "ok", TIMEOUT: "timeout", ERROR: "error", NETWORK: "network", RATE_LIMIT: "rate_limit", QUOTA: "quota",
  REFUSE: "refuse", EMPTY: "empty", INVALID_FORMAT: "invalid-format", INVALID_MISSING: "invalid-missing", INVALID_PAGE: "invalid-page",
  INVALID_LANGUAGE: "invalid-language", INVALID_FABRICATED: "invalid-fabricated", INVALID_REF: "invalid-ref",
  BAD_KEY: "bad_key", NO_BALANCE: "no_balance", ONE_VERIFIED: "one-verified", SUMMARY_BAD: "summary-bad", SUMMARY_TRUNCATED: "summary-truncated",
  OCR_PAGE_FAIL: "ocr-page-fail", OCR_BLANK: "ocr-blank", OCR_WHOLE_FAIL: "ocr-whole-fail", OCR_TIMEOUT: "ocr-timeout", OCR_MIXED: "ocr-mixed",
  DRAFT_Q_MISMATCH: "draft-q-mismatch", DRAFT_UNVERIFIED: "draft-unverified",
  ...EXTRA_SCENARIOS,
});
const ALL = new Set(Object.values(SCENARIOS));

/* ---------- 从网址里读场景 ---------- */
export function parseMockScenarios(search) {
  const q = new URLSearchParams(String(search || ""));
  const byName = {}, byId = {};
  for (const part of (q.get("mockFile") || "").split(",")) {
    const t = part.trim();
    if (!t) continue;
    const i = t.lastIndexOf(":");
    if (i < 0) continue;
    const key = t.slice(0, i).trim(), sc = t.slice(i + 1).trim();
    if (!key || !ALL.has(sc)) continue;
    if (key.startsWith("id:")) byId[key.slice(3)] = sc; else byName[key] = sc;
  }
  const g = q.get("mockScenario") || "";
  return { global: ALL.has(g) ? g : "", byName, byId, delayMs: Number(q.get("mockDelay")) || 0 };
}

/* "N17" 对得上 "N17.pdf"、"N17 - xxx.pdf"，对不上 "N170.pdf" */
export function nameMatches(name, key) {
  const n = String(name || "").toLowerCase(), k = String(key || "").toLowerCase();
  if (!k) return false;
  if (n === k) return true;
  return n.startsWith(k) && !/[a-z0-9]/.test(n[k.length] || "");
}

/* ---------- 正常的卡片：摘录真的取自请求里的文字 ---------- */

/* 从一页文字里挑一句：按句号、换行切开，取长度合适的那几旬里第 i 句 */
function pickSentence(text, i, max = 150) {
  const parts = String(text || "").split(/(?<=[。！？!?\.])|\n+/).map(s => s.replace(/\s+/g, " ").trim()).filter(s => s.length >= 12);
  if (!parts.length) return "";
  const good = parts.filter(s => s.length <= max);
  const pool = good.length ? good : parts;
  return pool[i % pool.length].slice(0, max);
}

/* 文献文字太短（不到 5 句能用的）时，有的项写「文中未找到」 */
function honestItems(pages, max = 150) {
  return CARD_ITEMS.map((name, i) => {
    if (!pages.length) return { item: name, text: "（模拟）文献里没有可读的文字", quote: NOT_FOUND, page: null };
    const p = pages[Math.min(pages.length - 1, Math.round(i * (pages.length - 1) / 4))];
    /* max 大于一句时（W07 的缺陷那种长摘录）：直接取这一页开头的 max 个字符 */
    const quote = max > 150 ? p.text.replace(/\s+/g, " ").trim().slice(0, max) : pickSentence(p.text, i, max);
    if (!quote) return { item: name, text: "（模拟）这一项文献里没有找到", quote: NOT_FOUND, page: null };
    return { item: name, text: "（模拟概括）" + name + "：" + "这一项是根据第 " + p.page + " 页的一句话概括的。", quote, page: p.page };
  });
}

/* 汇总：每一项只能从输入各段已给出的摘录里挑，页码照抄 */
function summaryItems(inputCards) {
  return CARD_ITEMS.map((name, i) => {
    const cands = inputCards.flatMap(c => (c.items || []).filter(it => it.item === name && it.quote !== NOT_FOUND && it.page != null));
    if (!cands.length) return { item: name, text: "（模拟汇总）各段都写「文中未找到」", quote: NOT_FOUND, page: null };
    const it = cands[i % cands.length];
    return { item: name, text: "（模拟汇总概括）" + name + "：从各段的摘录里挑了第 " + it.page + " 页的一条。", quote: it.quote, page: it.page };
  });
}

const TRAD_TEXT = ["（模擬）本文探討人工智慧對就業之影響", "（模擬）資料來自勞動力調查", "（模擬）採用追蹤資料迴歸分析", "（模擬）結果顯示暴露度較高的職業就業減少", "（模擬）作者提到資料期間較短，未來需要長期追蹤"];

const SUMMARY_MARK = "（JSON）：";
function parseSummaryInput(userContent) {
  const s = String(userContent || "");
  const i = s.indexOf(SUMMARY_MARK);
  if (i < 0) return [];
  try { const v = JSON.parse(s.slice(i + SUMMARY_MARK.length)); return Array.isArray(v) ? v : []; } catch { return []; }
}

function mockOcrText(page) {
  return Array.from({ length: 6 }, (_, i) => "（模拟 OCR）第 " + page + " 页第 " + (i + 1) + " 句：人工智能应用会改变工作任务、技能需求和就业结构，需要结合具体数据继续分析。").join("\n");
}

/* 按场景生成这一次的内容或错误。返回 { content, outcome } 或抛 ModelError */
function applyScenario(scenario, request, phase, state) {
  const key = request.meta?.docId + ":" + phase;
  const ocrPage = Number(request.meta?.page) || 0;
  const pages = phase === "card" ? unmarkPages(request.messages?.[1]?.content) : [];
  const pageCount = request.meta?.pageCount ?? null;
  const honest = JSON.stringify({ items: honestItems(pages) });
  const fail = (kind, info) => { throw new ModelError(kind, info); };
  /* 这一次请求正常时该返回什么：汇总按汇总的规矩（只从输入的摘录里挑）、翻译按句数、其余按请求里的页文字 */
  const normal = () => {
    if (phase === "ocr") return JSON.stringify({ text: mockOcrText(ocrPage) });
    if (phase === "references") return mockReferences(request);
    if (phase === "outline") return mockOutline(request, scenario);
    if (phase === "draft") return mockDraft(request, scenario);
    if (phase === "summary") return JSON.stringify({ items: summaryItems(parseSummaryInput(request.messages?.[1]?.content)) });
    if (phase === "translate") {
      let n = 0;
      try { n = JSON.parse(request.messages?.[1]?.content).length; } catch { n = 0; }
      return JSON.stringify({ translations: Array.from({ length: n }, (_, i) => "（模拟翻译）这是第 " + (i + 1) + " 句英文摘录的中文翻译。") });
    }
    if (phase === "card" && scenario === SCENARIOS.SUMMARY_TRUNCATED) return JSON.stringify({ items: honestItems(pages, 400) });
    if (ANALYSIS_PHASES.has(phase)) return mockAnalysis(phase, request, scenario);
    return honest;
  };
  if (phase === "ocr") {
    if (scenario === SCENARIOS.OCR_TIMEOUT && ocrPage === 2) return new Promise(() => {});
    if (scenario === SCENARIOS.OCR_PAGE_FAIL && ocrPage === 2) fail(OUTCOME.ERROR, { status: 500, message: "模拟 OCR 单页报错" });
    if (scenario === SCENARIOS.OCR_WHOLE_FAIL && ocrPage <= 5) fail(OUTCOME.ERROR, { status: 500, message: "模拟 OCR 整篇失败场景" });
    if (scenario === SCENARIOS.OCR_MIXED && ocrPage === 3) fail(OUTCOME.ERROR, { status: 500, message: "模拟 OCR 单页报错" });
    if ((scenario === SCENARIOS.OCR_BLANK || scenario === SCENARIOS.OCR_MIXED) && ocrPage === 2) return { content: JSON.stringify({ text: "" }), outcome: OUTCOME.OK };
  } else if (String(scenario).startsWith("ocr-")) return { content: normal(), outcome: OUTCOME.OK };
  if (["outline", "draft"].includes(phase) && [SCENARIOS.INVALID_REF, SCENARIOS.INVALID_MISSING].includes(scenario)) return { content: normal(), outcome: OUTCOME.INVALID };
  switch (scenario) {
    case SCENARIOS.TIMEOUT: return new Promise(() => {});
    case SCENARIOS.ERROR: fail(OUTCOME.ERROR, { status: 500, message: "模拟接口报错（HTTP 500）" });
    case SCENARIOS.NETWORK: fail(OUTCOME.ERROR, { network: true, message: "网络断开（模拟）" });
    case SCENARIOS.RATE_LIMIT:
      if (!state.rateLimited.has(key)) { state.rateLimited.add(key); fail(OUTCOME.RATE_LIMIT, { status: 429, message: "厂商限制了调用次数（HTTP 429，模拟）" }); }
      return { content: normal(), outcome: OUTCOME.OK };
    case SCENARIOS.QUOTA: fail(OUTCOME.RATE_LIMIT, { status: 429, message: "调用次数超限（HTTP 429，模拟）" });
    case SCENARIOS.BAD_KEY: fail(OUTCOME.BAD_KEY, { status: 401, retryable: false, message: "Key 无效（模拟，HTTP 401）" });
    case SCENARIOS.NO_BALANCE: fail(OUTCOME.NO_BALANCE, { status: 402, retryable: false, message: "Key 余额不足（模拟，HTTP 402）" });
    case SCENARIOS.REFUSE: return { content: "抱歉，我不能帮助你整理这篇文献。", outcome: OUTCOME.REFUSE };
    case SCENARIOS.EMPTY: return { content: "", outcome: OUTCOME.EMPTY };
    default: break;
  }
  if (ANALYSIS_PHASES.has(phase) && [SCENARIOS.INVALID_REF, SCENARIOS.INVALID_MISSING, SCENARIOS.INVALID_PAGE, SCENARIOS.INVALID_LANGUAGE, SCENARIOS.INVALID_FABRICATED, SCENARIOS.ONE_VERIFIED].includes(scenario)) return { content: normal(), outcome: OUTCOME.INVALID };
  if (scenario === SCENARIOS.INVALID_FORMAT) return { content: "以下是这篇文献的要点卡片：\n1. 研究问题：人工智能对就业的影响。\n2. 数据：……（不是 JSON）", outcome: OUTCOME.INVALID };
  if (scenario === SCENARIOS.INVALID_REF) {
    const items = honestItems(pages).map((it, i) => ({ ...it, ref: i === 0 ? "W99 清单外的文献.pdf" : request.meta?.name }));
    return { content: JSON.stringify({ items }), outcome: OUTCOME.INVALID };
  }
  if (scenario === SCENARIOS.INVALID_MISSING) return { content: JSON.stringify({ items: honestItems(pages).slice(0, 4) }), outcome: OUTCOME.INVALID };
  if (scenario === SCENARIOS.INVALID_PAGE) {
    const items = honestItems(pages).map(it => (it.page == null ? it : { ...it, page: (pageCount || 10) + 100 }));
    return { content: JSON.stringify({ items }), outcome: OUTCOME.INVALID };
  }
  if (scenario === SCENARIOS.INVALID_LANGUAGE) {
    const items = honestItems(pages).map((it, i) => ({ ...it, text: TRAD_TEXT[i] }));
    return { content: JSON.stringify({ items }), outcome: OUTCOME.INVALID };
  }
  /* 编造的摘录、只 1 条能核实：只改各段的卡片；汇总那一次按汇总的规矩从各段的摘录里挑（v0.2 改：以前汇总时会变成整张「文中未找到」） */
  if (scenario === SCENARIOS.INVALID_FABRICATED || scenario === SCENARIOS.ONE_VERIFIED) {
    if (phase === "summary") return { content: normal(), outcome: OUTCOME.OK };
    const items = honestItems(pages).map((it, i) => {
      if (it.page == null || (scenario === SCENARIOS.ONE_VERIFIED && i === 0)) return it;
      return { ...it, quote: "这句话在原文里并不存在（模拟编造的摘录 " + (i + 1) + "）。" };
    });
    return { content: JSON.stringify({ items }), outcome: OUTCOME.INVALID };
  }
  if (phase === "summary" && scenario === SCENARIOS.SUMMARY_TRUNCATED) {
    /* 照抄输入里截短的摘录（输入本来就是截到 200 字的），程序要把它算成一致 */
    let items = summaryItems(parseSummaryInput(request.messages?.[1]?.content));
    items = items.map(it => (it.page != null ? { ...it, quote: String(it.quote).slice(0, 200) } : it));
    return { content: JSON.stringify({ items }), outcome: OUTCOME.OK };
  }
  if (phase === "summary" && scenario === SCENARIOS.SUMMARY_BAD) {
    let items = summaryItems(parseSummaryInput(request.messages?.[1]?.content));
    if (items.some(it => it.page != null)) items = items.map((it, i) => (i === 0 && it.page != null ? { ...it, quote: it.quote + "（汇总时被改写了）" } : it));
    return { content: JSON.stringify({ items }), outcome: OUTCOME.OK };
  }
  return { content: normal(), outcome: OUTCOME.OK };
}

function resolveScenario(config, request) {
  const meta = request.meta || {};
  const name = meta.name || "";
  const byName = config.byName || {};
  const hit = Object.keys(byName).find(k => nameMatches(name, k));
  if (hit) return byName[hit];
  if (meta.docId && config.byId && config.byId[meta.docId]) return config.byId[meta.docId];
  /* 按请求的种类设（归类、缺口、选题各自的场景） */
  if (config.byPhase && meta.phase && meta.phase !== "card" && config.byPhase[meta.phase] && ALL.has(config.byPhase[meta.phase])) return config.byPhase[meta.phase];
  const g = config.scenario;
  if (typeof g === "function") { const r = g(request); if (ALL.has(r)) return r; }
  else if (ALL.has(g)) return g;
  return SCENARIOS.OK;
}

const contentToText = c => (typeof c === "string" ? c : Array.isArray(c) ? c.map(p => (typeof p === "string" ? p : p?.text || "")).join("") : String(c ?? ""));

/* createMockCardModel(config)：
   scenario / byName / byId   场景（见上）
   delayMs、sleep、now、estimateTokens、model   同 createMockModel
   返回 { provider: "mock", model, chat, vision, calls }；calls 每次调用记一笔 { n, phase, docId, name, scenario, outcome, request, at } */
export function createMockCardModel(config = {}) {
  const sleep = config.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const now = config.now || (() => performance.now());
  const estimate = config.estimateTokens || (text => text.length);
  const calls = [];
  const state = { rateLimited: new Set() };

  async function call(kind, request) {
    const n = calls.length + 1;
    const phase = request?.meta?.phase || (kind === "vision" ? "vision" : "card");
    const scenario = resolveScenario(config, request);
    let inputTokens = 0;
    for (const m of request?.messages || []) inputTokens += estimate(contentToText(m?.content));
    if (Array.isArray(request?.images)) inputTokens += phase === "ocr" ? request.images.length * 1500 : estimate(request.images.map(x => (typeof x === "string" ? x : JSON.stringify(x))).join(""));
    const rec = { n, kind, phase, docId: request?.meta?.docId ?? null, name: request?.meta?.name ?? "", scenario, outcome: null, request, at: now() };
    calls.push(rec);
    const t0 = now();
    if (config.delayMs) await sleep(config.delayMs);
    const elapsedMs = Math.max(0, now() - t0);
    let r;
    try { r = await applyScenario(scenario, request || {}, phase, state); }
    catch (e) { rec.outcome = e?.kind || "error"; rec.error = e; throw e; }
    rec.outcome = r.outcome;
    return { ok: true, content: r.content, outcome: r.outcome, scenario, usage: { inputTokens, outputTokens: estimate(r.content) }, elapsedMs, model: config.model || "mock-cards" };
  }

  return { provider: "mock", model: config.model || "mock-cards", chat: request => call("chat", request), vision: request => call("vision", request), calls };
}

/* 不合格原因的中文（和 card-parse.js 的 INVALID 一致，方便测试对照） */
export { INVALID, NOT_FOUND, CARD_ITEMS };
