/* 测试专用的模拟接口（v0.7；04 的 P46、TB201、TB305、TB403、TB405、TB406）。网址带 ?mock=1 才启用。
   v0.3（第 2 步，2026-12-02）：「测试连接」的请求内容和中文说明搬到 core/connect.js，和真实厂商共用（请求形状一样、说明一样）。
   两部分：
   ①「测试连接」（第 1 步）：文字模型和看图模型各发一次很短的请求，哪一个失败就说明是哪一个（04 的 P41）。
     测试条上可以选这次的结果：正常、文字模型不能用、看图模型不能用、Key 无效、余额不足、接口报错、调用次数超限、超时、网络断开，
     各有一段中文说明和处理办法（04 的 4.2「出错时」、ER08 至 ER11、TB118）。
   ②测试条上的卡片场景设置（第 3 步，v0.2 加的）：全局场景、按篇设置（写法同网址的 mockFile，例如 N17:timeout,W05:refuse）、每次请求的延迟。
     改了立刻生效：模拟接口每次请求都重新读配置（mock-cards.js 的 createMockCardModel 读的是同一个对象）。
     重新请求的间隔、单次请求的超时在网址上设（mockRetryDelay、mockTimeout，单位秒），测试条只显示。
   v0.4（第 4 步，2026-12-02）：加「归类/缺口/选题 的场景」两个下拉框，按请求的种类设场景（cfg.byPhase）；网址写法 mockPhase=gap:timeout。 */

import { createMockModel, OUTCOME } from "../core/model.js";
import { buildTestRequests, describeTestResult, classifyTestResult } from "../core/connect.js";
import { parseMockScenarios, SCENARIOS } from "../core/mock-cards.js";

export function parseMock(search) {
  return new URLSearchParams(search || "").get("mock") === "1";
}

/* 网址上和模拟有关的数字参数：mockRetryDelay（三次重新请求的间隔，秒）、mockTimeout（单次请求的超时，秒）、mockConcurrency（同时处理几篇） */
export function parseMockNumbers(search) {
  const q = new URLSearchParams(String(search || ""));
  const num = k => { const v = Number(q.get(k)); return q.has(k) && Number.isFinite(v) && v > 0 ? v : null; };
  return { retryDelaySec: num("mockRetryDelay"), timeoutSec: num("mockTimeout"), concurrency: num("mockConcurrency") };
}

/* 把网址上的场景设置变成 createMockCardModel 的配置（页面一直用这一个对象，测试条改它的字段） */
/* v0.4（第 4 步）：网址上还可以按请求的种类设场景，写法 mockPhase=gap:timeout,topic:refuse（种类是 group、gap、topic） */
export function mockConfigFromSearch(search) {
  const r = parseMockScenarios(search);
  const q = new URLSearchParams(String(search || ""));
  const byPhase = {};
  for (const part of (q.get("mockPhase") || "").split(",")) {
    const t = part.trim();
    const i = t.lastIndexOf(":");
    if (i < 0) continue;
    const kind = t.slice(0, i).trim(), sc = t.slice(i + 1).trim();
    if (["group", "gap", "topic", "references", "outline", "draft"].includes(kind) && Object.values(SCENARIOS).includes(sc)) byPhase[kind] = sc;
  }
  return { scenario: r.global, byName: r.byName, byId: r.byId, delayMs: r.delayMs, byPhase };
}

