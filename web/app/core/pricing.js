/* 用量和费用记账（04 的 TB107、P48 第⑤条：翻译的费用计入实际用量）。
   用量从模型返回的内容里取（usage.inputTokens / outputTokens），每次请求记一笔，按篇累计、再总计。
   费用按单价表算：单价表 = { label, inputPerMillion, outputPerMillion }（每百万 token 多少元）。
   真实模式下厂商没有选（04 的 P1），单价表是 null：不显示编造的价格，写「还没有算」（和第 1 步的写法一致）。 */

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
  return {
    inputTokens: (x.inputTokens || 0) + (y.inputTokens || 0),
    outputTokens: (x.outputTokens || 0) + (y.outputTokens || 0),
    requests: (x.requests || 0) + (y.requests || 0),
    elapsedMs: (x.elapsedMs || 0) + (y.elapsedMs || 0),
    retries: (x.retries || 0) + (y.retries || 0),
  };
}

/* 按 token 数算钱（元）。没有单价表返回 null */
export function costOf(inputTokens, outputTokens, prices) {
  if (!prices) return null;
  const i = Number(inputTokens) || 0, o = Number(outputTokens) || 0;
  return (i * prices.inputPerMillion + o * prices.outputPerMillion) / 1e6;
}

/* 用量加上费用：{ ...usage, costYuan, costText }。没有单价表时 costYuan 是 null，costText 写「还没有算」 */
export function usageWithCost(usage, prices) {
  const costYuan = costOf(usage.inputTokens, usage.outputTokens, prices);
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
