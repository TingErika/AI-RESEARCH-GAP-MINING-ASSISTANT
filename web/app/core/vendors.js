/* 厂商配置（v0.1，第 2 步「接真厂商」）：DeepSeek 官方接口的名称、地址、模型、单价表、时段规则都写在这一处，别的模块都从这里取。 v0.2（第 4 步，2026-12-02）：加 DeepSeek 三个页面的地址（注册、充值、API Key），归类、缺口、选题的请求也关思考、要 JSON。
   事实来源：主会话 2026-12-02 从 DeepSeek 官网文档取得的（https://api-docs.deepseek.com/zh-cn/quick_start/pricing 、
   /zh-cn/guides/thinking_mode 、/zh-cn/guides/json_mode 、/zh-cn/guides/vision 、/zh-cn/api/list-models），开发角色又看了一遍后两份。
   火山方舟、阿里百炼只写名称，标明「还没有验证，暂不可选」（主会话 2026-12-02 的安排：验证过再放开）。腾讯云不接（它的接口不允许网页直接调用）。

   单价（元 / 每百万 token）和时段规则照官网：
     高峰时段 = 北京时间周一至周五（不含中国法定节假日）9:00 至 12:00、14:00 至 18:00；其余时间（含周末和法定节假日全天）是空闲时段，价格是高峰的一半。
   注意：网页里判断高峰只看「周一至周五 + 时间段」，没有中国法定节假日的日历（04 的 P11 说时段表由用户按厂商官网填入，节假日按官网规则为准）。

   导出：
     VENDORS、VENDOR_ORDER、getVendor(id)、isSelectable(id)
     listModels(vendor)                 可选的文字模型（价格低的排前面）
     defaultTextModel(vendor) / visionModelOf(vendor, textModel)
     isPeakTime(vendor, date)           现在是不是高峰时段（date 用北京时间）
     priceTableFor(vendor, model, { peak })   给 pricing.js 用的单价表 { label, inputPerMillion, outputPerMillion, cacheHitPerMillion, ... }
     estimateRunCost(vendor, model, { peak })  04 的 P6 的估法：58 篇样本跑一次大约多少元（范围；是估算）
     PRICE_NOTE                         04 的 P7 第④条要求注明的那句话 */

export const PRICE_NOTE = "按 2026 年 12 月的单价，实际以厂商账单为准";

export const PEAK_RULE = Object.freeze({
  peak: "高峰时段：北京时间周一至周五（不含中国法定节假日）9:00 至 12:00、14:00 至 18:00",
  offPeak: "空闲时段：其余时间（含周末和法定节假日全天），价格是高峰的一半",
  /* [开始小时, 开始分钟, 结束小时, 结束分钟] */
  windows: Object.freeze([[9, 0, 12, 0], [14, 0, 18, 0]]),
  weekdays: Object.freeze([1, 2, 3, 4, 5]),
});

const MODEL_INFO = Object.freeze({
  "deepseek-flash": Object.freeze({ id: "deepseek-flash", label: "deepseek-flash", fullName: "DeepSeek-V4.1-Flash-1017", vision: true, context: "1M", maxOutput: "384K", cheaper: true }),
  "deepseek-v4-pro": Object.freeze({ id: "deepseek-v4-pro", label: "deepseek-v4-pro", fullName: "DeepSeek-V4-Pro", vision: false, context: "1M", maxOutput: "384K", cheaper: false }),
});

/* 每个模型：offPeak（空闲）、peak（高峰）各 { cacheHit（输入、缓存命中）, cacheMiss（输入、缓存未命中）, output（输出） } */
const PRICES = Object.freeze({
  "deepseek-flash": Object.freeze({
    offPeak: Object.freeze({ cacheHit: 0.02, cacheMiss: 1, output: 4 }),
    peak: Object.freeze({ cacheHit: 0.04, cacheMiss: 2, output: 8 }),
  }),
  "deepseek-v4-pro": Object.freeze({
    offPeak: Object.freeze({ cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 }),
    peak: Object.freeze({ cacheHit: 0.3, cacheMiss: 9, output: 27 }),
  }),
});