/* 场景的中文名（测试条的下拉框和说明用） */
export const SCENARIO_LABELS = Object.freeze({
  [SCENARIOS.OK]: "正常", [SCENARIOS.TIMEOUT]: "超时", [SCENARIOS.ERROR]: "接口报错", [SCENARIOS.NETWORK]: "网络断开",
  [SCENARIOS.RATE_LIMIT]: "限流一次后正常", [SCENARIOS.QUOTA]: "调用次数超限", [SCENARIOS.REFUSE]: "拒答", [SCENARIOS.EMPTY]: "返回空的内容",
  [SCENARIOS.INVALID_FORMAT]: "格式读不出来", [SCENARIOS.INVALID_MISSING]: "缺了必填的项", [SCENARIOS.INVALID_PAGE]: "页码超出页数",
  [SCENARIOS.INVALID_LANGUAGE]: "概括是繁体中文", [SCENARIOS.INVALID_FABRICATED]: "摘录是编造的", [SCENARIOS.INVALID_REF]: "引用清单外的文献",
  [SCENARIOS.BAD_KEY]: "Key 无效", [SCENARIOS.NO_BALANCE]: "Key 余额不足", [SCENARIOS.ONE_VERIFIED]: "只 1 条能核实", [SCENARIOS.SUMMARY_BAD]: "汇总时改写摘录",
  [SCENARIOS.SUMMARY_TRUNCATED]: "汇总时照抄截短的摘录", [SCENARIOS.GAPS_EMPTY]: "缺口一条也没有", [SCENARIOS.TOPICS_FEW]: "只出 1 个候选选题", [SCENARIOS.IRRELEVANT]: "标一篇不相关",
  [SCENARIOS.OCR_PAGE_FAIL]: "OCR 第 2 页失败（模拟）", [SCENARIOS.OCR_BLANK]: "OCR 第 2 页空白（模拟）", [SCENARIOS.OCR_WHOLE_FAIL]: "OCR 整篇失败（模拟）", [SCENARIOS.OCR_TIMEOUT]: "OCR 第 2 页超时（模拟）", [SCENARIOS.OCR_MIXED]: "OCR 第 2 页空白、第 3 页失败（模拟）",
});

/* 一次「测试连接」（模拟接口）：返回 { ok, chat: {ok, kind}, vision: {ok, kind}, msg }。
   请求和真实模式的一样（core/connect.js 的 buildTestRequests），说明也一样（describeTestResult） */
export async function testConnection(kind) {
  const script = {
    "": [],
    chat: [OUTCOME.ERROR, OUTCOME.OK],
    vision: [OUTCOME.OK, OUTCOME.ERROR],
    error: { default: OUTCOME.ERROR },
    rate_limit: { default: OUTCOME.RATE_LIMIT },
    timeout: { default: OUTCOME.TIMEOUT },
    net: { default: OUTCOME.NETWORK },
    bad_key: { default: OUTCOME.BAD_KEY },
    no_balance: { default: OUTCOME.NO_BALANCE },
  }[kind] || [];
  const model = createMockModel({ script, model: "mock" });
  const reqs = buildTestRequests("deepseek");
  /* 超时：等 3 秒还没回来就算 */
  const withTimeout = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { kind: "timeout" })), 3000))]);
  const settle = async p => { try { const r = await withTimeout(p); return { ok: true, kind: r.outcome }; } catch (e) { return classifyTestResult({ ok: false, kind: e?.kind || "error", network: !!e?.network }); } };
  const [chat, vision] = await Promise.all([settle(model.chat(reqs.chat)), settle(model.vision(reqs.vision))]);
  const result = { ok: chat.ok && vision.ok, chat, vision, msg: describeTestResult({ chat, vision }) };
  return result;
}

/* ---------- 测试条上的卡片场景设置 ---------- */

const filesText = cfg => Object.entries(cfg.byName || {}).map(([k, v]) => k + ":" + v).concat(Object.entries(cfg.byId || {}).map(([k, v]) => "id:" + k + ":" + v)).join(",");
const PHASE_LABELS = { group: "归类", gap: "找缺口", topic: "出选题", references: "参考文献题录", outline: "出提纲", draft: "写初稿" };

