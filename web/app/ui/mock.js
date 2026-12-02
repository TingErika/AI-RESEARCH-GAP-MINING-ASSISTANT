/* 测试专用的模拟接口（04 的 P46、开发计划第 3 节第 7 条）。网址带 ?mock=1 才启用，平时不出现。
   两部分：
   ①「测试连接」（第 1 步）：文字模型和看图模型各发一次很短的请求，哪一个失败就说明是哪一个（04 的 P41）。
     测试条上可以选这次的结果：正常、文字模型不能用、看图模型不能用、Key 无效、余额不足、接口报错、调用次数超限、超时、网络断开，
     各有一段中文说明和处理办法（04 的 4.2「出错时」、ER08 至 ER11、TB118）。
   ②测试条上的卡片场景设置（第 3 步，v0.2 加的）：全局场景、按篇设置（写法同网址的 mockFile，例如 N17:timeout,W05:refuse）、每次请求的延迟。
     改了立刻生效：模拟接口每次请求都重新读配置（mock-cards.js 的 createMockCardModel 读的是同一个对象）。
     重新请求的间隔、单次请求的超时在网址上设（mockRetryDelay、mockTimeout，单位秒），测试条只显示。 */

import { createMockModel, OUTCOME } from "../core/model.js";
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
export function mockConfigFromSearch(search) {
  const r = parseMockScenarios(search);
  return { scenario: r.global, byName: r.byName, byId: r.byId, delayMs: r.delayMs };
}

/* 场景的中文名（测试条的下拉框和说明用） */
export const SCENARIO_LABELS = Object.freeze({
  [SCENARIOS.OK]: "正常", [SCENARIOS.TIMEOUT]: "超时", [SCENARIOS.ERROR]: "接口报错", [SCENARIOS.NETWORK]: "网络断开",
  [SCENARIOS.RATE_LIMIT]: "限流一次后正常", [SCENARIOS.QUOTA]: "调用次数超限", [SCENARIOS.REFUSE]: "拒答", [SCENARIOS.EMPTY]: "返回空的内容",
  [SCENARIOS.INVALID_FORMAT]: "格式读不出来", [SCENARIOS.INVALID_MISSING]: "缺了必填的项", [SCENARIOS.INVALID_PAGE]: "页码超出页数",
  [SCENARIOS.INVALID_LANGUAGE]: "概括是繁体中文", [SCENARIOS.INVALID_FABRICATED]: "摘录是编造的", [SCENARIOS.INVALID_REF]: "引用清单外的文献",
  [SCENARIOS.BAD_KEY]: "Key 无效", [SCENARIOS.NO_BALANCE]: "Key 余额不足", [SCENARIOS.ONE_VERIFIED]: "只 1 条能核实", [SCENARIOS.SUMMARY_BAD]: "汇总时改写摘录",
});

/* 一次「测试连接」：返回 { ok, chat: {ok, kind}, vision: {ok, kind}, msg } */
export async function testConnection(kind) {
  const script = {
    "": [],
    chat: [OUTCOME.ERROR, OUTCOME.OK],
    vision: [OUTCOME.OK, OUTCOME.ERROR],
    error: { default: OUTCOME.ERROR },
    rate_limit: { default: OUTCOME.RATE_LIMIT },
    timeout: { default: OUTCOME.TIMEOUT },
    net: { default: OUTCOME.ERROR },
    bad_key: { default: OUTCOME.BAD_KEY },
    no_balance: { default: OUTCOME.NO_BALANCE },
  }[kind] || [];
  const model = createMockModel({
    script,
    errorMessage: kind === "net" ? "网络断开（模拟）" : "接口报错（模拟，HTTP 500）",
    model: "mock",
  });
  const req = { messages: [{ role: "user", content: "ping" }] };
  /* 超时：等 3 秒还没回来就算 */
  const withTimeout = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { kind: "timeout" })), 3000))]);
  const settle = async p => { try { const r = await withTimeout(p); return { ok: true, kind: r.outcome }; } catch (e) { return { ok: false, kind: e?.kind || "error" }; } };
  const [chat, vision] = await Promise.all([settle(model.chat(req)), settle(model.vision({ ...req, images: ["data:image/png;base64,iVBORw0KGgo="] }))]);
  const result = { ok: chat.ok && vision.ok, chat, vision, msg: "" };
  if (result.ok) result.msg = "连接成功：文字模型、看图模型都能连接。";
  else if (kind === "bad_key" || (!chat.ok && chat.kind === "bad_key")) result.msg = "连接失败：Key 无效，Key 不对。请检查是不是复制完整了、有没有多出空格；改 Key 后再试。";
  else if (kind === "no_balance" || (!chat.ok && chat.kind === "no_balance")) result.msg = "连接失败：Key 的余额不足。请到厂商的充值页充值，充完再点「测试连接」。已完成的文献都会保留。";
  else if (kind === "timeout") result.msg = "连接失败：连接超时。请检查网络，稍后再点「测试连接」。";
  else if (kind === "net") result.msg = "连接失败：网络断开。请检查网络，连上以后再点「测试连接」。";
  else if (kind === "rate_limit") result.msg = "连接失败：厂商限制了调用次数。请等几分钟再点「测试连接」，不用手动重新请求。";
  else if (kind === "error") result.msg = "连接失败：接口报错。请稍后再点「测试连接」；一直不行就检查 Key 和模型。";
  else if (!chat.ok && !vision.ok) result.msg = "连接失败：文字模型和看图模型都不能用。请检查 Key，以及这两个模型有没有开通。";
  else if (!chat.ok) result.msg = "连接失败：文字模型不能用，所选模型不能用。请到厂商控制台看这个模型有没有开通，或者换一个模型。看图模型可以连接。";
  else result.msg = "连接失败：看图模型不能用，所选模型不能用。请到厂商控制台看这个模型有没有开通，或者换一个模型。文字模型可以连接。";
  return result;
}

/* ---------- 测试条上的卡片场景设置 ---------- */

const filesText = cfg => Object.entries(cfg.byName || {}).map(([k, v]) => k + ":" + v).concat(Object.entries(cfg.byId || {}).map(([k, v]) => "id:" + k + ":" + v)).join(",");

export function describeMockConfig(cfg, numbers = {}) {
  const parts = [];
  parts.push("全局：" + (cfg.scenario ? (SCENARIO_LABELS[cfg.scenario] || cfg.scenario) : "正常"));
  const per = Object.entries(cfg.byName || {}).map(([k, v]) => k + "→" + (SCENARIO_LABELS[v] || v));
  if (per.length) parts.push("按篇：" + per.join("、"));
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
