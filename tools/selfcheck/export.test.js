/* 开发自测：报告、题录、初稿与下载状态。v0.3（AC64、TB406）。全部模拟。 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildReportData, reportBlocks, blocksToMarkdown, blocksToHtml } from "../../web/app/core/report.js";
import { buildReferenceRequest, parseReferences, formatReference, referencesMarkdown } from "../../web/app/core/references.js";
import { createMockCardModel } from "../../web/app/core/mock-cards.js";
import { createExportCenter } from "../../web/app/core/export.js";
import { estimateRevision, ESTIMATE_ASSUMPTIONS } from "../../web/app/core/estimate.js";
import { CARD_ITEMS, NOT_FOUND } from "../../web/app/core/card-parse.js";
import { unzipStore } from "../../web/app/core/docx.js";
import { flush, createFakeClock } from "./helpers.js";
import { createAnalysis } from "../../web/app/core/analysis.js";
import { draftOnlyBlocks } from "../../web/app/core/report.js";
import { DRAFT_AI_NOTE, DRAFT_SCHOOL_NOTE, DRAFT_SECTIONS } from "../../web/app/core/draft.js";

const cards = new Map();
function cardFor(id, name, english = false) {
  const items = CARD_ITEMS.map((item, i) => ({ item, text: name + " 的" + item, quote: (english ? "Evidence from " : "来自 ") + name + " 第 " + (i + 1) + " 页。", page: i + 1, verified: true, verifyBy: "text", translation: english && i === 0 ? "（模拟翻译）英文证据。" : null, translationAI: english && i === 0 }));
  const card = { items, verifiedCount: 5 }; cards.set(id, card); return card;
}
function fakeAnalysis() {
  const docs = [
    { id: "a", name: "A1_作者_人工智能就业_2025.pdf", card: cardFor("a", "A1") },
    { id: "b", name: "W01_Author_AI_and_Jobs_2025.pdf", card: cardFor("b", "W01", true) },
    { id: "t", name: "T1_只有题录.pdf", titleOnly: true, card: null },
  ];
  const quotes = docs.filter(d => d.card).flatMap(d => d.card.items.map((it, i) => ({ id: "Q" + (i + 1) + (d.id === "b" ? "b" : "a"), docId: d.id, key: d.name, quote: it.quote, page: it.page, verified: true, verifyBy: "text" })));
  const topic = { id: "c1", rank: 1, title: "候选题目", question: "研究问题", noveltyText: "新意", valueText: "价值", risks: "风险", novelty: 4, noveltyReason: "理由", value: 3, valueReason: "理由", support: 2, total: 2.8, rankReason: "总分第二", gap: null, quotes: [quotes[0], quotes[5], quotes[1]], ideas: [{ name: "可能的数据或材料来源", text: "合法来源", quoteId: quotes[0].id }, { name: "技术路线或研究设计", text: "模型推测", quoteId: null }, { name: "主要难点", text: "坏出处", quoteId: "Q999" }] };
  const gap = { id: "g1", text: "研究缺口甲", type: "没人研究过的问题", supportCount: 2, N: 2, quotes: [quotes[0], quotes[5]] };
  const listeners = new Set();
  const st = { N: 2, gaps: [gap], topics: [topic], quotes };
  const topics = [{ id: "theme1", name: "主题甲", count: 2, reps: [{ id: "a", name: docs[0].name }, { id: "b", name: docs[1].name }], docs: ["a", "b"], conclusions: [{ docId: "a", text: "主题结论", quote: quotes[0].quote, page: 1, verifyBy: "text" }] }];
  return { docs, state: () => st, includedDocs: () => docs, effectiveTopics: () => topics, isIncluded: id => id !== "t" && id !== "x", doc: id => docs.find(d => d.id === id), on: fn => listeners.add(fn), emit: type => { for (const fn of listeners) fn({ type }); }
};
}
const filesFor = a => [...a.docs.map(d => ({ id: d.id, name: d.name, status: d.titleOnly ? "只有题录" : "能读出文字", pageCount: 5 })), { id: "x", name: "未纳入.pdf", status: "能读出文字", pageCount: 1 }];

test("报告含主题/对比表、缺口、候选 7 项与评分、研究思路、文献清单、证据原文和翻译；无初稿时不编造", () => {
  const a = fakeAnalysis(), data = buildReportData({ a, files: filesFor(a), now: new Date("2026-12-04T00:00:00Z") });
  assert.equal(data.evidence.length > 0, true); assert.ok(data.evidence.some(e => e.translation === "（模拟翻译）英文证据。"));
  assert.ok(data.files.some(f => f.name === "未纳入.pdf" && !f.included));
  const blocks = reportBlocks(data), md = blocksToMarkdown(blocks);
  for (const s of ["含 AI 生成内容", "主题概览", "研究缺口清单", "候选选题", "研究思路提示", "文献清单", "证据表", "（模拟翻译）英文证据。", "未核实（没有找到对应的已核实摘录）"]) assert.ok(md.includes(s), s);
  assert.ok(md.includes("来自某篇文献的做法：\\[Q1a\\] \\[A1\\] 第 1 页"), "合法研究思路在 Markdown 同时保留 Q 和文献编号");
  assert.ok(!md.includes("Q999"), "非法编号不进入报告");
  assert.ok(!md.includes("开题初稿"), "没有初稿时报告没有初稿部分");
  assert.equal(blocksToHtml([{ type: "p", text: "<img onerror=alert(1)>" }]), "<p>&lt;img onerror=alert(1)&gt;</p>");
  assert.ok(!md.includes("mock-key"), "报告不含 Key");
});

test("Markdown 对 HTML、代码和链接标记按纯文本转义；UTF-8 字节可读回", () => {
  const md = blocksToMarkdown([{ type: "p", text: "<script>alert(1)</script> [危险](javascript:alert(1)) `代码` | 中文" }]);
  assert.ok(!md.includes("<script>")); assert.ok(md.includes("\\[危险\\]")); assert.ok(md.includes("\\`代码\\`")); assert.ok(md.includes("\\| 中文"));
  assert.equal(new TextDecoder("utf-8").decode(new TextEncoder().encode(md)), md);
});

test("参考文献一次合并请求来自真实输入；GB/T 排版、编辑只改题录，缺篇/外篇会拒绝", async () => {
  const model = createMockCardModel({});
  const docs = [{ id: "a", name: "A1_张三_人工智能就业_2025.pdf", firstPage: "人工智能就业\n来源：测试学报" }, { id: "w", name: "W02_Brynjolfsson等_Canaries_2025年12月修订版.pdf", firstPage: "Canaries 2025" }];
  const req = buildReferenceRequest(docs), res = await model.chat(req), parsed = parseReferences(res.content, docs);
  assert.equal(req.meta.phase, "references"); assert.equal(model.calls.length, 1);
  assert.equal(parsed.ok, true, parsed.reason); assert.equal(parsed.items.length, 2); assert.ok(parsed.items.every(r => r.simulated));
  assert.equal(parsed.items[0].title, "人工智能就业"); assert.match(parsed.items[0].source, /测试学报/);
  const before = cards.get(parsed.items[0].id);
  parsed.items[0].year = "2030";
  assert.match(formatReference(parsed.items[0], 0), /^[^]*2030\./); assert.equal(before?.year, undefined);
  assert.match(referencesMarkdown(parsed.items), /GB\/T 7714—2015/);
  assert.equal(parseReferences(JSON.stringify({ references: [{ key: "外篇" }] }), docs).ok, false);
  assert.equal(parseReferences(JSON.stringify({ references: [] }), docs).ok, false);
});

function exportSetup() {
  const a = fakeAnalysis(), cfg = {}, model = createMockCardModel(cfg), listeners = new Set();
  const raw = new Map(a.docs.map(d => [d.id, { id: d.id, pageCount: 5, pages: [{ page: 1, text: d.name + "\n来源：模拟学报" }] }]));
  const S = { files: filesFor(a), exported: true, exportedAt: 10 };
  const ctx = { S, model, loadDoc: async id => raw.get(id), changed() {}, save() {}, frame: { renderTop() {}, go() {} } };
  const downloaded = [];
  const center = createExportCenter(ctx, { a, pipeline: { item: () => null }, download: async f => downloaded.push(f), retryDelaysMs: [0, 0, 0], now: () => new Date("2026-12-04T00:00:00Z") });
  return { a, cfg, model, ctx, center, downloaded };
}

test("下载适配器：Word/Markdown 都成功才标已导出；失败顶部有重试，重试成功；新结果重置", async () => {
  const x = exportSetup(); x.ctx.S.exported = false; x.ctx.S.exportedAt = 0;
  let fail = true;
  x.center = createExportCenter(x.ctx, { a: x.a, pipeline: { item: () => null }, retryDelaysMs: [0, 0, 0], download: async f => { if (fail) { fail = false; throw new Error("模拟拦截"); } x.downloaded.push(f); } });
  let r = await x.center.exportReport();
  assert.equal(r.ok, false); assert.equal(x.ctx.S.exported, false); assert.match(x.center.topMessage(), /导出没有成功.*重试/);
  r = await x.center.retry(); assert.equal(r.ok, true); assert.equal(x.ctx.S.exported, true); assert.equal(x.downloaded.length, 2);
  assert.ok(x.downloaded[0].name.endsWith(".docx")); assert.ok(x.downloaded[1].name.endsWith(".md"));
  const doc = new TextDecoder().decode(unzipStore(x.downloaded[0].data)["word/document.xml"]); assert.match(doc, /含 AI 生成内容/);
  const md = new TextDecoder("utf-8").decode(x.downloaded[1].data);
  assert.ok(doc.includes("来自某篇文献的做法：[Q1a] [A1] 第 1 页"), "DOCX 正文保留相同 Q 和文献编号");
  assert.ok(md.includes("来自某篇文献的做法：\\[Q1a\\] \\[A1\\] 第 1 页"), "Markdown 下载保留相同双编号");
  assert.ok(!doc.includes("Q999") && !md.includes("Q999"), "非法编号不进入下载");
  x.a.emit("topic-done"); assert.equal(x.ctx.S.exported, false); assert.equal(x.center.shouldWarn(), true);
});

test("参考文献预览使用 OCR 首页；编辑只影响导出，失败重试不丢已有题录", async () => {
  const x = exportSetup();
  x.center = createExportCenter(x.ctx, { a: x.a, pipeline: { item: id => ({ pageCount: 5, status: "需识别", ocrPages: [1], ocr: { pages: { 1: { page: 1, status: "done", text: "识别出的第一页\n来源：识别期刊" } } } }) }, download: async f => x.downloaded.push(f), retryDelaysMs: [0, 0, 0] });
  x.ctx.loadDoc = async id => ({ id, pageCount: 5, pages: [{ page: 1, text: null }] });
  let r = await x.center.generateReferences(); assert.equal(r.ok, true, r.reason);
  assert.match(x.model.calls[0].request.messages[1].content, /识别出的第一页/); assert.ok(!x.model.calls[0].request.messages[1].content.includes("只有题录"));
  const old = structuredClone(x.center.references), id = x.center.references[0].id;
  assert.equal(x.center.editReference(id, "year", "2033"), true); assert.equal(x.center.references[0].year, "2033"); assert.equal(x.ctx.S.exported, false);
  x.cfg.byPhase = { references: "error" };
  r = await x.center.generateReferences(); assert.equal(r.ok, false); assert.equal(x.center.references[0].year, "2033"); assert.match(x.center.snapshot().referenceError, /./);
  x.cfg.byPhase = {}; r = await x.center.generateReferences(); assert.equal(r.ok, true);
  r = await x.center.exportReferences(); assert.equal(r.ok, true); assert.equal(x.downloaded.length, 2); assert.match(new TextDecoder().decode(x.downloaded[1].data), /2033/);
  assert.equal(old[0].year === "2033", false);
});

test("分析流程记录最近一次成功生成的独立用量/耗时；重算不累计首次归类，卡片不重发", async () => {
  const base = fakeAnalysis(), docs = [...base.docs,
    { id: "c", name: "A2_李四_技能适配_2024.pdf", card: cardFor("c", "A2") },
    { id: "d", name: "A4_王五_就业结构_2023.pdf", card: cardFor("d", "A4") },
    { id: "e", name: "A5_赵六_劳动需求_2022.pdf", card: cardFor("e", "A5") }];
  const clock = createFakeClock(), model = createMockCardModel({ sleep: clock.sleep, now: clock.now }), a = createAnalysis({ model, clock, retryDelaysMs: [0, 0, 0] });
  a.setDocs(docs);
  await a.group(); await clock.runAll(); await flush();
  a.confirm(); await clock.runAll(); await a.whenIdle(); await flush();
  assert.equal(a.state().phase, "done"); assert.equal(a.state().lastUsage.requests, 2, JSON.stringify({ gaps: a.state().gaps, topics: a.state().topics, usage: a.state().usage, last: a.state().lastUsage, fail: a.state().fail })); assert.ok(a.state().lastDurationMs != null);
  const cumulative = a.state().usage.requests, first = { ...a.state().lastUsage }, cards = JSON.stringify(Object.fromEntries(docs.map(d => [d.id, d.card])));
  assert.ok(cumulative > first.requests, "累计含归类，最近一次只含缺口和选题");
  a.exclude("a", true); a.confirm(); await clock.runAll(); await a.whenIdle(); await flush();
  assert.equal(a.state().lastUsage.requests, 2); assert.equal(a.state().usage.requests, cumulative + 2);
  assert.equal(JSON.stringify(Object.fromEntries(docs.map(d => [d.id, d.card]))), cards);
  assert.equal(model.calls.filter(c => c.phase === "card").length, 0);
  assert.ok(a.lastRunReport().costYuan != null);
});

test("重算估算只含缺口/选题，缺单价诚实；金额按页面口径保留两位", () => {
  const p = { inputPerMillion: 1, outputPerMillion: 2, label: "假单价" }, e = estimateRevision({ docs: 4, prices: p });
  assert.equal(e.ok, true); assert.deepEqual(e.minutes, { low: 4, high: 5 });
  const input = 4 * ESTIMATE_ASSUMPTIONS.revisionInputPerDoc[0], output = ESTIMATE_ASSUMPTIONS.revisionOutputTotal[0];
  assert.deepEqual(e.tokens, { input: [2000, 5600], output: [600, 1800] });
  assert.equal(e.cost.low, Math.round((input + output * 2) / 1e4) / 100);
  assert.equal(estimateRevision({ docs: 4, prices: null }).ok, false);
});


test("初稿并入总报告最后；单独导出只含初稿，DOCX/MD 保留双编号与固定提醒", async () => {
  const x = exportSetup();
  const draft = { sections: DRAFT_SECTIONS.map((name, i) => ({ id: "s" + (i + 1), name, paragraphs: [{ id: "s" + (i + 1) + "-p1", sentences: [{ text: "（模拟初稿）这一部分保留作者需要核对的正文。", verified: true, citation: { docId: "a", doc: "A1", quote: "Q1a", page: 1, text: "来自 A1 第 1 页。" } }] }] })) };
  const data = buildReportData({ a: x.a, files: filesFor(x.a), draft, now: new Date("2026-12-04T00:00:00Z") });
  const total = blocksToMarkdown(reportBlocks(data));
  assert.ok(total.includes("七、开题初稿") && total.includes("Q1a") && total.includes(DRAFT_AI_NOTE) && total.includes(DRAFT_SCHOOL_NOTE));
  const only = blocksToMarkdown(draftOnlyBlocks(draft));
  assert.ok(only.includes("开题初稿") && only.includes("Q1a") && !only.includes("主题概览") && !only.includes("研究缺口清单"));
  x.center = createExportCenter(x.ctx, { a: x.a, pipeline: { item: () => null }, draftFlow: { state: () => ({ draft }), on() {} }, download: async f => x.downloaded.push(f), retryDelaysMs: [0, 0, 0] });
  const r = await x.center.exportDraft(); assert.equal(r.ok, true); assert.deepEqual(r.files, ["开题初稿.docx", "开题初稿.md"]);
  const xml = new TextDecoder().decode(unzipStore(x.downloaded[0].data)["word/document.xml"]);
  assert.ok(xml.includes("[Q1a] [A1]") && xml.includes(DRAFT_SCHOOL_NOTE) && !xml.includes("主题概览"));
  assert.equal(new TextDecoder("utf-8").decode(x.downloaded[1].data), only);
});
