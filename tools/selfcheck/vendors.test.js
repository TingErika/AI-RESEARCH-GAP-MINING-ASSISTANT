/* 自测：第 2 步「接真厂商」——厂商配置（vendors.js）、真实请求的拼法和四种错误（model.js 的 createVendorModel，用假的 fetch，不联网）、
   测试连接的请求和说明（connect.js）、缓存命中的费用（pricing.js）、process.js 的单价表函数 */
import test from "node:test";
import assert from "node:assert/strict";
import { VENDORS, VENDOR_ORDER, getVendor, isSelectable, listModels, defaultTextModel, visionModelOf, isPeakTime, beijingTimeText, priceTableFor, estimateRunCost, estimateSentence, priceRows, PRICE_NOTE, SAMPLE_58 } from "../../web/app/core/vendors.js";
import { createModel, createVendorModel, buildVendorRequest, parseVendorResponse, classifyVendorError, listVendorModels, ModelError, OUTCOME } from "../../web/app/core/model.js";
import { buildTestRequests, describeTestResult, classifyTestResult, runConnectionTest, TINY_TEST_IMAGE } from "../../web/app/core/connect.js";
import { costOf, usageWithCost, addUsage, isPriceTable } from "../../web/app/core/pricing.js";
import { createPipeline } from "../../web/app/core/process.js";
import { createMockCardModel } from "../../web/app/core/mock-cards.js";

/* ---------- 厂商配置 ---------- */

test("厂商配置：三家按顺序列着，只有 DeepSeek 可选，另外两家标明「还没有验证，暂不可选」", () => {
  assert.deepEqual([...VENDOR_ORDER], ["deepseek", "volcengine", "bailian"]);
  assert.equal(isSelectable("deepseek"), true);
  assert.equal(isSelectable("volcengine"), false);
  assert.equal(isSelectable("bailian"), false);
  assert.equal(VENDORS.volcengine.status, "还没有验证，暂不可选");
  assert.equal(VENDORS.bailian.status, "还没有验证，暂不可选");
  assert.equal(getVendor("tencent"), null);
  assert.equal(VENDORS.deepseek.name, "DeepSeek");
  assert.equal(VENDORS.deepseek.baseUrl, "https://api.deepseek.com");
  assert.equal(VENDORS.deepseek.chatPath, "/chat/completions");
});

test("厂商配置：文字模型两个，默认 deepseek-flash；看图模型固定 deepseek-flash；deepseek-v4-pro 没有图像理解", () => {
  assert.deepEqual(listModels("deepseek").map(m => m.id), ["deepseek-flash", "deepseek-v4-pro"]);
  assert.equal(defaultTextModel("deepseek"), "deepseek-flash");
  assert.equal(visionModelOf("deepseek"), "deepseek-flash");
  assert.equal(VENDORS.deepseek.models["deepseek-flash"].vision, true);
  assert.equal(VENDORS.deepseek.models["deepseek-v4-pro"].vision, false);
  assert.deepEqual(listModels("volcengine"), []);
});

test("厂商配置：单价表照 2026 年 12 月官网的数，旁边带着「按 2026 年 12 月的单价，实际以厂商账单为准」", () => {
  const p = priceTableFor("deepseek", "deepseek-flash", { peak: false });
  assert.equal(p.inputPerMillion, 1);
  assert.equal(p.cacheHitPerMillion, 0.02);
  assert.equal(p.outputPerMillion, 4);
  assert.equal(p.label, "DeepSeek deepseek-flash 空闲时段单价（每百万 token：输入、缓存未命中 1 元，输入、缓存命中 0.02 元，输出 4 元）；" + PRICE_NOTE);
  assert.match(p.label, /按 2026 年 12 月的单价，实际以厂商账单为准/);
  assert.equal(PRICE_NOTE, "按 2026 年 12 月的单价，实际以厂商账单为准");
  const pk = priceTableFor("deepseek", "deepseek-flash", { peak: true });
  assert.deepEqual([pk.inputPerMillion, pk.cacheHitPerMillion, pk.outputPerMillion], [2, 0.04, 8]);
  const pro = priceTableFor("deepseek", "deepseek-v4-pro", { peak: false });
  assert.deepEqual([pro.inputPerMillion, pro.cacheHitPerMillion, pro.outputPerMillion], [4.5, 0.15, 13.5]);
  const prop = priceTableFor("deepseek", "deepseek-v4-pro", { peak: true });
  assert.deepEqual([prop.inputPerMillion, prop.cacheHitPerMillion, prop.outputPerMillion], [9, 0.3, 27]);
  assert.equal(isPriceTable(p), true);
  assert.equal(priceTableFor("volcengine", "x"), null);
  assert.equal(priceTableFor("deepseek", "no-such-model"), null);
  assert.equal(priceRows("deepseek").length, 6);
});