export function describeMockConfig(cfg, numbers = {}) {
  const parts = [];
  parts.push("全局：" + (cfg.scenario ? (SCENARIO_LABELS[cfg.scenario] || cfg.scenario) : "正常"));
  const per = Object.entries(cfg.byName || {}).map(([k, v]) => k + "→" + (SCENARIO_LABELS[v] || v));
  if (per.length) parts.push("按篇：" + per.join("、"));
  const ph = Object.entries(cfg.byPhase || {}).map(([k, v]) => (PHASE_LABELS[k] || k) + "→" + (SCENARIO_LABELS[v] || v));
  if (ph.length) parts.push("按请求：" + ph.join("、"));
  parts.push("延迟：" + (cfg.delayMs ? cfg.delayMs + " 毫秒" : "不等"));
  if (numbers.retryDelaySec != null) parts.push("重新请求间隔 " + numbers.retryDelaySec + " 秒");
  if (numbers.timeoutSec != null) parts.push("单次超时 " + numbers.timeoutSec + " 秒");
  if (numbers.concurrency != null) parts.push("同时处理 " + numbers.concurrency + " 篇");
  return "现在的设置：" + parts.join("；");
}

/* 把测试条接上：ctx.mockScenarios 是模拟接口正在读的配置对象，改它的字段就生效 */
export function initMockBar(ctx) {
  if (!ctx.mock || !ctx.mockScenarios) return;
  const cfg = ctx.mockScenarios;
  const $ = id => document.getElementById(id);
  const scen = $("mockScenario"), file = $("mockFile"), delay = $("mockDelay"), note = $("mockNote");
  const numbers = ctx.mockNumbers || {};
  const show = () => { if (note) note.textContent = describeMockConfig(cfg, numbers); };
  if (scen) {
    scen.value = cfg.scenario && scen.querySelector('option[value="' + cfg.scenario + '"]') ? cfg.scenario : "";
    scen.addEventListener("change", () => { cfg.scenario = scen.value || ""; show(); });
  }
  if (file) {
    file.value = filesText(cfg);
    file.addEventListener("input", () => {
      const r = parseMockScenarios("mockFile=" + encodeURIComponent(file.value));
      cfg.byName = r.byName; cfg.byId = r.byId;
      const bad = file.value.split(",").map(s => s.trim()).filter(Boolean).filter(s => { const i = s.lastIndexOf(":"); return i < 0 || !Object.values(SCENARIOS).includes(s.slice(i + 1).trim()); });
      if (bad.length) ctx.frame.toast("这些写法不认识，没有用上：" + bad.join("、") + "（写法：N17:timeout，场景名见下拉框）", "warn");
      show();
    });
  }
  /* v0.4：归类、缺口、选题各自的场景（cfg.byPhase） */
  const phaseKind = $("mockPhaseKind"), phase = $("mockPhase");
  const setPhase = () => {
    const kind = phaseKind.value;
    cfg.byPhase = cfg.byPhase || {};
    if (phase.value) cfg.byPhase[kind] = phase.value; else delete cfg.byPhase[kind];
    show();
  };
  if (phaseKind && phase) {
    phaseKind.addEventListener("change", () => { phase.value = (cfg.byPhase || {})[phaseKind.value] || ""; });
    phase.addEventListener("change", setPhase);
  }
  if (delay) {
    delay.value = cfg.delayMs ? String(cfg.delayMs) : "";
    delay.addEventListener("input", () => { cfg.delayMs = Number(delay.value) || 0; show(); });
  }
  show();
  /* 浏览器刷新以后可能把输入框恢复成上一次的值（表单状态恢复），和网址上的设置对不上：页面显示出来时再按配置填一次 */
  window.addEventListener("pageshow", () => setTimeout(() => {
    if (scen) scen.value = cfg.scenario && scen.querySelector('option[value="' + cfg.scenario + '"]') ? cfg.scenario : "";
    if (file) file.value = filesText(cfg);
    if (delay) delay.value = cfg.delayMs ? String(cfg.delayMs) : "";
    show();
  }, 0));
}
