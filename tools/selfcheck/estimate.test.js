/* 开发自测：TB202/TB203 的估算纯函数。所有单价都是测试输入，不是真实报价。v0.1。 */
import test from "node:test";
import assert from "node:assert/strict";
import { countEstimateFiles, estimateWorkflow, estimateWithoutScans, estimateAdvice, ESTIMATE_ASSUMPTIONS } from "../../web/app/core/estimate.js";
import { uploadEstimate } from "../../web/app/ui/upload.js";
import { MOCK_PRICES, usageWithCost } from "../../web/app/core/pricing.js";

const file = (name, pages, extra = {}) => ({ name, checked: true, status: "能读出文字", pageCount: pages, ocrPageCount: 0, ...extra });
const price = (input = 1, output = 2, label = "测试假单价") => ({ inputPerMillion: input, outputPerMillion: output, label });
const options = { textPrices: price(), visionPrices: price(10, 20), concurrency: 3 };

test("按当前勾选和实际页数计数：整篇、部分页、取消勾选和检查中分别处理", () => {
  const files = [file("a", 10), file("scan", 20, { status: "需识别" }), file("part", 8, { ocrPageCount: 2 }), file("off", 100, { checked: false }), file("checking", 0, { checking: true, status: "" })];
  const c = countEstimateFiles(files);
  assert.deepEqual([c.docs, c.pages, c.ocrDocs, c.ocrPages], [3, 38, 1, 22]);
  assert.deepEqual(c.unknown, ["checking"]);
  assert.equal(estimateWorkflow({ files, ...options }).ok, false);
  assert.match(estimateWorkflow({ files, ...options }).reasons.join(""), /checking/);
});

test("费用分五项，文字与图片分别按各自单价；识别页也进入后续文字输入", () => {
  const files = [file("a", 6), file("scan", 10, { status: "需识别" })];
  const e = estimateWorkflow({ files, ...options });
  assert.equal(e.ok, true); assert.equal(e.parts.length, 5);
  assert.deepEqual(e.counts, { docs: 2, pages: 16, ocrDocs: 1, ocrPages: 10 });
  assert.deepEqual(e.parts[0].tokens, [16 * 500, 16 * 800 + 2 * 750]);
  assert.deepEqual(e.parts[2].tokens, [10000, 20000]);
  assert.equal(e.parts[2].low, 0.1); assert.equal(e.parts[2].high, 0.2);
  assert.equal(e.parts[3].low, 0.2); assert.equal(e.parts[3].high, 0.36);
  assert.ok(e.parts[4].tokens[0] > 0 && e.parts[4].tokens[1] > e.parts[4].tokens[0]);
  assert.equal(e.cost.low, Math.round(e.parts.reduce((n, p) => n + p.low, 0) * 100) / 100);
  assert.match(e.parts[1].name, /翻译/);
});

test("时间取 OCR 与文字两路较大值再加归类/缺口/选题；取消整篇扫描后费用和时间都变小", () => {
  const files = [file("a", 6), file("scan", 24, { status: "需识别" })];
  const e = estimateWorkflow({ files, ...options });
  const t = ESTIMATE_ASSUMPTIONS;
  const later = t.groupMinutes[0] + 2 + t.topicMinutes[0];
  assert.equal(e.lanes.ocrMinutes[1], 24 / t.ocrPagesPerMinute[0]);
  assert.equal(e.minutes.low, Math.ceil(Math.max(24 / 8, 2 / 3 * 30 / 60) + later));
  const without = estimateWithoutScans(files, options);
  assert.ok(without.cost.high < e.cost.high); assert.ok(without.minutes.high < e.minutes.high);
  assert.equal(without.counts.ocrPages, 0); assert.equal(without.counts.docs, 1);
});

test("缺页数、缺单价、并发无效都诚实返回不可估；空清单是 0 而不是报错", () => {
  assert.equal(estimateWorkflow({ files: [file("x", 0)], ...options }).ok, false);
  assert.equal(estimateWorkflow({ files: [file("x", 5)], textPrices: null }).ok, false);
  assert.equal(estimateWorkflow({ files: [file("x", 5, { status: "需识别" })], textPrices: price(), visionPrices: null }).ok, false);
  assert.equal(estimateWorkflow({ files: [file("x", 5)], ...options, concurrency: 0 }).ok, false);
  const empty = estimateWorkflow({ files: [], textPrices: null, visionPrices: null });
  assert.equal(empty.ok, true); assert.deepEqual(empty.cost, { low: 0, high: 0 }); assert.deepEqual(empty.minutes, { low: 0, high: 0 });
});

test("预计上限超过 20 元时给出取消扫描件后的具体金额，不拦着；低于上限不给提醒", () => {
  const files = [file("a", 6), file("scan", 24, { status: "需识别" })];
  const high = { textPrices: price(10000, 20000), visionPrices: price(10000, 20000), concurrency: 3 };
  const advice = estimateAdvice(files, high);
  assert.match(advice, /超过 20 元/); assert.match(advice, /取消勾选这 1 篇需识别文献后，预计约 \d/); assert.match(advice, /低价时段/);
  assert.equal(estimateAdvice(files, options), null);
});

test("模拟上传估算明确使用测试假单价，不冒充 DeepSeek 报价或真实账单", () => {
  const ctx = { mock: true, S: { files: [file("scan", 24, { status: "需识别" })] }, settings: { vendor: "mock", model: "" }, process: { pipeline: { concurrency: 3 } } };
  const e = uploadEstimate(ctx);
  assert.equal(e.ok, true); assert.equal(e.mock, true); assert.equal(e.peak, false);
  assert.match(e.priceNote, /测试用假单价/); assert.match(e.priceNote, /不会真实扣费/); assert.match(e.priceNote, /2026 年 12 月/);
  assert.equal(MOCK_PRICES.mock, true);
});

test("实际记账：OCR token 按看图单价，卡片/翻译 token 按文字单价", () => {
  const u = usageWithCost({ inputTokens: 1000, outputTokens: 200, ocrInputTokens: 200, ocrOutputTokens: 100 }, price(1, 2), price(10, 20));
  assert.equal(u.costYuan, 0.005);
  assert.equal(u.ocrInputTokens, 200);
});
