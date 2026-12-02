/* 统一的模型接口（开发计划第 3 节第 6、7 条）。整理卡片、归类、找缺口、出选题、写初稿、翻译、识别扫描件都走它。
   模拟实现在这一段和 mock-cards.js；真实厂商（v0.3 起接 DeepSeek 官方，第 2 步）按 vendors.js 的配置发请求，也在这一段。

   createModel(config) 返回 { chat(request), vision(request), provider, ... }
     chat(request)   文字模型；request = { messages: [{ role, content }], meta? }
     vision(request) 看图模型；request = { messages, images: [...], ... }
   成功时返回 { ok: true, content, usage: { inputTokens, outputTokens, cacheHitTokens? }, elapsedMs, model }
   失败时抛 ModelError，kind 是下面之一：
     timeout     超时（请求发出后一直没有返回）
     error       接口报错；网络断开也是 error，另带 network: true（04 的 ER11）
     rate_limit  厂商限流、调用次数超限（HTTP 429，04 的 ER10）
     bad_key     Key 无效（HTTP 401、403，04 的 ER08）；retryable 为 false，不重新请求
     no_balance  Key 余额不足（HTTP 402，04 的 ER09）；retryable 为 false
   「不合格的内容」「空结果」「拒答」不算接口错误：模拟接口照常返回内容，由调用方的 validate 判定（04 的 P10），
   模拟返回里带 outcome 字段，写明这一次按剧本给的是哪一种，方便测试核对。
   request.meta（docId、name、phase 等）是给模拟接口按篇选剧本用的；真实厂商的适配器只读 meta.phase（决定关不关思考、要不要 JSON）。
   要点卡片专用的模拟接口（能从请求里的文献文字真的摘录）在 mock-cards.js。

   真实厂商（v0.3）：createModel({ provider: "deepseek", apiKey, model, fetchImpl?, timeoutMs? })
     apiKey、model 可以是字符串，也可以是函数（每次请求时再取，这样停止后改了 Key 或模型不用重建对象）。
     请求形状和模拟接口收到的一样：{ messages, meta, images?, thinking?, json? }
       thinking  true 开、false 关；不写时按 phase 查厂商配置的 thinkingOffPhases，再不在里面就不传这个参数（用厂商的默认：思考模式开）
       json      要不要 JSON 输出（response_format = json_object）；不写时按 phase 查厂商配置的 jsonPhases
       images    看图请求的图片（data URL 数组），适配器把它们变成 OpenAI 格式的 image_url 块，接在最后一条 user 消息后面；
                 messages 的 content 里已经写好 image_url 块的照原样发
     单次请求超过 timeoutMs（默认 180 秒）按 timeout；request.signal 被取消也按 timeout。
     Key 只放在请求头里，不出现在报错信息里：接口返回的说明文字里要是带着 Key，会被换成 ***。 */

import { getVendor, visionModelOf } from "./vendors.js";

export const OUTCOME = Object.freeze({
  OK: "ok",
  TIMEOUT: "timeout",
  ERROR: "error",
  NETWORK: "network",
  RATE_LIMIT: "rate_limit",
  BAD_KEY: "bad_key",
  NO_BALANCE: "no_balance",
  INVALID: "invalid",
  REFUSE: "refuse",
  EMPTY: "empty",
});

export class ModelError extends Error {
  constructor(kind, info = {}) {
    super(info.message || kind, info.cause !== undefined ? { cause: info.cause } : undefined);
    this.name = "ModelError";
    this.kind = kind;
    this.status = info.status ?? null;
    this.retryable = info.retryable !== false;
    this.network = !!info.network;         /* 网络断开（没发出请求或没收到回应） */
    this.reason = info.reason || null;     /* 不合格的具体原因 */
  }
}
export function isModelError(e) {
  return !!e && e.name === "ModelError";
}

/* 统一入口：mock 是模拟实现；deepseek 等真实厂商按 vendors.js 的配置（createVendorModel） */
export function createModel(config = {}) {
  const provider = config.provider || "mock";
  if (provider === "mock") return createMockModel(config);
  if (getVendor(provider)) return createVendorModel(config);
  throw new Error("不支持的模型厂商：" + provider);
}