test("时段规则：北京时间周一至周五 9:00 至 12:00、14:00 至 18:00 是高峰（左闭右开），其余空闲；周末全天空闲", () => {
  const bj = s => new Date("2026-12-0" + s + "+08:00");       /* 2026-12-02 是周三，12-05 是周六 */
  assert.equal(isPeakTime("deepseek", bj("2T08:59")), false);
  assert.equal(isPeakTime("deepseek", bj("2T09:00")), true);
  assert.equal(isPeakTime("deepseek", bj("2T11:59")), true);
  assert.equal(isPeakTime("deepseek", bj("2T12:00")), false);
  assert.equal(isPeakTime("deepseek", bj("2T13:59")), false);
  assert.equal(isPeakTime("deepseek", bj("2T14:00")), true);
  assert.equal(isPeakTime("deepseek", bj("2T17:59")), true);
  assert.equal(isPeakTime("deepseek", bj("2T18:00")), false);
  assert.equal(isPeakTime("deepseek", bj("5T10:00")), false, "周六");
  assert.equal(isPeakTime("deepseek", bj("6T10:00")), false, "周日");
  assert.equal(beijingTimeText(new Date("2026-12-02T10:30:00Z")), "18:30");
});

test("预计花费（04 的 P6）：用代码按单价表和每页 token 估计算出一个范围，标明是估算；句式照 P48 第③条", () => {
  const est = estimateRunCost("deepseek", "deepseek-flash", { peak: false });
  assert.equal(est.isEstimate, true);
  assert.ok(est.low > 1 && est.low < est.high && est.high < 20, est.low + " 至 " + est.high);
  /* 手算一遍：文字部分 1792 页 × 500 至 800 token × 1 元 + 49 篇 × 600 至 1200 × 4 元；识别部分 157 页 ×（1000 至 2000 × 1 + 1000 至 1800 × 4） */
  const textLow = (1792 * 500 * 1 + 49 * 600 * 4) / 1e6, textHigh = (1792 * 800 * 1 + 49 * 1200 * 4) / 1e6;
  const ocrLow = 157 * (1000 * 1 + 1000 * 4) / 1e6, ocrHigh = 157 * (2000 * 1 + 1800 * 4) / 1e6;
  assert.equal(est.low, Math.round((textLow + ocrLow) * 100) / 100);
  assert.equal(est.high, Math.round((textHigh + ocrHigh) * 100) / 100);
  assert.equal(est.parts.length, 2);
  assert.match(est.note, /这是估算/);
  assert.equal(estimateSentence(est), "按 58 篇样本、用价格较低的模型估，跑一次大约 " + est.low + " 至 " + est.high + " 元（deepseek-flash，空闲时段单价）");
  assert.equal(estimateRunCost("volcengine", "x"), null);
  assert.equal(estimateSentence(null), null);
  assert.equal(SAMPLE_58.textPages, 1792);
});

/* ---------- 真实请求的拼法（不联网） ---------- */

const cfg = { apiKey: "sk-test-123456", model: "deepseek-flash" };

test("拼法：整理卡片的请求带 thinking disabled 和 response_format json_object，地址和鉴权对", () => {
  const r = buildVendorRequest("deepseek", cfg, { messages: [{ role: "system", content: "只返回 JSON" }, { role: "user", content: "x" }], meta: { phase: "card" } });
  assert.equal(r.url, "https://api.deepseek.com/chat/completions");
  assert.equal(r.method, "POST");
  assert.equal(r.headers.Authorization, "Bearer sk-test-123456");
  assert.equal(r.headers["Content-Type"], "application/json");
  const b = JSON.parse(r.body);
  assert.equal(b.model, "deepseek-flash");
  assert.equal(b.stream, false);
  assert.deepEqual(b.thinking, { type: "disabled" });
  assert.deepEqual(b.response_format, { type: "json_object" });
  assert.equal(b.messages.length, 2);
  assert.equal("meta" in b, false, "meta 不发给厂商");
});

