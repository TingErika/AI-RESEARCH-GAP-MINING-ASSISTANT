/* 统一的模型接口（开发计划第 3 节第 6、7 条）。整理卡片、归类、找缺口、出选题、写初稿、翻译、识别扫描件都走它。
   这一段只做接口和模拟实现，不接任何真实厂商（首版接哪家见 04 的 P1，第 2 步再定）。

   createModel(config) 返回 { chat(request), vision(request), provider, ... }
     chat(request)   文字模型；request = { messages: [{ role, content }], meta? }
     vision(request) 看图模型；request = { messages, images: [...], ... }
   成功时返回 { ok: true, content, usage: { inputTokens, outputTokens }, elapsedMs, model }
   失败时抛 ModelError，kind 是下面之一：
     timeout     超时（请求发出后一直没有返回）
     error       接口报错；网络断开也是 error，另带 network: true（04 的 ER11）
     rate_limit  厂商限流、调用次数超限（HTTP 429，04 的 ER10）
     bad_key     Key 无效（HTTP 401、403，04 的 ER08）；retryable 为 false，不重新请求
     no_balance  Key 余额不足（HTTP 402，04 的 ER09）；retryable 为 false
   「不合格的内容」「空结果」「拒答」不算接口错误：模拟接口照常返回内容，由调用方的 validate 判定（04 的 P10），
   模拟返回里带 outcome 字段，写明这一次按剧本给的是哪一种，方便测试核对。
   request.meta（docId、name、phase 等）是给模拟接口按篇选剧本用的，真实厂商的适配器不读它。
   要点卡片专用的模拟接口（能从请求里的文献文字真的摘录）在 mock-cards.js。 */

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

/* 统一入口。这一段只有 mock；真实厂商的分支等第 2 步选定以后再加。 */
export function createModel(config = {}) {
  const provider = config.provider || "mock";
  if (provider === "mock") return createMockModel(config);
  throw new Error("不支持的模型厂商：" + provider + "（首版接哪家还没定，见 04 的 P1）");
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
