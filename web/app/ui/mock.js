/* 测试专用的模拟接口（04 的 P46、开发计划第 3 节第 7 条）。网址带 ?mock=1 才启用，平时不出现。
   这一断只用到「测试连接」：文字模型和看图模型各发一次很短的请求，哪一个失败就说明是哪一个（04 的 P41）。
   测试条上可以选这次的结果：正常、文字模型不能用、看图模型不能用、接口报错、调用次数超限、超时、网络断开。 */

import { createMockModel, OUTCOME } from "../core/model.js";

export function parseMock(search) {
  return new URLSearchParams(search || "").get("mock") === "1";
}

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
  else if (kind === "timeout") result.msg = "连接失败：连接超时。请检查网络，稍后再点「测试连接」。";
  else if (kind === "net") result.msg = "连接失败：网络断开。请检查网络，连上以后再点「测试连接」。";
  else if (kind === "rate_limit") result.msg = "连接失败：厂商限制了调用次数。请等几分钟再点「测试连接」。";
  else if (kind === "error") result.msg = "连接失败：接口报错。请稍后再点「测试连接」；一直不行就检查 Key 和模型。";
  else if (!chat.ok && !vision.ok) result.msg = "连接失败：文字模型和看图模型都不能用。请检查 Key，以及这两个模型有没有开通。";
  else if (!chat.ok) result.msg = "连接失败：文字模型不能用。请到厂商控制台看这个模型有没有开通，或者换一个模型。看图模型可以连接。";
  else result.msg = "连接失败：看图模型不能用。请到厂商控制台看这个模型有没有开通，或者换一个模型。文字模型可以连接。";
  return result;
}