export const DEEPSEEK = Object.freeze({
  id: "deepseek",
  name: "DeepSeek",
  baseUrl: "https://api.deepseek.com",
  chatPath: "/chat/completions",
  modelsPath: "/models",
  platformUrl: "https://platform.deepseek.com",                 /* 开放平台：注册、充值、新建 API Key 都在这里 */
  /* 三个页面各自的地址（v0.2，第 4 步顺手做的）：「还没有 Key？」的三步说明各用一个，主会话 2026-12-02 核对过都能打开 */
  pages: Object.freeze({ signup: "https://platform.deepseek.com/sign_up", topUp: "https://platform.deepseek.com/top_up", apiKeys: "https://platform.deepseek.com/api_keys" }),
  pricingUrl: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing",
  selectable: true,
  status: "已验证：网页可以直接调用（主会话 2026-12-02 实测）",
  /* 旧名字 deepseek-v4-flash、deepseek-v4-flash-vision-exp 仍能调用，但都已由 deepseek-flash 提供服务，所以不列 */
  models: MODEL_INFO,
  defaultTextModel: "deepseek-flash",
  visionModel: "deepseek-flash",
  prices: PRICES,
  priceNote: PRICE_NOTE,
  peak: PEAK_RULE,
  /* 默认关掉思考模式的请求（省时间和费用，主会话 2026-12-02 定的）：整理卡片、汇总、翻译；测试连接也关 */
  thinkingOffPhases: Object.freeze(["card", "summary", "translate", "test", "group", "merge", "gap", "topic"]),
  /* 要模型返回 JSON 的请求（DeepSeek 的 JSON 输出：response_format = json_object，提示里要有 json 字样和格式样例） */
  jsonPhases: Object.freeze(["card", "summary", "translate", "group", "merge", "gap", "topic"]),
});

export const VENDORS = Object.freeze({
  deepseek: DEEPSEEK,
  volcengine: Object.freeze({ id: "volcengine", name: "火山方舟", selectable: false, status: "还没有验证，暂不可选" }),
  bailian: Object.freeze({ id: "bailian", name: "阿里百炼", selectable: false, status: "还没有验证，暂不可选" }),
});

export const VENDOR_ORDER = Object.freeze(["deepseek", "volcengine", "bailian"]);

export function getVendor(id) {
  return Object.prototype.hasOwnProperty.call(VENDORS, id) ? VENDORS[id] : null;
}
export function isSelectable(id) {
  const v = getVendor(id);
  return !!(v && v.selectable);
}

/* 可选的文字模型（价格低的排前面）；厂商不可选时返回空数组 */
export function listModels(vendorId) {
  const v = getVendor(vendorId);
  if (!v || !v.selectable || !v.models) return [];
  return Object.values(v.models).sort((a, b) => (b.cheaper ? 1 : 0) - (a.cheaper ? 1 : 0));
}
export function defaultTextModel(vendorId) {
  const v = getVendor(vendorId);
  return v && v.defaultTextModel ? v.defaultTextModel : "";
}
export function visionModelOf(vendorId) {
  const v = getVendor(vendorId);
  return v && v.visionModel ? v.visionModel : "";
}
export function isTextModel(vendorId, modelId) {
  return listModels(vendorId).some(m => m.id === modelId);
}

/* 现在是不是高峰时段。date 省略时用当前时间。按北京时间（UTC+8）算，不看电脑的时区设置 */
export function isPeakTime(vendorId, date = new Date()) {
  const v = getVendor(vendorId);
  const rule = v && v.peak ? v.peak : PEAK_RULE;
  const bj = new Date(date.getTime() + 8 * 3600 * 1000);           /* 换成北京时间以后，用 UTC 的接口读出来就是北京时间的年月日时 */
  const day = bj.getUTCDay();
  if (!rule.weekdays.includes(day)) return false;
  const minutes = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  return rule.windows.some(([h1, m1, h2, m2]) => { const a = h1 * 60 + m1, b = h2 * 60 + m2; return minutes >= a && minutes < b; });
}

/* 北京时间的「时:分」，给页面显示用 */
export function beijingTimeText(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, "0");
  return p(bj.getUTCHours()) + ":" + p(bj.getUTCMinutes());
}

/* 给 pricing.js 用的单价表。缓存命中的输入另有单价（cacheHitPerMillion），pricing.js 算费用时按用量里的 cacheHitTokens 分开算；
   inputPerMillion 是缓存未命中的输入单价（没有缓存命中用量时，全部输入按它算，偏保守）。 */
export function priceTableFor(vendorId, modelId, { peak = false } = {}) {
  const v = getVendor(vendorId);
  if (!v || !v.selectable || !v.prices || !v.prices[modelId]) return null;
  const p = v.prices[modelId][peak ? "peak" : "offPeak"];
  const period = peak ? "高峰时段" : "空闲时段";
  return {
    vendor: v.id, vendorName: v.name, model: modelId, peak: !!peak, period,
    label: v.name + " " + modelId + " " + period + "单价（每百万 token：输入、缓存未命中 " + p.cacheMiss + " 元，输入、缓存命中 " + p.cacheHit + " 元，输出 " + p.output + " 元）；" + PRICE_NOTE,
    inputPerMillion: p.cacheMiss,
    outputPerMillion: p.output,
    cacheHitPerMillion: p.cacheHit,
    note: PRICE_NOTE,
  };
}

/* ---------- 04 的 P6：预计费用怎么估（58 篇样本跑一次） ---------- */
/* 58 篇样本的构成（按 01 的 9.1：58 篇，共 1949 页，其中 157 页需识别；能读出文字的 49 篇共 1792 页）。
   开发自测在浏览器和 Node 里数出来的是 1947 页、需识别 168 页（N01 的 11 页是乱码，两边算法不同，见 dev-selfcheck 第 4 节），这里照 04 和 01 的数 */
