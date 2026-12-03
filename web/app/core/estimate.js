/* 上传与重算的费用/时间估算纯函数。v0.2（TB202、TB203、TB307；P6、P7）。
   所有速度都是尚未实测的假定；单价由调用方显式传入，模拟与真实价格不会在这里混用。 */

export const ESTIMATE_ASSUMPTIONS = Object.freeze({
  textPageInput: [500, 800],
  textDocOutput: [600, 1200],
  ocrPageImageInput: [1000, 2000],
  ocrPageOutput: [1000, 1800],
  translationInputPerDoc: [0, 750],
  translationOutputPerDoc: [0, 300],
  analysisInputPerDoc: [900, 2400],
  analysisOutputTotal: [900, 3000],
  ocrPagesPerMinute: [5.3, 8],
  textSecondsPerDoc: [30, 90],
  groupMinutes: [1, 2],
  topicMinutes: [2, 3],
  revisionInputPerDoc: [500, 1400],
  revisionOutputTotal: [600, 1800],
});

const validPrice = p => !!p && Number.isFinite(p.inputPerMillion) && Number.isFinite(p.outputPerMillion);
const range = (n, r) => [n * r[0], n * r[1]];
const money = (tokens, prices) => (tokens[0] * prices.inputPerMillion + tokens[1] * prices.outputPerMillion) / 1e6;
const round = n => Math.round(n * 100) / 100;
const sum = (a, b) => [a[0] + b[0], a[1] + b[1]];

export function countEstimateFiles(files) {
  const usable = (files || []).filter(f => f && f.checked !== false && (f.checking || ["能读出文字", "需识别"].includes(f.status)));
  const unknown = usable.filter(f => f.checking || !Number.isInteger(f.pageCount) || f.pageCount <= 0);
  const known = usable.filter(f => !f.checking && Number.isInteger(f.pageCount) && f.pageCount > 0);
  const ocrDocs = known.filter(f => f.status === "需识别").length;
  const ocrPages = known.reduce((n, f) => n + (f.status === "需识别" ? f.pageCount : Math.max(0, Number(f.ocrPageCount) || (f.ocrPages || []).length)), 0);
  return { docs: known.length, pages: known.reduce((n, f) => n + f.pageCount, 0), ocrDocs, ocrPages, unknown: unknown.map(f => f.name || f.id), usable: known };
}