/* ---------- 真实厂商（OpenAI 格式的对话接口；现在只有 DeepSeek 官方） ---------- */

/* 把请求变成接口要的 JSON（纯函数，测试用假的 fetch 核对的就是它）：
   { url, headers, body }。headers 里有 Authorization；返回值里带着 Key，不要写进日志。 */
export function buildVendorRequest(vendorId, config, request, kind = "chat") {
  const v = getVendor(vendorId);
  if (!v || !v.selectable) throw new Error("厂商不可用：" + vendorId);
  const key = String(typeof config.apiKey === "function" ? config.apiKey() : (config.apiKey || "")).trim();
  if (!key) throw new ModelError(OUTCOME.BAD_KEY, { retryable: false, message: "还没有填 Key" });
  const textModel = typeof config.model === "function" ? config.model() : config.model;
  const model = kind === "vision" ? (request.visionModel || visionModelOf(vendorId)) : textModel;
  const phase = request?.meta?.phase || "";
  const thinking = typeof request?.thinking === "boolean" ? request.thinking : (v.thinkingOffPhases || []).includes(phase) ? false : null;
  const json = typeof request?.json === "boolean" ? request.json : (v.jsonPhases || []).includes(phase);
  const messages = (request?.messages || []).map(m => ({ ...m }));
  if (kind === "vision" && Array.isArray(request?.images) && request.images.length) {
    const last = [...messages].reverse().find(m => m.role === "user");
    const target = last || messages[messages.length - 1];
    if (target) {
      const text = typeof target.content === "string" ? [{ type: "text", text: target.content }] : Array.isArray(target.content) ? target.content.slice() : [];
      target.content = [...text, ...request.images.map(url => ({ type: "image_url", image_url: { url } }))];
    }
  }
  const body = { model, messages, stream: false };
  if (thinking !== null) body.thinking = { type: thinking ? "enabled" : "disabled" };
  if (json) body.response_format = { type: "json_object" };
  return {
    url: (config.baseUrl || v.baseUrl) + v.chatPath,
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify(body),
  };
}

/* 把接口的返回变成统一的结果。data 是解析好的 JSON */
export function parseVendorResponse(data, startedMs, nowMs) {
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  const u = data?.usage || {};
  const out = {
    ok: true,
    content: typeof content === "string" ? content : (content == null ? "" : String(content)),
    usage: { inputTokens: Number(u.prompt_tokens) || 0, outputTokens: Number(u.completion_tokens) || 0 },
    elapsedMs: Math.max(0, nowMs - startedMs),
    model: data?.model || "",
  };
  if (u.prompt_cache_hit_tokens != null) out.usage.cacheHitTokens = Number(u.prompt_cache_hit_tokens) || 0;
  return out;
}

/* 按状态码和返回内容判断是哪一种错（04 的 ER08 至 ER11） */
export function classifyVendorError(status, data) {
  const apiMessage = String(data?.error?.message || data?.message || "");
  if (status === 401 || status === 403) return { kind: OUTCOME.BAD_KEY, retryable: false, message: "Key 无效（HTTP " + status + "）" };
  if (status === 402) return { kind: OUTCOME.NO_BALANCE, retryable: false, message: "Key 余额不足（HTTP 402）" };
  if (status === 429) return { kind: OUTCOME.RATE_LIMIT, message: "厂商限制了调用次数（HTTP 429）" };
  return { kind: OUTCOME.ERROR, message: "接口报错（HTTP " + status + (apiMessage ? "）：" + apiMessage.slice(0, 200) : "）") };
}

const redact = (text, key) => (key && String(text).includes(key) ? String(text).split(key).join("***") : String(text));