export const SAMPLE_58 = Object.freeze({ docs: 58, textDocs: 49, textPages: 1792, ocrDocs: 9, ocrPages: 157 });
/* 每页 token 的估计范围（04 的 P6 第②条，来自 01 的 9.2）：能读出文字的页，输入 500 至 800；要识别的页，图片输入 1000 至 2000、识别出的文字输出 1000 至 1800。
   另外两项是我的假定（04 和 01 没有给，写在这里等实测数替换，04 的 P48 第③条）：
   每篇文字文献的输出（要点卡片 5 项，长文献还有汇总、英文摘录的翻译）600 至 1200 token；
   归类、找缺口、出选题的几轮调用（04 的 P6 说按篇数分摊）还没有做（第 4 步），这里没有算进去。 */
export const ESTIMATE_TOKENS = Object.freeze({
  textPageInput: [500, 800],
  ocrPageImageInput: [1000, 2000],
  ocrPageOutput: [1000, 1800],
  textDocOutput: [600, 1200],
  textPageInputNote: "每页输入 500 至 800 tokens（01 的 9.2）",
});

/* 返回 { low, high, model, period, parts: [{ name, low, high }], note }（元）。厂商或模型没有单价时返回 null（页面写「暂时估不出来」） */
export function estimateRunCost(vendorId, modelId, { peak = false, sample = SAMPLE_58 } = {}) {
  const table = priceTableFor(vendorId, modelId, { peak });
  if (!table) return null;
  const t = ESTIMATE_TOKENS;
  const M = 1e6;
  const cost = (inputLo, inputHi, outputLo, outputHi) => ({
    low: (inputLo * table.inputPerMillion + outputLo * table.outputPerMillion) / M,
    high: (inputHi * table.inputPerMillion + outputHi * table.outputPerMillion) / M,
  });
  const text = cost(sample.textPages * t.textPageInput[0], sample.textPages * t.textPageInput[1], sample.textDocs * t.textDocOutput[0], sample.textDocs * t.textDocOutput[1]);
  const ocr = cost(sample.ocrPages * t.ocrPageImageInput[0], sample.ocrPages * t.ocrPageImageInput[1], sample.ocrPages * t.ocrPageOutput[0], sample.ocrPages * t.ocrPageOutput[1]);
  const r2 = x => Math.round(x * 100) / 100;
  return {
    low: r2(text.low + ocr.low), high: r2(text.high + ocr.high),
    model: modelId, vendor: vendorId, period: table.period, isEstimate: true,
    parts: [
      { name: "能读出文字的 " + sample.textDocs + " 篇（" + sample.textPages + " 页，每页输入 " + t.textPageInput[0] + " 至 " + t.textPageInput[1] + " tokens，每篇输出 " + t.textDocOutput[0] + " 至 " + t.textDocOutput[1] + " tokens）", low: r2(text.low), high: r2(text.high) },
      { name: "需识别的 " + sample.ocrDocs + " 篇（" + sample.ocrPages + " 页，每页图片输入 " + t.ocrPageImageInput[0] + " 至 " + t.ocrPageImageInput[1] + " tokens，每页输出 " + t.ocrPageOutput[0] + " 至 " + t.ocrPageOutput[1] + " tokens）", low: r2(ocr.low), high: r2(ocr.high) },
    ],
    note: "这是估算：每页 token 数按 04 的 P6 的估计，单价按 " + PRICE_NOTE + "。不是实测；归类、找缺口、出选题的调用没有算进去（第 4 步还没有做）。分析结束后页面会显示实际费用。",
  };
}

/* 04 的 P48 第③条的句式：「按 58 篇样本、用价格较低的模型估，跑一次大约 X 至 Y 元」 */
export function estimateSentence(est) {
  if (!est) return null;
  return "按 58 篇样本、用价格较低的模型估，跑一次大约 " + est.low + " 至 " + est.high + " 元（" + est.model + "，" + est.period + "单价）";
}

/* ---------- 单价表和时段表（页面显示用） ---------- */
export function priceRows(vendorId) {
  const v = getVendor(vendorId);
  if (!v || !v.selectable || !v.prices) return [];
  const rows = [];
  for (const [modelId, p] of Object.entries(v.prices)) {
    rows.push({ model: modelId, item: "输入（缓存命中）", offPeak: p.offPeak.cacheHit, peak: p.peak.cacheHit });
    rows.push({ model: modelId, item: "输入（缓存未命中）", offPeak: p.offPeak.cacheMiss, peak: p.peak.cacheMiss });
    rows.push({ model: modelId, item: "输出", offPeak: p.offPeak.output, peak: p.peak.output });
  }
  return rows;
}
