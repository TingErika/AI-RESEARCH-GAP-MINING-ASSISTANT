/* 用量和费用记账（04 的 TB107、P48 第⑤条：翻译的费用计入实际用量）。
   用量从模型返回的内容里取（usage.inputTokens / outputTokens），每次请求记一笔，按篇累计、再总计。
   费用按单价表算：单价表 = { label, inputPerMillion, outputPerMillion }（每百万 token 多少元）。
   单价表是 null（厂商没有选、没有单价）时不显示编造的价格，写「还没有算」（和第 1 步的写法一致）。
   v0.2（第 2 步）：单价表多了可选的 cacheHitPerMillion（输入里缓存命中部分的单价，DeepSeek 的用法），用量里多了可选的
   cacheHitTokens：有这两项时，输入里缓存命中的 token 按它算、其余输入按 inputPerMillion 算；没有时和原来一样。
   真实厂商的单价表从 vendors.js 的 priceTableFor 来。 */

/* 测试专用的假单价：数字是随便定的整数，方便测试核对，不是任何厂商的价格 */
export const MOCK_PRICES = Object.freeze({
  label: "测试用假单价（每百万 token：输入 1 元，输出 2 元；不是任何厂商的价格）",
  inputPerMillion: 1,
  outputPerMillion: 2,
  mock: true,
});

export const NO_PRICE_TEXT = "还没有算";

export function emptyUsage() {
  return { inputTokens: 0, outputTokens: 0, requests: 0, elapsedMs: 0, retries: 0 };
}

export function addUsage(a, b) {
  const x = a || {}, y = b || {};
  const out = {
    inputTokens: (x.inputTokens || 0) + (y.inputTokens || 0),
    outputTokens: (x.outputTokens || 0) + (y.outputTokens || 0),
    requests: (x.requests || 0) + (y.requests || 0),
    elapsedMs: (x.elapsedMs || 0) + (y.elapsedMs || 0),
    retries: (x.retries || 0) + (y.retries || 0),
  };
  /* 缓存命中的 token 数：两边都没有时不加这个字段，老调用方对照形状不受影响 */
  if (x.cacheHitTokens || y.cacheHitTokens) out.cacheHitTokens = (x.cacheHitTokens || 0) + (y.cacheHitTokens || 0);
  return out;
}

/* 按 token 数算钱（元）。没有单价表返回 null。
   cacheHitTokens：输入里缓存命中的 token 数（可省）。单价表有 cacheHitPerMillion 且给了 cacheHitTokens 时分开算，否则全部输入按 inputPerMillion 算 */
export function costOf(inputTokens, outputTokens, prices, cacheHitTokens) {
  if (!prices) return null;
  const i = Number(inputTokens) || 0, o = Number(outputTokens) || 0;
  const hit = Math.min(i, Number(cacheHitTokens) || 0);
  if (hit > 0 && Number.isFinite(prices.cacheHitPerMillion)) {
    return ((i - hit) * prices.inputPerMillion + hit * prices.cacheHitPerMillion + o * prices.outputPerMillion) / 1e6;
  }
  return (i * prices.inputPerMillion + o * prices.outputPerMillion) / 1e6;
}

/* 用量加上费用：{ ...usage, costYuan, costText }。没有单价表时 costYuan 是 null，costText 写「还没有算」 */
export function usageWithCost(usage, prices) {
  const costYuan = costOf(usage.inputTokens, usage.outputTokens, prices, usage.cacheHitTokens);
  return { ...usage, costYuan, costText: costYuan == null ? NO_PRICE_TEXT : costYuan };
}

/* 页面显示用：元 -> 字符串（沿用 util.formatMoney）；null -> 「还没有算」 */
export function costText(yuan) {
  return yuan == null ? NO_PRICE_TEXT : (yuan < 1 ? yuan.toFixed(2) : yuan.toFixed(1)) + " 元";
}

/* 校验一张单价表的形状 */
export function isPriceTable(p) {
  return !!p && typeof p === "object" && Number.isFinite(p.inputPerMillion) && Number.isFinite(p.outputPerMillion) && typeof p.label === "string";
}