test("拼法：汇总、翻译、归类、缺口、选题也关思考、要 JSON；没列出的 phase 不传 thinking（用厂商默认）；request.thinking / json 优先", () => {
  const mk = phase => JSON.parse(buildVendorRequest("deepseek", cfg, { messages: [], meta: { phase } }).body);
  assert.deepEqual(mk("summary").thinking, { type: "disabled" });
  assert.deepEqual(mk("summary").response_format, { type: "json_object" });
  assert.deepEqual(mk("translate").thinking, { type: "disabled" });
  /* v0.2：归类、缺口、选题（group、merge、gap、topic）也关思考、要 JSON；没列出的（如 draft）不传 */
  ["group", "merge", "gap", "topic"].forEach(ph => { assert.deepEqual(mk(ph).thinking, { type: "disabled" }, ph); assert.deepEqual(mk(ph).response_format, { type: "json_object" }, ph); });
  assert.equal("thinking" in mk("draft"), false);
  assert.equal("response_format" in mk("draft"), false);
  const on = JSON.parse(buildVendorRequest("deepseek", cfg, { messages: [], meta: { phase: "card" }, thinking: true, json: false }).body);
  assert.deepEqual(on.thinking, { type: "enabled" });
  assert.equal("response_format" in on, false);
});

test("拼法：文字模型按设置取（可以是函数）；看图请求用 deepseek-flash，图片变成 image_url 块接在最后一条 user 消息后面", () => {
  const reqs = buildTestRequests("deepseek", "deepseek-v4-pro");
  const chat = JSON.parse(buildVendorRequest("deepseek", { apiKey: () => " k ", model: () => "deepseek-v4-pro" }, reqs.chat).body);
  assert.equal(chat.model, "deepseek-v4-pro");
  assert.deepEqual(chat.thinking, { type: "disabled" }, "测试连接也关思考");
  const vis = JSON.parse(buildVendorRequest("deepseek", { apiKey: "k", model: "deepseek-v4-pro" }, reqs.vision, "vision").body);
  assert.equal(vis.model, "deepseek-flash", "看图模型不跟着文字模型变");
  const parts = vis.messages[0].content;
  assert.equal(parts[0].type, "text");
  assert.equal(parts[1].type, "image_url");
  assert.equal(parts[1].image_url.url, TINY_TEST_IMAGE);
  assert.match(TINY_TEST_IMAGE, /^data:image\/png;base64,/);
  /* messages 里已经写好 image_url 块的照原样发 */
  const inline = JSON.parse(buildVendorRequest("deepseek", cfg, { messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,AA==" } }] }] }, "vision").body);
  assert.equal(inline.messages[0].content.length, 2);
  /* 字符串 content 的看图请求：先变成 text 块再接图片 */
  const str = JSON.parse(buildVendorRequest("deepseek", cfg, { messages: [{ role: "user", content: "看看" }], images: ["data:image/png;base64,AA=="] }, "vision").body);
  assert.deepEqual(str.messages[0].content.map(p => p.type), ["text", "image_url"]);
  assert.equal(str.messages[0].content[0].text, "看看");
});

test("拼法：没有 Key 时不发请求，抛 Key 无效（不可重试）；厂商不可选也抛错", () => {
  assert.throws(() => buildVendorRequest("deepseek", { apiKey: "", model: "deepseek-flash" }, { messages: [] }), e => e instanceof ModelError && e.kind === OUTCOME.BAD_KEY && e.retryable === false && !/sk-/.test(e.message));
  assert.throws(() => buildVendorRequest("volcengine", cfg, { messages: [] }), /厂商不可用/);
  assert.throws(() => createModel({ provider: "tencent" }), /不支持的模型厂商/);
  assert.equal(createModel({ provider: "deepseek", apiKey: "k", model: "deepseek-flash", fetchImpl: async () => ({}) }).provider, "deepseek");
});

/* 假的 fetch：按状态码给返回 */
function fakeFetch(status, body, record) {
  const rec = record || [];
  return async (url, init) => {
    rec.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
  };
}
const okBody = (content, usage = {}) => ({ model: "deepseek-flash", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: 60, ...usage } });

test("真实接口的成功返回：取 content 和用量（缓存命中分开记），model 用接口返回的", async () => {
  const rec = [];
  const m = createVendorModel({ provider: "deepseek", apiKey: "k", model: "deepseek-flash", fetchImpl: fakeFetch(200, okBody("你好"), rec), now: () => 5000 });
  const r = await m.chat({ messages: [{ role: "user", content: "hi" }], meta: { phase: "test" } });
  assert.equal(r.ok, true);
  assert.equal(r.content, "你好");
  assert.deepEqual(r.usage, { inputTokens: 100, outputTokens: 20, cacheHitTokens: 40 });
  assert.equal(r.model, "deepseek-flash");
  assert.equal(rec[0].init.headers.Authorization, "Bearer k");
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].model, "deepseek-flash");
  const r2 = parseVendorResponse({ choices: [{ message: { content: null } }], usage: {} }, 0, 10);
  assert.deepEqual(r2.usage, { inputTokens: 0, outputTokens: 0 });
  assert.equal("cacheHitTokens" in r2.usage, false);
  assert.equal(r2.content, "");
});

