/* v0.2（2026-12-04）：独立 Test 第 6 步，TB301 至 TB309；补 AC64 合法来源双编号；全部离线、模拟模型、假 Key。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildReportData, reportBlocks, blocksToMarkdown, blocksToHtml, markdownText } from "../web/app/core/report.js";
import { docxFromBlocks } from "../web/app/core/docx.js";
import { createExportCenter } from "../web/app/core/export.js";
import { buildReferenceRequest, parseReferences, formatReference, referencesText, referenceBlocks } from "../web/app/core/references.js";
import { mockReferences } from "../web/app/core/mock-references.js";
import { filterGaps, filterTopics, resolveIdeas, docKey } from "../web/app/core/analysis-prompt.js";
import { supportScore, totalScore, countSupport, IDEA_PARTS } from "../web/app/core/analysis-util.js";
import { createAnalysis } from "../web/app/core/analysis.js";
import { createMockCardModel } from "../web/app/core/mock-cards.js";
import { estimateRevision } from "../web/app/core/estimate.js";
import { TERM_TEXTS, term } from "../web/app/ui/terms.js";
import { ModelError } from "../web/app/core/model.js";
import { inspectDocx, readZipIndependent, parseXmlIndependent, independentCrc32 } from "./step6-docx-check.js";
import { PROJECT_DIR } from "./drive.js";

const OUT = path.join(PROJECT_DIR, "tests", "evidence", "step6-v0.2");
fs.mkdirSync(OUT, { recursive: true });
const FAKE_KEY = "sk-TESTSTEP6SECRET-NOT-REAL";
const NAMES = ["A1_甲_第一研究_2023.pdf", "A2_乙_第二研究_2024.pdf", "W07_Doe_English_study_2022.pdf"];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(10); } return false; }
const baseTopic = (gapId, title, quoteIds, novelty, value) => ({
  gapId, title, question: "要回答的问题", noveltyText: "新意说明", valueText: "价值说明", risks: "难点与风险",
  novelty, value, noveltyReason: "新意理由", valueReason: "价值理由", rankReason: title + "的排序理由",
  quoteIds, ideas: [{ name: IDEA_PARTS[0], text: title + "：沿用文献数据", quoteId: quoteIds[0] }, { name: IDEA_PARTS[1], text: "补充问卷设计", quoteId: null }, { name: IDEA_PARTS[2], text: "处理代表性难点", quoteId: "Q999" }],
});
function fixture() {
  const quotes = [
    { id: "Q1", docId: "a1", key: docKey(NAMES[0]), quote: "第一篇已核实原文", page: 1, verified: true },
    { id: "Q2", docId: "a2", key: docKey(NAMES[1]), quote: "第二篇已核实原文", page: 2, verified: true },
    { id: "Q3", docId: "w07", key: docKey(NAMES[2]), quote: "AI & employment <svg onload=globalThis.__xss=2>.", page: 3, verified: true },
    { id: "Q4", docId: "a1", key: docKey(NAMES[0]), quote: "第一篇第四条证据", page: 4, verified: true },
    { id: "Q5", docId: "a2", key: docKey(NAMES[1]), quote: "第二篇第五条证据", page: 5, verified: true },
    { id: "Q6", docId: "w07", key: docKey(NAMES[2]), quote: "找不到的原文", page: 6, verified: false },
  ];
  const docs = NAMES.map((name, i) => {
    const id = ["a1", "a2", "w07"][i], own = quotes.filter(q => q.docId === id && q.verified);
    return { id, name, card: { items: Array.from({ length: 5 }, (_, k) => {
      const q = own[k % own.length];
      return { text: id === "w07" && k === 0 ? "人工智能影响就业的中文概括" : `第${id}篇第${k + 1}项概括`, quote: q.quote, page: q.page, verified: true, ...(id === "w07" && k === 0 ? { translationAI: true, translation: "人工智能与就业的中文翻译" } : {}) };
    }) } };
  });
  const rawGaps = [
    { topicId: "t1", text: "高支撑缺口<img src=x onerror=globalThis.__xss=1>", type: "没人研究过的问题", quoteIds: ["Q1", "Q2", "Q3", "Q4", "Q5"] },
    { topicId: "t1", text: "较低支撑缺口", type: "方法或数据的不足", quoteIds: ["Q1", "Q2", "Q4"] },
  ];
  const gaps = filterGaps(rawGaps, { quotes, topics: [{ id: "t1" }], pairs: [], N: 3 });
  gaps[1].quotes.push(quotes[5]);
  const topics = filterTopics([
    baseTopic(gaps[1].id, "低分候选", ["Q1", "Q2", "Q4"], 2, 3),
    baseTopic(gaps[0].id, "高分候选", ["Q1", "Q2", "Q3", "Q4", "Q5"], 5, 4),
  ], { quotes, gaps, pairs: [] });
  const theme = { id: "t1", name: "就业研究", docs: docs.map(d => d.id), reps: docs.map(d => ({ id: d.id, name: d.name })), conclusions: docs.map(d => ({ docId: d.id, text: "主要结论概括", quote: d.card.items[3].quote, page: d.card.items[3].page, verified: true })) };
  const byId = Object.fromEntries(docs.map(d => [d.id, d]));
  const state = { N: 3, gaps, topics, quotes };
  const a = {
    state: () => state, effectiveTopics: () => [theme], includedDocs: () => docs,
    doc: id => byId[id] || (id === "title" ? { id, name: "T01_只有题录.pdf", titleOnly: true } : id === "excluded" ? { id, name: "A9_排除_2020.pdf", card: {} } : null),
    isIncluded: id => !!byId[id],
  };
  const files = [...docs.map(d => ({ id: d.id, name: d.name, status: "能读出文字", pageCount: 8 })), { id: "title", name: "T01_只有题录.pdf", status: "只有题录", pageCount: 0 }, { id: "excluded", name: "A9_排除_2020.pdf", status: "能读出文字", pageCount: 4 }];
  return { a, docs, quotes, gaps, topics, files };
}
function reportFixture() {
  const f = fixture(), now = new Date("2026-12-04T01:02:03.000Z");
  return { ...f, data: buildReportData({ a: f.a, files: f.files, now }) };
}

function centerFixture() {
  const f = fixture();
  const allDocs = [...f.docs, { id: "title", name: "T01_只有题录.pdf", titleOnly: true, card: null }, { id: "excluded", name: "A9_排除_2020.pdf", card: {} }];
  const byId = Object.fromEntries(allDocs.map(d => [d.id, d]));
  const listeners = [];
  const a = {
    ...f.a,
    includedDocs: () => allDocs.filter(d => !d.titleOnly && d.id !== "excluded"),
    doc: id => byId[id] || null,
    on: fn => listeners.push(fn),
  };
  const S = { files: f.files, exported: false, exportedAt: 0 };
  const calls = [], requests = [], downloads = [], events = [];
  let failModel = false;
  const ctx = {
    S,
    frame: { renderTop() {}, go: n => events.push(["go", n]) },
    changed: () => events.push(["changed"]), save: () => events.push(["save"]),
    loadDoc: async id => ({ id, pageCount: 2, status: id === "a1" ? "需识别" : "能读出文字", pages: [
      { page: 1, text: id === "a1" ? null : `${id} 首页\n来源：${id}测试期刊\n2024` },
      { page: 2, text: "第二页绝不应作为题录输入" },
    ] }),
    pipeline: { item: id => id === "a1" ? { pageCount: 2, status: "需识别", ocr: { pages: { 1: { page: 1, status: "done", text: "识别后的首页\n来源：识别期刊\n2020" } } } } : { ocr: null } },
    model: { provider: "mock", calls, async chat(req) {
      calls.push(req); requests.push(structuredClone(req));
      if (failModel) throw new ModelError("bad_key", { status: 401 });
      return { content: mockReferences(req), usage: { inputTokens: 123, outputTokens: 45 }, elapsedMs: 7 };
    } },
  };
  let downloadImpl = async file => downloads.push({ ...file, data: Buffer.from(file.data) });
  const center = createExportCenter(ctx, { a, pipeline: ctx.pipeline, retryDelaysMs: [0, 0, 0], timeoutMs: 500, now: () => new Date("2026-12-04T01:02:03Z"), download: file => downloadImpl(file) });
  return { ...f, a, ctx, center, calls, requests, downloads, events, setModelFailure: v => { failModel = v; }, setDownload: fn => { downloadImpl = fn; }, emit: e => listeners.forEach(fn => fn(e)) };
}

test("S06-U01：P17 文献支撑分各档、总分 35/35/30 与同版本计数独立手算", () => {
  assert.deepEqual([[3, 5], [3, 3], [2, 4], [2, 3]].map(x => supportScore(...x)), [5, 4, 3, 2]);
  assert.equal(supportScore(1, 9), 0); assert.equal(supportScore(3, 2), 0);
  assert.equal(totalScore(5, 4, 5), 4.7); assert.equal(totalScore(4, 4, 4), 4);
  assert.equal(countSupport(["a1", "a1v", "a2"], [{ a: { id: "a1" }, b: { id: "a1v" } }]).count, 2);
});

test("S06-U02：程序重算支撑分、按总分排序并执行两篇三条/每缺口最多两个下限", () => {
  const { quotes, gaps } = fixture();
  const valid = baseTopic(gaps[0].id, "有效高分", ["Q1", "Q2", "Q3", "Q4", "Q5"], 5, 4);
  const tooFew = baseTopic(gaps[0].id, "只有两条", ["Q1", "Q2"], 5, 5);
  const sameGap = baseTopic(gaps[0].id, "同缺口第二个", ["Q1", "Q2", "Q4"], 1, 1);
  const third = baseTopic(gaps[0].id, "同缺口第三个", ["Q1", "Q2", "Q4"], 1, 1);
  const out = filterTopics([tooFew, sameGap, valid, third], { quotes, gaps, pairs: [] });
  assert.equal(out.length, 2); assert.equal(out[0].title, "有效高分");
  assert.equal(out[0].support, 5); assert.equal(out[0].total, 4.7); assert.equal(out[0].rank, 1);
  assert.equal(out[1].support, 2); assert.ok(out.every(t => t.quotes.length >= 3 && new Set(t.quotes.map(q => q.docId)).size >= 2));
});

test("S06-U03：三部分研究思路区分已核实出处、AI 推测和非法/未核实出处", () => {
  const { topics, quotes } = fixture(), ideas = resolveIdeas(topics[0], quotes);
  assert.deepEqual(ideas.map(x => x.name), IDEA_PARTS);
  assert.deepEqual(ideas.map(x => x.from), ["doc", "ai", "unverified"]);
  assert.equal(ideas[0].quote.id, "Q1"); assert.equal(ideas[0].quote.verified, true);
  assert.equal(ideas[1].quote, null);
  assert.equal(ideas[2].status, "未核实"); assert.equal(ideas[2].quote, null); assert.equal(ideas[2].unverified, true);
  const unverified = resolveIdeas({ ideas: [{ name: "测试", text: "未核实出处", quoteId: "Q6" }] }, quotes)[0];
  assert.equal(unverified.from, "unverified"); assert.equal(unverified.quote, null);
});

test("S06-U04：报告数据只纳入有卡片的纳入文献，并保留英文原文、AI 翻译和未核实状态", () => {
  const { data } = reportFixture();
  assert.equal(data.N, 3); assert.equal(data.files.length, 5);
  assert.deepEqual(data.files.map(x => x.included), [true, true, true, false, false]);
  assert.equal(data.themes.length, 1); assert.equal(data.themes[0].rows.length, 3);
  const en = data.evidence.find(x => x.id === "Q3");
  assert.equal(en.quote, "AI & employment <svg onload=globalThis.__xss=2>.");
  assert.equal(en.translation, "人工智能与就业的中文翻译");
  assert.equal(data.evidence.find(x => x.id === "Q6").status, "未核实");
  assert.equal(data.draft, null); assert.equal(JSON.stringify(data).includes(FAKE_KEY), false);
});

test("S06-U05：报告六部分、主题对比表、七项候选内容、评分排序、文献清单和证据表齐全", () => {
  const { data } = reportFixture(), b = reportBlocks(data), md = blocksToMarkdown(b);
  for (const s of ["一、主题概览", "二、研究缺口清单", "三、候选选题", "四、研究思路提示", "五、文献清单", "六、证据表"]) assert.ok(md.includes(s));
  for (const s of ["研究问题", "数据或材料", "方法", "主要结论", "要回答的研究问题", "对应的缺口", "新意在哪里", "价值在哪里", "支撑文献及原文摘录", "难点与风险", "有新意", "有价值", "文献支撑", "总分", "排序理由", "含 AI 生成内容", "未核实（没有找到对应的已核实摘录）"]) assert.ok(md.includes(s), s);
  assert.ok(md.indexOf("高分候选") < md.indexOf("低分候选"));
  assert.ok(md.includes("支撑文献 3 篇；基于本次 3 篇文献"));
  assert.ok(md.includes("只有题录") && md.includes("未纳入"));
  assert.ok(!md.includes("七、开题初稿"), "当前没有初稿，不得编造初稿段");
});

test("S06-U06：Markdown 是 UTF-8 纯文本，HTML/表格/代码标记被转义而不是执行", () => {
  assert.equal(markdownText("a|b`<x>&"), "a\\|b\\`&lt;x&gt;&amp;");
  const { data } = reportFixture(), md = blocksToMarkdown(reportBlocks(data));
  assert.ok(md.includes("&lt;img src=x onerror=globalThis.\\_\\_xss=1&gt;"));
  assert.ok(md.includes("&lt;svg onload=globalThis.\\_\\_xss=2&gt;"));
  assert.ok(!md.includes("<img") && !md.includes("<svg") && !md.includes(FAKE_KEY));
  assert.equal(Buffer.from(md, "utf8").toString("utf8"), md);
});

test("S06-U07：报告 HTML 预览把模型 payload 作为文字转义", () => {
  const html = blocksToHtml(reportBlocks(reportFixture().data));
  assert.ok(html.includes("&lt;img src=x onerror=globalThis.__xss=1&gt;"));
  assert.ok(html.includes("&lt;svg onload=globalThis.__xss=2&gt;"));
  assert.ok(!html.includes("<img") && !html.includes("<svg"));
});

test("S06-U08：真实 DOCX 通过独立 ZIP/本地头/中央目录/CRC/XML 与正文检查", () => {
  const { data } = reportFixture(), blocks = reportBlocks(data), bytes = docxFromBlocks(blocks);
  fs.writeFileSync(path.join(OUT, "unit-report.docx"), bytes);
  fs.writeFileSync(path.join(OUT, "unit-report.md"), blocksToMarkdown(blocks));
  const result = inspectDocx(bytes, { requiredText: ["含 AI 生成内容", "一、主题概览", "高分候选", "AI & employment <svg onload=globalThis.__xss=2>.", "人工智能与就业的中文翻译", "未核实"], forbiddenText: [FAKE_KEY] });
  assert.equal(result.entries.length, 5); assert.equal(result.xmlParts.length, 5); assert.ok(result.tables.length >= 4);
  assert.ok(result.entries.every(x => x.method === 0 && x.crc32 === independentCrc32(readZipIndependent(bytes).get(x.name).data).toString(16).padStart(8, "0")));
});

test("S06-U09：独立检查器能发现 CRC 篡改和非法 XML，不是恒真验证", () => {
  const bytes = Buffer.from(docxFromBlocks([{ type: "p", text: "正常&文字" }]));
  const damaged = Buffer.from(bytes), at = damaged.indexOf(Buffer.from("正常&文字".replace("&", "&amp;")));
  assert.ok(at >= 0); damaged[at] ^= 1;
  assert.throws(() => readZipIndependent(damaged), /CRC32/);
  assert.throws(() => parseXmlIndependent("<root><x></root>"), /闭合标签/);
  assert.throws(() => parseXmlIndependent("<root>&bad;</root>"), /实体/);
  assert.equal(parseXmlIndependent("<root><x a=\"1\">&amp;&lt;</x></root>").children[0].children[0].text, "&<");
});

test("S06-U10：每张 OOXML 表按 tblPr→tblGrid→tr，固定页宽和网格列数正确", () => {
  const result = inspectDocx(docxFromBlocks(reportBlocks(reportFixture().data)));
  assert.ok(result.tables.every(t => t.columns >= 4 && t.widths.every(w => Number(w) > 0)));
  assert.ok(result.tables.some(t => t.columns === 6), "证据表六列");
});

test("S06-U11：参考文献请求只使用排序后输入的第一页，明确不猜测且合并一次请求", () => {
  const req = buildReferenceRequest([{ id: "b", name: NAMES[1], firstPage: " 第二篇首页 ", ignored: "全文" }, { id: "a", name: NAMES[0], firstPage: " 第一篇首页\n第二行" }]);
  assert.equal(req.meta.phase, "references"); assert.equal(req.meta.count, 2); assert.equal(req.thinking, false); assert.equal(req.json, true);
  assert.match(req.messages[0].content, /读不到的字段留空，不要猜测/);
  const input = JSON.parse(req.messages[1].content.slice(req.messages[1].content.lastIndexOf("（JSON）：") + "（JSON）：".length));
  assert.deepEqual(input.map(x => x.key), ["A1_甲_第一研究_2023", "A2_乙_第二研究_2024"]);
  assert.equal(input[0].firstPage, "第一篇首页\n第二行"); assert.ok(!("ignored" in input[1]));
});

test("S06-U12：题录解析接受精确清单，拒绝缺项、重复、清单外、拒答与空内容", () => {
  const docs = [{ id: "a", name: NAMES[0] }, { id: "b", name: NAMES[1] }];
  const references = docs.map((d, i) => ({ key: docKey(d.name), title: "题" + i, authors: "作者", year: "2024", source: "期刊", type: "journal" }));
  const ok = parseReferences(JSON.stringify({ references: [...references].reverse() }), docs);
  assert.equal(ok.ok, true); assert.deepEqual(ok.items.map(x => x.id), ["a", "b"]);
  for (const bad of [{ references: references.slice(1) }, { references: [references[0], references[0]] }, { references: [references[0], { ...references[1], key: "X99" }] }]) assert.equal(parseReferences(JSON.stringify(bad), docs).ok, false);
  for (const bad of ["", "抱歉，我不能帮助你", "{}"]) assert.equal(parseReferences(bad, docs).ok, false);
  assert.equal(parseReferences(JSON.stringify({ references: [{ ...references[0], type: "unknown" }, references[1]] }), docs).items[0].type, "other");
});

test("S06-U13：GB/T 7714—2015 类型标识、编号排序、字段留空与预览声明", () => {
  const items = [
    { key: "A2", title: "第二题", authors: "李四", year: "2024", source: "测试期刊", type: "journal" },
    { key: "A1", title: "第一题", authors: "张三", year: "2023", source: "某机构", type: "working-paper" },
    { key: "A3", title: "会议题", authors: "", year: "", source: "", type: "conference" },
    { key: "A4", title: "图书题", authors: "王五", year: "2020", source: "出版社", type: "book" },
  ];
  assert.equal(formatReference(items[1], 0), "[1] 张三. 第一题[R]. 某机构, 2023.");
  assert.equal(formatReference(items[0], 1), "[2] 李四. 第二题[J]. 测试期刊, 2024.");
  assert.equal(formatReference(items[2], 2), "[3] 会议题[C].");
  assert.equal(formatReference(items[3], 3), "[4] 王五. 图书题[M]. 出版社, 2020.");
  assert.ok(referencesText(items).startsWith("[1] 张三"));
  const md = blocksToMarkdown(referenceBlocks(items));
  assert.ok(md.includes("GB/T 7714—2015") && md.includes("导出前已由使用者预览和核对"));
});

test("S06-U14：模拟题录确定来自文件名和首页，明确 simulated，不冒充出版核验", () => {
  const req = buildReferenceRequest([{ id: "a", name: NAMES[0], firstPage: "真实首页标题\n来源：模拟期刊\n2023" }]);
  const first = mockReferences(req), second = mockReferences(req);
  assert.equal(first, second);
  const parsed = parseReferences(first, [{ id: "a", name: NAMES[0] }]);
  assert.equal(parsed.ok, true); assert.equal(parsed.items[0].simulated, true);
  assert.equal(parsed.items[0].authors, "甲"); assert.equal(parsed.items[0].source, "模拟期刊");
});

test("S06-U15：导出可用性、预览前置条件和重复点击互斥", async () => {
  const f = centerFixture();
  assert.equal(f.center.available(), true); assert.equal(f.center.shouldWarn(), true);
  const noRefs = await f.center.exportReferences();
  assert.equal(noRefs.ok, false); assert.equal(noRefs.needPreview, true);
  let release; const gate = new Promise(r => { release = r; });
  f.setDownload(async file => { await gate; f.downloads.push({ ...file, data: Buffer.from(file.data) }); });
  const first = f.center.exportReport(); await until(() => f.center.busy === "report");
  const second = await f.center.exportReport();
  assert.equal(second.ok, false); assert.match(second.reason, /正在导出/); release(); assert.equal((await first).ok, true);
  f.ctx.S.files = []; f.a.state = () => ({ gaps: null });
  assert.equal(f.center.available(), false); assert.equal((await f.center.exportReport()).ok, false);
});

test("S06-U16：一次报告导出实际交付 DOCX+MD 两字节流，成功后才标已导出", async () => {
  const f = centerFixture(), result = await f.center.exportReport();
  assert.equal(result.ok, true); assert.deepEqual(result.files, ["文献分析报告.docx", "文献分析报告.md"]);
  assert.equal(f.downloads.length, 2); assert.equal(f.ctx.S.exported, true); assert.ok(f.ctx.S.exportedAt > 0); assert.equal(f.center.shouldWarn(), false);
  assert.equal(f.downloads[0].mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(f.downloads[1].mime, "text/markdown;charset=utf-8");
  const md = f.downloads[1].data.toString("utf8"), doc = inspectDocx(f.downloads[0].data);
  assert.equal(md, blocksToMarkdown(f.center.currentBlocks()));
  for (const s of ["含 AI 生成内容", "高分候选", "六、证据表"]) { assert.ok(md.includes(s)); assert.ok(doc.text.includes(s)); }
});

test("S06-U17：第一次下载失败给安全中文提示且不标成功，重试重新交付两种格式", async () => {
  const f = centerFixture(); let n = 0;
  f.setDownload(async file => { n++; if (n === 1) throw new Error("模拟下载<失败>&"); f.downloads.push({ ...file, data: Buffer.from(file.data) }); });
  const bad = await f.center.exportReport();
  assert.equal(bad.ok, false); assert.equal(f.ctx.S.exported, false); assert.equal(f.center.shouldWarn(), true);
  assert.match(f.center.topMessage(), /导出没有成功/); assert.match(f.center.topMessage(), /模拟下载&lt;失败&gt;&amp;/); assert.match(f.center.topMessage(), /exportRetry/);
  const good = await f.center.retry();
  assert.equal(good.ok, true); assert.equal(f.downloads.length, 2); assert.equal(f.center.snapshot().error, ""); assert.equal(f.center.shouldWarn(), false);
});

test("S06-U18：第二个文件失败也不能标已导出；重试包含 DOCX 和 MD", async () => {
  const f = centerFixture(); let n = 0;
  f.setDownload(async file => { n++; if (n === 2) throw new Error("MD 被拦截"); f.downloads.push({ ...file, data: Buffer.from(file.data) }); });
  assert.equal((await f.center.exportReport()).ok, false); assert.equal(f.ctx.S.exported, false); assert.equal(f.downloads.length, 1);
  assert.equal((await f.center.retry()).ok, true); assert.deepEqual(f.downloads.slice(1).map(x => x.name), ["文献分析报告.docx", "文献分析报告.md"]);
});

test("S06-U19：导出进行中产生新分析结果时返回 current=false 并重新要求导出", async () => {
  const f = centerFixture();
  f.setDownload(async file => { f.downloads.push({ ...file, data: Buffer.from(file.data) }); if (f.downloads.length === 1) f.emit({ type: "topic-done" }); });
  const result = await f.center.exportReport();
  assert.equal(result.ok, true); assert.equal(result.current, false);
  assert.equal(f.ctx.S.exported, false); assert.equal(f.ctx.S.exportedAt, 0); assert.equal(f.center.shouldWarn(), true);
});

test("S06-U20：题录从纳入有卡片文献首页（含 OCR 合并）读取；四项编辑只影响导出", async () => {
  const f = centerFixture(), originalCards = JSON.stringify(f.docs.map(d => d.card));
  const generated = await f.center.generateReferences();
  assert.equal(generated.ok, true); assert.equal(f.calls.length, 1); assert.equal(f.center.snapshot().referenceUsage.inputTokens, 123);
  const input = JSON.parse(f.requests[0].messages[1].content.slice(f.requests[0].messages[1].content.lastIndexOf("（JSON）：") + "（JSON）：".length));
  assert.deepEqual(input.map(x => x.key), ["A1_甲_第一研究_2023", "A2_乙_第二研究_2024", "W07_Doe_English_study_2022"]);
  assert.ok(!input.some(x => /T01|A9/.test(x.key))); assert.ok(input.every(x => !x.firstPage.includes("第二页绝不")));
  assert.ok(input[0].firstPage.includes("识别后的首页") && input[0].firstPage.includes("来源：识别期刊"));
  const id = f.center.references[0].id, edits = { title: "人工改题", authors: "人工作者", year: "2033", source: "人工来源" };
  for (const [field, value] of Object.entries(edits)) assert.equal(f.center.editReference(id, field, value), true);
  assert.equal(f.center.editReference(id, "bad", "x"), false); assert.equal(f.center.editReference("none", "title", "x"), false);
  assert.equal(JSON.stringify(f.docs.map(d => d.card)), originalCards); assert.equal(f.center.shouldWarn(), true);
  const out = await f.center.exportReferences(); assert.equal(out.ok, true);
  const md = f.downloads[1].data.toString("utf8"), doc = inspectDocx(f.downloads[0].data);
  for (const s of Object.values(edits)) { assert.ok(md.includes(s)); assert.ok(doc.text.includes(s)); }
  assert.ok(md.includes("人工改题\\[J\\]. 人工来源, 2033.")); assert.ok(!md.includes("T01_只有题录") && !md.includes("A9_排除"));
});

test("S06-U21：题录模型失败可重试，已有条目及四项人工编辑全部保留", async () => {
  const f = centerFixture(); assert.equal((await f.center.generateReferences()).ok, true);
  const id = f.center.references[0].id;
  for (const [field, value] of Object.entries({ title: "保留题", authors: "保留作者", year: "2033", source: "保留来源" })) f.center.editReference(id, field, value);
  const before = f.center.snapshot().references;
  f.setModelFailure(true); const bad = await f.center.generateReferences();
  assert.equal(bad.ok, false); assert.equal(f.center.snapshot().referenceStatus, "done"); assert.match(f.center.snapshot().referenceError, /Key/);
  assert.deepEqual(f.center.snapshot().references, before); assert.equal(f.calls.length, 2, "不可重试 Key 错只发一次失败请求");
  f.setModelFailure(false); const good = await f.center.generateReferences();
  assert.equal(good.ok, true); assert.equal(f.calls.length, 3); assert.deepEqual(f.center.snapshot().references, before);
  await f.center.exportReferences();
  const md = f.downloads.at(-1).data.toString("utf8");
  assert.ok(md.includes("保留题") && md.includes("保留作者") && md.includes("2033") && md.includes("保留来源"));
});

test("S06-U22：确认和重算完成都清除已导出标记，离开提醒重新开启", async () => {
  const f = centerFixture(); await f.center.exportReport(); assert.equal(f.center.shouldWarn(), false);
  f.emit({ type: "confirmed" }); assert.equal(f.ctx.S.exported, false); assert.equal(f.center.shouldWarn(), true);
  await f.center.exportReport(); f.emit({ type: "topic-done" }); assert.equal(f.center.shouldWarn(), true);
  f.emit({ type: "changed" }); assert.equal(f.center.shouldWarn(), true, "无关 changed 不得把新结果伪标已导出");
});

test("S06-U23：真实 createAnalysis 重算只发缺口/选题，预估先于结果且实际为本轮差分", async () => {
  const { docs } = fixture(), model = createMockCardModel();
  const a = createAnalysis({ model, retryDelaysMs: [0, 0, 0], timeoutMs: 500, now: () => 1000 });
  a.setDocs(docs); await a.group(); assert.equal(a.state().grouping.status, "done");
  assert.equal(a.confirm().ok, true); assert.equal(await until(() => a.state().phase === "done"), true);
  const firstUsage = { ...a.state().usage }, firstLast = a.lastRunReport();
  assert.ok(firstLast.durationMs != null); assert.ok(firstLast.inputTokens > 0 && firstLast.inputTokens < firstUsage.inputTokens, "首轮用量不含此前的归类请求");
  assert.equal(a.exclude(docs[2].id, true).ok, true);
  const estimate = a.recalcEstimate(); assert.equal(estimate.ok, true); assert.equal(estimate.isEstimate, true);
  assert.deepEqual(estimate.minutes, { low: 4, high: 5 });
  assert.deepEqual(estimateRevision({ docs: 2, prices: { inputPerMillion: 1, outputPerMillion: 2 } }).cost, estimate.cost);
  const before = model.calls.map(x => x.meta?.phase || x.request?.meta?.phase);
  const beforeUsage = { ...a.state().usage };
  assert.equal(a.confirm().ok, true); assert.equal(await until(() => a.state().phase === "done" && !a.busy()), true);
  const added = model.calls.slice(before.length).map(x => x.request?.meta?.phase);
  assert.deepEqual(added, ["gap", "topic"]); assert.ok(!added.some(x => ["card", "summary", "translate", "ocr"].includes(x)));
  const actual = a.lastRunReport();
  assert.equal(actual.inputTokens, a.state().usage.inputTokens - beforeUsage.inputTokens);
  assert.equal(actual.outputTokens, a.state().usage.outputTokens - beforeUsage.outputTokens);
  assert.equal(actual.requests, 2); assert.equal(a.state().dirty, false);
});

test("S06-U24：八个术语均有首现解释，术语 HTML 不注入属性", () => {
  assert.deepEqual(Object.keys(TERM_TEXTS).sort(), ["API Key", "已核实与未核实", "候选选题", "扫描版 PDF", "主题", "研究缺口", "证据", "需识别"].sort());
  for (const [name, explanation] of Object.entries(TERM_TEXTS)) {
    assert.ok(explanation.length >= 10); const html = term(name);
    assert.ok(html.includes(`data-term="${name}"`) && html.includes(explanation) && html.includes("texp"));
  }
  assert.ok(!term('x" onmouseover="bad').includes('onmouseover="bad" title'));
});


test("S06-U25：AC64 每处合法研究思路来源在报告块、Markdown、HTML 和 DOCX 同时带 Q 与文献编号", () => {
  const { data } = reportFixture(), legal = data.ideas.flatMap(g => g.items).filter(x => x.from === "doc" && x.quote);
  assert.ok(legal.length > 0, "必须有合法来源，不能空集合假通过");
  const blocks = reportBlocks(data), md = blocksToMarkdown(blocks), html = blocksToHtml(blocks), doc = inspectDocx(docxFromBlocks(blocks));
  const evidence = [];
  for (const idea of legal) {
    const q = idea.quote, docCode = q.key.split("_")[0], expected = `[${q.id}] [${docCode}]`;
    const matching = blocks.filter(b => b.text?.includes(idea.text) && b.text.includes("来自某篇文献的做法"));
    assert.equal(matching.length, 1, "按思路文字定位唯一报告条目：" + idea.name);
    assert.ok(matching[0].text.includes(expected + ` 第 ${q.page} 页`), "报告块缺双编号或正确页码");
    assert.ok(md.includes(markdownText(expected + ` 第 ${q.page} 页`)), "Markdown 缺对应 Q/文献编号");
    assert.ok(html.includes(expected), "HTML 预览缺对应 Q/文献编号");
    assert.ok(doc.text.includes(expected + ` 第 ${q.page} 页`), "DOCX 缺对应 Q/文献编号");
    evidence.push({ idea: idea.name, quoteId: q.id, docCode, page: q.page, expected, ok: true });
  }
  fs.writeFileSync(path.join(OUT, "ac64-unit-citations.json"), JSON.stringify(evidence, null, 2));
});