export function createVendorModel(config = {}) {
  const vendorId = config.provider;
  const v = getVendor(vendorId);
  if (!v || !v.selectable) throw new Error("厂商不可用：" + vendorId);
  const fetchImpl = config.fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  if (!fetchImpl) throw new Error("这个环境没有 fetch，发不了真实请求");
  const timeoutMs = config.timeoutMs ?? 180 * 1000;
  const now = config.now || (() => performance.now());
  const calls = [];
  const textModel = () => (typeof config.model === "function" ? config.model() : config.model) || v.defaultTextModel;

  async function call(kind, request) {
    const key = String(typeof config.apiKey === "function" ? config.apiKey() : (config.apiKey || "")).trim();
    const prepared = buildVendorRequest(vendorId, { ...config, model: textModel() }, request, kind);
    calls.push({ n: calls.length + 1, kind, phase: request?.meta?.phase || "", model: JSON.parse(prepared.body).model, at: now() });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const signal = request?.signal && typeof AbortSignal !== "undefined" && AbortSignal.any ? AbortSignal.any([ac.signal, request.signal]) : ac.signal;
    const t0 = now();
    let res;
    try {
      res = await fetchImpl(prepared.url, { method: "POST", headers: prepared.headers, body: prepared.body, signal });
    } catch (e) {
      clearTimeout(timer);
      if (ac.signal.aborted || e?.name === "AbortError" || request?.signal?.aborted) throw new ModelError(OUTCOME.TIMEOUT, { message: "超过 " + Math.round(timeoutMs / 1000) + " 秒没有返回" });
      throw new ModelError(OUTCOME.ERROR, { network: true, message: "网络断开：" + redact(e?.message || e, key) });
    }
    clearTimeout(timer);
    let data = null, raw = "";
    try { raw = await res.text(); data = raw ? JSON.parse(raw) : null; } catch { data = null; }
    if (!res.ok) {
      const info = classifyVendorError(res.status, data);
      /* 返回的不是 JSON 时，只记状态码，不把原文带出来（防止里面带着 Key） */
      throw new ModelError(info.kind, { ...info, status: res.status, message: redact(info.message, key) });
    }
    if (!data || !Array.isArray(data.choices)) throw new ModelError(OUTCOME.ERROR, { status: res.status, message: "接口返回的内容读不懂" });
    return parseVendorResponse(data, t0, now());
  }

  return {
    provider: vendorId,
    vendorId,
    get model() { return textModel(); },
    chat: request => call("chat", request),
    vision: request => call("vision", request),
    calls,
  };
}

/* 查模型列表（GET /models），返回模型 id 的数组。验证脚本用；页面不用 */
export async function listVendorModels(vendorId, { apiKey, fetchImpl, timeoutMs = 60 * 1000 } = {}) {
  const v = getVendor(vendorId);
  const key = String(typeof apiKey === "function" ? apiKey() : (apiKey || "")).trim();
  if (!key) throw new ModelError(OUTCOME.BAD_KEY, { retryable: false, message: "还没有放 Key" });
  const f = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  if (!f) throw new Error("这个环境没有 fetch");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await f((v.baseUrl) + v.modelsPath, { method: "GET", headers: { Authorization: "Bearer " + key }, signal: ac.signal });
  } catch (e) {
    clearTimeout(timer);
    if (ac.signal.aborted || e?.name === "AbortError") throw new ModelError(OUTCOME.TIMEOUT, { message: "查模型列表超时" });
    throw new ModelError(OUTCOME.ERROR, { network: true, message: "网络断开：" + redact(e?.message || e, key) });
  }
  clearTimeout(timer);
  let data = null;
  try { data = JSON.parse(await res.text()); } catch { data = null; }
  if (!res.ok) {
    const info = classifyVendorError(res.status, data);
    throw new ModelError(info.kind, { ...info, status: res.status, message: redact(info.message, key) });
  }
  return (data?.data || []).map(m => m.id).filter(Boolean);
}

/* 剧本的写法：
   - 数组：第 n 项是第 n 次调用（chat 和 vision 合着数）的结果；超出数组的调用都正常返回。
   - 对象：{ default: 默认结果, at: { 第几次: 结果 } }
   - 不写：全部正常返回。 */