test("四种错误：Key 无效（401、403）、余额不足（402）、调用次数超限（429）、网络断开，各是哪一类、能不能重试", async () => {
  const mk = (status, body) => createVendorModel({ provider: "deepseek", apiKey: "sk-secret-987654", model: "deepseek-flash", fetchImpl: fakeFetch(status, body) });
  let e = await mk(401, { error: { message: "Authentication Fails" } }).chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.BAD_KEY); assert.equal(e.retryable, false); assert.equal(e.status, 401); assert.match(e.message, /401/);
  e = await mk(403, {}).chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.BAD_KEY); assert.equal(e.retryable, false);
  e = await mk(402, { error: { message: "Insufficient Balance" } }).chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.NO_BALANCE); assert.equal(e.retryable, false); assert.equal(e.status, 402);
  e = await mk(429, {}).chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.RATE_LIMIT); assert.equal(e.retryable, true); assert.equal(e.status, 429);
  e = await mk(400, { error: { message: "Model Not Exist" } }).chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.ERROR); assert.equal(e.retryable, true); assert.match(e.message, /Model Not Exist/);
  e = await mk(503, {}).chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.ERROR); assert.equal(e.status, 503);
  /* 网络断开：fetch 直接抛 TypeError */
  const net = createVendorModel({ provider: "deepseek", apiKey: "k", model: "deepseek-flash", fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  e = await net.chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.ERROR); assert.equal(e.network, true); assert.match(e.message, /网络断开/);
  assert.deepEqual(classifyVendorError(401, null).kind, OUTCOME.BAD_KEY);
  assert.deepEqual(classifyVendorError(402, null).kind, OUTCOME.NO_BALANCE);
  assert.deepEqual(classifyVendorError(429, null).kind, OUTCOME.RATE_LIMIT);
  assert.equal(classifyVendorError(500, null).kind, OUTCOME.ERROR);
});

test("超时：超过 timeoutMs 没有返回按 timeout（假的 fetch 不返回，等 abort）", async () => {
  const m = createVendorModel({ provider: "deepseek", apiKey: "k", model: "deepseek-flash", timeoutMs: 50, fetchImpl: (url, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))) });
  const e = await m.chat({ messages: [] }).catch(x => x);
  assert.equal(e.kind, OUTCOME.TIMEOUT); assert.match(e.message, /秒没有返回/);
});

