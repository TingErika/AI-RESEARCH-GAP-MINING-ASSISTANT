/* 「测试连接」（04 的 TB101、P41、P45；第 5 节 ER08 至 ER11）：同时测文字模型和看图模型，哪一个不通就说明是哪一个。
   v0.1（第 2 步）：把请求的内容和结果的中文说明从 ui/mock.js 搬到这里，让模拟接口和真实接口收到一样的请求、给出一样的说明。
   纯函数，不依赖浏览器和 fetch。

   buildTestRequests(vendorId, textModel)  → { chat, vision }  两个请求，形状和整理卡片时发给模型接口的一样（messages、meta、thinking、images）
   describeTestResult({ chat, vision }, { chatModel, visionModel })  → 中文说明。chat、vision 各是 { ok: true } 或 { ok: false, kind }
     kind：bad_key、no_balance、rate_limit、timeout、error（network: true 表示网络断开）、其它算所选模型不能用 */

import { getVendor, visionModelOf } from "./vendors.js";

/* 一张 1×1 像素的测试图（PNG 的 data URL），尽量少花钱。看图模型（deepseek-flash）接受 JPEG、PNG、GIF、WebP 的 data URL */
export const TINY_TEST_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export const TEST_CHAT_TEXT = "请只回复两个字：收到";
export const TEST_VISION_TEXT = "这是一张测试图。请用一句话说它是什么颜色，不要别的文字。";

export function buildTestRequests(vendorId, textModel) {
  const visionModel = visionModelOf(vendorId);
  return {
    chat: { messages: [{ role: "user", content: TEST_CHAT_TEXT }], meta: { phase: "test" }, thinking: false, json: false },
    vision: {
      messages: [{ role: "user", content: [{ type: "text", text: TEST_VISION_TEXT }] }],
      images: [TINY_TEST_IMAGE],
      meta: { phase: "test" },
      thinking: false,
      json: false,
      visionModel,
    },
  };
}

const K = { BAD_KEY: "bad_key", NO_BALANCE: "no_balance", RATE_LIMIT: "rate_limit", TIMEOUT: "timeout", ERROR: "error" };

/* 一次请求的结果归成一类 */
export function classifyTestResult(r) {
  if (!r || r.ok) return { ok: true, kind: "ok" };
  if (r.network) return { ok: false, kind: K.ERROR, network: true };
  return { ok: false, kind: r.kind || K.ERROR };
}

/* 中文说明（04 的 4.2「出错时」、第 5 节 ER08 至 ER11 的原句；文字和 v0.6 的模拟接口一致）。
   suffix：接在失败说明后面的补充（例如用的是哪两个模型），不写就不接 */
export function describeTestResult({ chat, vision }, { suffix = "" } = {}) {
  const c = classifyTestResult(chat), v = classifyTestResult(vision);
  const add = s => (suffix ? s + suffix : s);
  if (c.ok && v.ok) return add("连接成功：文字模型、看图模型都能连接。");
  if (!c.ok && c.kind === K.BAD_KEY) return add("连接失败：Key 无效，Key 不对。请检查是不是复制完整了、有没有多出空格；改 Key 后再试。");
  if (!c.ok && c.kind === K.NO_BALANCE) return add("连接失败：Key 的余额不足。请到厂商的充值页充值，充完再点「测试连接」。已完成的文献都会保留。");
  if (!c.ok && c.kind === K.TIMEOUT) return add("连接失败：连接超时。请检查网络，稍后再点「测试连接」。");
  if (!c.ok && c.network) return add("连接失败：网络断开。请检查网络，连上以后再点「测试连接」。");
  if (!c.ok && c.kind === K.RATE_LIMIT) return add("连接失败：厂商限制了调用次数。请等几分钟再点「测试连接」，不用手动重新请求。");
  if (!c.ok && !v.ok && c.kind === K.ERROR && v.kind === K.ERROR && !c.network && !v.network) return add("连接失败：接口报错。请稍后再点「测试连接」；一直不行就检查 Key 和模型。");
  if (!c.ok && !v.ok) return add("连接失败：文字模型和看图模型都不能用。请检查 Key，以及这两个模型有没有开通。");
  if (!c.ok) return add("连接失败：文字模型不能用，所选模型不能用。请到厂商控制台看这个模型有没有开通，或者换一个模型。看图模型可以连接。");
  return add("连接失败：看图模型不能用，所选模型不能用。请到厂商控制台看这个模型有没有开通，或者换一个模型。文字模型可以连接。");
}

/* 用一个模型接口（createModel 返回的对象）做一次「测试连接」，返回 { ok, chat, vision, msg }。
   timeoutMs：一次请求等多少毫秒（默认 30 秒；测试连接的请求很短，不用等 180 秒） */
export async function runConnectionTest(model, { timeoutMs = 30000, sleep } = {}) {
  const reqs = buildTestRequests(model.vendorId || "deepseek", model.model);
  const wait = sleep || (ms => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { kind: "timeout" })), ms)));
  const settle = async p => {
    try { const r = await Promise.race([p, wait(timeoutMs)]); return classifyTestResult(r); }
    catch (e) { return classifyTestResult({ ok: false, kind: e?.kind || "error", network: !!e?.network }); }
  };
  const [chat, vision] = await Promise.all([settle(model.chat(reqs.chat)), settle(model.vision(reqs.vision))]);
  return { ok: chat.ok && vision.ok, chat, vision, msg: describeTestResult({ chat, vision }) };
}

export { K as TEST_KINDS };
export const TEST_VENDOR = getVendor("deepseek");