function normalizeScript(script) {
  if (Array.isArray(script)) return n => script[n - 1] || OUTCOME.OK;
  if (script && typeof script === "object") {
    const def = script.default || OUTCOME.OK;
    return n => (script.at && script.at[n]) || def;
  }
  return () => OUTCOME.OK;
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(p => (typeof p === "string" ? p : p?.text || "")).join("");
  return content == null ? "" : String(content);
}

/* 模拟实现。config：
   script          剧本（见上）
   content         正常时返回的内容（默认 "模拟结果"）
   invalidContent  不合格时返回的内容（默认 "{}"，像缺了必填项）
   refuseContent   拒答时返回的内容（默认一句「抱歉，我不能帮助你整理这篇文献。」）
   errorStatus     报错时的状态码（默认 500）
   delayMs         每次调用等多少毫秒再返回（默认 0）
   sleep           等待的函数，可注入（默认 setTimeout）
   now             计时函数，可注入（默认 performance.now）
   estimateTokens  估 token 的函数（默认 1 个字符算 1 个 token）
   model           模型名（默认 "mock"）
   返回的对象多一个 calls：每次调用的记录 [{ n, kind, outcome, request, at }]，给测试核对。 */
export function createMockModel(config = {}) {
  const pick = normalizeScript(config.script);
  const sleep = config.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const now = config.now || (() => performance.now());
  const estimate = config.estimateTokens || (text => text.length);
  const calls = [];

  async function call(kind, request) {
    const n = calls.length + 1;
    const outcome = pick(n, kind, request);
    const messages = Array.isArray(request?.messages) ? request.messages : [];
    let inputTokens = 0;
    for (const m of messages) inputTokens += estimate(contentToText(m?.content));
    if (Array.isArray(request?.images)) inputTokens += estimate(request.images.map(x => (typeof x === "string" ? x : JSON.stringify(x))).join(""));
    calls.push({ n, kind, outcome, request, at: now() });
    if (outcome === OUTCOME.TIMEOUT) {
      /* 一直不返回，由调度器按超时处理 */
      return new Promise(() => {});
    }
    const t0 = now();
    if (config.delayMs) await sleep(config.delayMs);
    const elapsedMs = Math.max(0, now() - t0);
    if (outcome === OUTCOME.ERROR) {
      throw new ModelError(OUTCOME.ERROR, { status: config.errorStatus ?? 500, message: "模拟接口报错（HTTP " + (config.errorStatus ?? 500) + "）" });
    }
    if (outcome === OUTCOME.NETWORK) {
      throw new ModelError(OUTCOME.ERROR, { network: true, message: "网络断开（模拟）" });
    }
    if (outcome === OUTCOME.RATE_LIMIT) {
      throw new ModelError(OUTCOME.RATE_LIMIT, { status: 429, message: "厂商限制了调用次数（HTTP 429）" });
    }
    if (outcome === OUTCOME.BAD_KEY) {
      throw new ModelError(OUTCOME.BAD_KEY, { status: 401, retryable: false, message: "Key 无效（模拟，HTTP 401）" });
    }
    if (outcome === OUTCOME.NO_BALANCE) {
      throw new ModelError(OUTCOME.NO_BALANCE, { status: 402, retryable: false, message: "Key 余额不足（模拟，HTTP 402）" });
    }
    const content =
      outcome === OUTCOME.INVALID ? (config.invalidContent ?? "{}") :
      outcome === OUTCOME.EMPTY ? "" :
      outcome === OUTCOME.REFUSE ? (config.refuseContent ?? "抱歉，我不能帮助你整理这篇文献。") :
      (config.content ?? "模拟结果");
    return {
      ok: true,
      content,
      outcome,
      usage: { inputTokens, outputTokens: estimate(content) },
      elapsedMs,
      model: config.model || "mock",
    };
  }

  return {
    provider: "mock",
    model: config.model || "mock",
    chat: request => call("chat", request),
    vision: request => call("vision", request),
    calls,
  };
}