test("Key 不出现在报错信息里：接口返回的说明文字里带着 Key 时换成 ***；请求头里的 Key 只在发给接口的参数里", async () => {
  const key = "sk-secret-987654";
  const m = createVendorModel({ provider: "deepseek", apiKey: key, model: "deepseek-flash", fetchImpl: fakeFetch(500, { error: { message: "bad key " + key } }) });
  const e = await m.chat({ messages: [] }).catch(x => x);
  assert.equal(e.message.includes(key), false);
  assert.match(e.message, /\*\*\*/);
  assert.equal(String(m.calls[0].model).includes(key), false);
  assert.equal(JSON.stringify(m.calls).includes(key), false);
});

test("查模型列表：GET /models，带鉴权，返回模型 id；Key 无效时报 bad_key", async () => {
  const rec = [];
  const ids = await listVendorModels("deepseek", { apiKey: "k", fetchImpl: fakeFetch(200, { object: "list", data: [{ id: "deepseek-flash" }, { id: "deepseek-v4-pro" }] }, rec) });
  assert.deepEqual(ids, ["deepseek-flash", "deepseek-v4-pro"]);
  assert.equal(rec[0].url, "https://api.deepseek.com/models");
  assert.equal(rec[0].init.method, "GET");
  assert.equal(rec[0].init.headers.Authorization, "Bearer k");
  await assert.rejects(listVendorModels("deepseek", { apiKey: "", fetchImpl: fakeFetch(200, {}) }), e => e.kind === OUTCOME.BAD_KEY && /还没有放 Key/.test(e.message));
  await assert.rejects(listVendorModels("deepseek", { apiKey: "k", fetchImpl: fakeFetch(401, {}) }), e => e.kind === OUTCOME.BAD_KEY);
});

/* ---------- 测试连接 ---------- */

test("测试连接的说明：成功、Key 无效、余额不足、超时、网络断开、限流、接口报错、文字或看图模型不能用，用 04 的原句", () => {
  const ok = { ok: true }, bad = k => ({ ok: false, kind: k });
  assert.equal(describeTestResult({ chat: ok, vision: ok }), "连接成功：文字模型、看图模型都能连接。");
  assert.equal(describeTestResult({ chat: bad("bad_key"), vision: bad("bad_key") }), "连接失败：Key 无效，Key 不对。请检查是不是复制完整了、有没有多出空格；改 Key 后再试。");
  assert.equal(describeTestResult({ chat: bad("no_balance"), vision: bad("no_balance") }), "连接失败：Key 的余额不足。请到厂商的充值页充值，充完再点「测试连接」。已完成的文献都会保留。");
  assert.equal(describeTestResult({ chat: bad("timeout"), vision: bad("timeout") }), "连接失败：连接超时。请检查网络，稍后再点「测试连接」。");
  assert.equal(describeTestResult({ chat: { ok: false, kind: "error", network: true }, vision: { ok: false, kind: "error", network: true } }), "连接失败：网络断开。请检查网络，连上以后再点「测试连接」。");
  assert.equal(describeTestResult({ chat: bad("rate_limit"), vision: bad("rate_limit") }), "连接失败：厂商限制了调用次数。请等几分钟再点「测试连接」，不用手动重新请求。");
  assert.equal(describeTestResult({ chat: bad("error"), vision: bad("error") }), "连接失败：接口报错。请稍后再点「测试连接」；一直不行就检查 Key 和模型。");
  assert.match(describeTestResult({ chat: bad("bad_key"), vision: bad("error") }), /^连接失败：Key 无效/);
  assert.match(describeTestResult({ chat: bad("error"), vision: bad("no_balance") }), /文字模型和看图模型都不能用/);
  assert.match(describeTestResult({ chat: bad("error"), vision: ok }), /^连接失败：文字模型不能用，所选模型不能用。.*看图模型可以连接。$/);
  assert.match(describeTestResult({ chat: ok, vision: bad("error") }), /^连接失败：看图模型不能用，所选模型不能用。.*文字模型可以连接。$/);
  assert.equal(describeTestResult({ chat: ok, vision: ok }, { suffix: "（x）" }), "连接成功：文字模型、看图模型都能连接。（x）");
  assert.deepEqual(classifyTestResult({ ok: false, kind: "error", network: true }), { ok: false, kind: "error", network: true });
  assert.deepEqual(classifyTestResult({ ok: false }), { ok: false, kind: "error" });
});

