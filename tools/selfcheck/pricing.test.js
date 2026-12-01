/* 自测：pricing.js（用量和费用记账；04 的 TB107、P48 第⑤条） */
import test from "node:test";
import assert from "node:assert/strict";
import { MOCK_PRICES, NO_PRICE_TEXT, emptyUsage, addUsage, costOf, usageWithCost, costText, isPriceTable } from "../../web/app/core/pricing.js";
import { formatMoney } from "../../web/app/core/util.js";

test("模拟接口的单价表明确标成「测试用」，数字是整数，方便核对", () => {
  assert.match(MOCK_PRICES.label, /测试用/);
  assert.match(MOCK_PRICES.label, /不是任何厂商的价格/);
  assert.equal(MOCK_PRICES.mock, true);
  assert.equal(isPriceTable(MOCK_PRICES), true);
  assert.equal(isPriceTable(null), false);
  assert.equal(isPriceTable({ inputPerMillion: 1 }), false, "要有 label");
});

test("费用按单价表算：输入 1 元、输出 2 元每百万 token", () => {
  assert.equal(costOf(1_000_000, 0, MOCK_PRICES), 1);
  assert.equal(costOf(0, 1_000_000, MOCK_PRICES), 2);
  assert.equal(costOf(500_000, 250_000, MOCK_PRICES), 0.5 + 0.5);
  assert.equal(costOf(1234, 5678, MOCK_PRICES), (1234 + 2 * 5678) / 1e6);
  assert.equal(costOf(100, 100, null), null, "没有单价表不算");
});

test("没有厂商时不能显示编造的价格：costYuan 是 null，costText 写「还没有算」（第 1 步的写法）", () => {
  const r = usageWithCost({ inputTokens: 1000, outputTokens: 500 }, null);
  assert.equal(r.costYuan, null);
  assert.equal(r.costText, NO_PRICE_TEXT);
  assert.equal(NO_PRICE_TEXT, "还没有算");
  assert.equal(costText(null), "还没有算");
  assert.equal(costText(0.354), "0.35 元");
  assert.equal(costText(12.34), "12.3 元");
  assert.equal(costText(0.354), formatMoney(0.354), "和第 1 步的 formatMoney 一致");
});

test("用量累加：输入、输出、请求数、用时、重新请求数；每篇的加成总计", () => {
  assert.deepEqual(emptyUsage(), { inputTokens: 0, outputTokens: 0, requests: 0, elapsedMs: 0, retries: 0 });
  const a = addUsage(emptyUsage(), { inputTokens: 10, outputTokens: 5, requests: 1, elapsedMs: 100, retries: 0 });
  const b = addUsage(a, { inputTokens: 7, outputTokens: 3, requests: 1, elapsedMs: 50, retries: 0 });
  assert.deepEqual(b, { inputTokens: 17, outputTokens: 8, requests: 2, elapsedMs: 150, retries: 0 });
  assert.equal(addUsage(emptyUsage(), undefined).requests, 0);
  const withCost = usageWithCost(b, MOCK_PRICES);
  assert.equal(withCost.costYuan, (17 + 16) / 1e6);
  assert.equal(withCost.inputTokens, 17);
});