export function estimateWorkflow({ files, counts, textPrices, visionPrices = textPrices, concurrency = 3, assumptions = ESTIMATE_ASSUMPTIONS } = {}) {
  const c = counts || countEstimateFiles(files);
  const reasons = [];
  if (c.unknown?.length) reasons.push("这些文献还没有取得实际页数：" + c.unknown.join("、"));
  if (c.docs > 0 && !validPrice(textPrices)) reasons.push("没有取得文字模型的单价");
  if (c.ocrPages > 0 && !validPrice(visionPrices)) reasons.push("没有取得看图模型的单价");
  if (!(Number.isFinite(concurrency) && concurrency > 0)) reasons.push("没有有效的同时处理篇数");
  if (reasons.length) return { ok: false, cost: null, minutes: null, reasons, isEstimate: true, counts: { ...c, usable: undefined } };

  const t = assumptions;
  const noCost = { inputPerMillion: 0, outputPerMillion: 0 };
  textPrices = validPrice(textPrices) ? textPrices : noCost;
  visionPrices = validPrice(visionPrices) ? visionPrices : noCost;
  const textPageTokens = range(c.pages, t.textPageInput);
  const cardOutput = range(c.docs, t.textDocOutput);
  const translationInput = range(c.docs, t.translationInputPerDoc);
  const translationOutput = range(c.docs, t.translationOutputPerDoc);
  const textInput = sum(textPageTokens, translationInput);
  const textOutput = sum(cardOutput, translationOutput);
  const imageInput = range(c.ocrPages, t.ocrPageImageInput);
  const imageOutput = range(c.ocrPages, t.ocrPageOutput);
  const analysisInput = range(c.docs, t.analysisInputPerDoc);
  const analysisOutput = [...t.analysisOutputTotal];
  const analysisTokens = sum(analysisInput, analysisOutput);

  const parts = [
    { key: "text-input", name: "文字输入（卡片、分段汇总及可能的英文翻译）", tokens: textInput, low: money([textInput[0], 0], textPrices), high: money([textInput[1], 0], textPrices) },
    { key: "text-output", name: "文字输出（要点卡片、汇总及可能的英文翻译）", tokens: textOutput, low: money([0, textOutput[0]], textPrices), high: money([0, textOutput[1]], textPrices) },
    { key: "image-input", name: "图片输入（逐页识别）", tokens: imageInput, low: money([imageInput[0], 0], visionPrices), high: money([imageInput[1], 0], visionPrices) },
    { key: "image-output", name: "图片识别后的文字输出", tokens: imageOutput, low: money([0, imageOutput[0]], visionPrices), high: money([0, imageOutput[1]], visionPrices) },
    { key: "analysis", name: "归类、合并、找缺口、出选题", tokens: analysisTokens, low: money([analysisInput[0], analysisOutput[0]], textPrices), high: money([analysisInput[1], analysisOutput[1]], textPrices) },
  ];
  if (!c.docs) { for (const p of parts) { p.low = 0; p.high = 0; } }
  const cost = { low: parts.reduce((n, p) => n + p.low, 0), high: parts.reduce((n, p) => n + p.high, 0) };
  const ocrMinutes = [c.ocrPages / t.ocrPagesPerMinute[1], c.ocrPages / t.ocrPagesPerMinute[0]];
  const textMinutes = [c.docs / concurrency * t.textSecondsPerDoc[0] / 60, c.docs / concurrency * t.textSecondsPerDoc[1] / 60];
  const gap = Math.max(2, Math.round(c.docs / 10));
  const later = [t.groupMinutes[0] + gap + t.topicMinutes[0], t.groupMinutes[1] + gap + t.topicMinutes[1]];
  const minutes = c.docs ? [Math.max(ocrMinutes[0], textMinutes[0]) + later[0], Math.max(ocrMinutes[1], textMinutes[1]) + later[1]] : [0, 0];
  return {
    ok: true, isEstimate: true,
    cost: { low: round(cost.low), high: round(cost.high) },
    minutes: c.docs ? { low: Math.max(1, Math.ceil(minutes[0])), high: Math.max(1, Math.ceil(minutes[1])) } : { low: 0, high: 0 },
    parts: parts.map(p => ({ ...p, low: round(p.low), high: round(p.high), tokens: p.tokens.map(Math.round) })),
    counts: { docs: c.docs, pages: c.pages, ocrDocs: c.ocrDocs, ocrPages: c.ocrPages },
    concurrency,
    lanes: { ocrMinutes, textMinutes, laterMinutes: later },
    assumptions: t,
  };
}

export function estimateWithoutScans(files, options) {
  return estimateWorkflow({ ...options, files: (files || []).map(f => f.status === "需识别" ? { ...f, checked: false } : f) });
}

export function estimateRevision({ docs, prices, assumptions = ESTIMATE_ASSUMPTIONS } = {}) {
  const n = Math.max(0, Number(docs) || 0);
  if (!validPrice(prices)) return { ok: false, reasons: ["没有取得文字模型的单价"], isEstimate: true };
  const input = range(n, assumptions.revisionInputPerDoc), output = [...assumptions.revisionOutputTotal];
  const cost = { low: money([input[0], output[0]], prices), high: money([input[1], output[1]], prices) };
  const gap = Math.max(2, Math.round(n / 10));
  return { ok: true, isEstimate: true, cost: { low: round(cost.low), high: round(cost.high) }, minutes: n ? { low: gap + assumptions.topicMinutes[0], high: gap + assumptions.topicMinutes[1] } : { low: 0, high: 0 }, tokens: { input, output } };
}

export function estimateAdvice(files, options, limit = 20) {
  const current = estimateWorkflow({ ...options, files });
  if (!current.ok || current.cost.high <= limit) return null;
  const without = estimateWithoutScans(files, options);
  const n = current.counts.ocrDocs;
  const scan = n && without.ok ? "取消勾选这 " + n + " 篇需识别文献后，预计约 " + without.cost.low + " 至 " + without.cost.high + " 元。" : "";
  return "预计费用上限超过 " + limit + " 元。" + scan + "也可以换价格较低的模型，或等低价时段再开始；不会拦着你开始。";
}