test("用真实接口的适配器做一次测试连接：文字一次、看图一次，失败时说明是哪一个", async () => {
  const rec = [];
  const m = createVendorModel({ provider: "deepseek", apiKey: "k", model: "deepseek-v4-pro", fetchImpl: async (url, init) => { rec.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => JSON.stringify(okBody("好")) }; } });
  const r = await runConnectionTest(m);
  assert.equal(r.ok, true);
  assert.equal(rec.length, 2);
  assert.deepEqual(rec.map(b => b.model), ["deepseek-v4-pro", "deepseek-flash"]);
  const fail = createVendorModel({ provider: "deepseek", apiKey: "k", model: "deepseek-v4-pro", fetchImpl: async (url, init) => { const b = JSON.parse(init.body); return b.model === "deepseek-flash" ? { ok: false, status: 400, text: async () => "{\"error\":{\"message\":\"Model Not Exist\"}}" } : { ok: true, status: 200, text: async () => JSON.stringify(okBody("好")) }; } });
  const r2 = await runConnectionTest(fail);
  assert.equal(r2.ok, false);
  assert.match(r2.msg, /^连接失败：看图模型不能用/);
  assert.equal(r2.vision.ok, false);
});

/* ---------- 费用：缓存命中分开算；process.js 的单价表可以是函数 ---------- */

test("费用：有缓存命中的用量时，命中的输入按缓存单价、其余按未命中单价算；没有时和原来一样", () => {
  const p = priceTableFor("deepseek", "deepseek-flash");
  assert.equal(costOf(1000, 100, p, 400), ((600 * 1) + (400 * 0.02) + 100 * 4) / 1e6);
  assert.equal(costOf(1000, 100, p), (1000 + 400) / 1e6);
  assert.equal(costOf(1000, 100, p, 5000), ((0 * 1) + (1000 * 0.02) + 400) / 1e6, "命中数超过输入数时按输入数算");
  assert.equal(costOf(1000, 100, null), null);
  const mock = { label: "x", inputPerMillion: 1, outputPerMillion: 2 };
  assert.equal(costOf(1000, 100, mock, 500), (1000 + 200) / 1e6, "单价表没有缓存单价时忽略命中数");
  const u = usageWithCost({ inputTokens: 1000, outputTokens: 100, cacheHitTokens: 400 }, p);
  assert.ok(Math.abs(u.costYuan - costOf(1000, 100, p, 400)) < 1e-12);
  assert.deepEqual(addUsage({ inputTokens: 1 }, { inputTokens: 2, cacheHitTokens: 3 }), { inputTokens: 3, outputTokens: 0, requests: 0, elapsedMs: 0, retries: 0, cacheHitTokens: 3 });
  assert.deepEqual(addUsage({ inputTokens: 1 }, { inputTokens: 2 }), { inputTokens: 3, outputTokens: 0, requests: 0, elapsedMs: 0, retries: 0 });
});

test("处理流程：prices 是函数时每次算费用都重新取（换了模型、换了时段，费用跟着变）", async () => {
  const doc = { id: "a", name: "a.pdf", pageCount: 1, status: "能读出文字", reason: null, ocrPages: [], pages: [{ page: 1, text: "研究问题：本文研究机器人应用对就业的影响。数据或材料：使用了企业数据。方法：双重差分。主要结论：机器人应用减少了就业。作者自己提到的不足与未来方向：未来可以研究更多行业。" }] };
  const mock = createMockCardModel({});
  let model = "deepseek-flash";
  const p = createPipeline({ model: mock, getDoc: async () => doc, prices: () => priceTableFor("deepseek", model, { peak: false }) });
  p.on(() => {});
  p.enqueue([{ id: "a", name: "a.pdf", pageCount: 1, status: "能读出文字", ocrPages: [] }]);
  p.start({ vendor: "deepseek", model });
  await new Promise(r => { const off = p.on(e => { if (e.type === "finished") { off(); r(); } }); });
  const rep = p.usageReport();
  assert.match(rep.prices.label, /deepseek-flash/);
  const costFlash = rep.total.costYuan;
  model = "deepseek-v4-pro";
  assert.ok(p.usageReport().total.costYuan > costFlash);
  assert.match(p.usageReport().prices.label, /deepseek-v4-pro/);
});
