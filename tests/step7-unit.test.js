/* v0.2（2026-12-04）：独立 Test 第四组；补 ER42 已有提纲/写作失败后清 Key。A 全程模拟，不读密钥、不联网。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeMark, makeMarksBackup, parseMarksBackup, restoreMarksBackup, clearMarks } from "../web/app/core/marks.js";
import { createMarksController } from "../web/app/ui/marks.js";
import { sha256Hex } from "../web/app/core/fingerprint.js";
import { abstractFromInverted, safeHttps, normalizeOpenAlexWork, parseOpenAlex, openAlexUrl, searchOpenAlex, OPENALEX_PAGE_SIZE } from "../web/app/core/openalex.js";
import { mockOpenAlexWorks, createMockOpenAlexFetch } from "../web/app/core/mock-openalex.js";
import { createSearchScreen } from "../web/app/ui/search-screen.js";
import { createIntake, MAX_FILES } from "../web/app/ui/files.js";
import { READ_STATUS } from "../web/app/core/pdf-text.js";
import { textPdf } from "./make-data.js";
import { parseOutline, validateOutline, parseDraft, buildOutlineRequest, buildDraftRequest, estimateDraft, createDraft, DRAFT_SECTIONS, DRAFT_PHASE, DRAFT_AI_NOTE, DRAFT_SCHOOL_NOTE } from "../web/app/core/draft.js";
import { createMockCardModel } from "../web/app/core/mock-cards.js";
import { MOCK_PRICES } from "../web/app/core/pricing.js";
import { draftOnlyBlocks, reportBlocks, blocksToMarkdown, blocksToHtml } from "../web/app/core/report.js";
import { createExportCenter } from "../web/app/core/export.js";
import { inspectDocx } from "./step6-docx-check.js";
import { PROJECT_DIR } from "./drive.js";

const OUT = path.join(PROJECT_DIR, "tests", "evidence", "step7-v0.2"); fs.mkdirSync(OUT, { recursive: true });
const FAKE_KEY = "sk-TESTSTEP7-NOT-REAL";
const QUOTES = [
  { id: "Q1", docId: "a", key: "A1_甲_就业一_2025.pdf", page: 1, quote: "第一篇原文", verified: true },
  { id: "Q2", docId: "b", key: "A2_乙_就业二_2024.pdf", page: 2, quote: "第二篇原文", verified: true },
  { id: "Q3", docId: "c", key: "A3_丙_就业三_2023.pdf", page: 3, quote: "第三篇原文", verified: true },
];
const TOPIC = { id: "c1", title: "独立测试选题", question: "测试问题", gap: { text: "测试缺口" }, quotes: QUOTES };
const TOPIC2 = { ...TOPIC, id: "c2", title: "另一个候选选题" };
const flush = () => new Promise(resolve => setImmediate(resolve));
function fakeClock() {
  let now = 0, seq = 0; const timers = [];
  const ordered = () => timers.sort((a, b) => a.at - b.at);
  return {
    delays: [],
    now: () => now,
    setTimer(fn, ms) { const id = ++seq; timers.push({ id, at: now + Math.max(0, Number(ms) || 0), fn }); this.delays.push(ms); return id; },
    clearTimer(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    sleep(ms) { return new Promise(resolve => this.setTimer(resolve, ms)); },
    async runAll() {
      for (let guard = 0; guard < 10000; guard++) {
        await flush(); const t = ordered()[0]; if (!t) { await flush(); if (!ordered()[0]) break; continue; }
        timers.shift(); now = t.at; t.fn(); await flush();
      }
      await flush();
    },
  };
}
function draftSetup(config = {}, saved = null) {
  const clock = fakeClock(), model = createMockCardModel({ ...config, sleep: clock.sleep, now: clock.now });
  let stored = saved;
  const flow = createDraft({ model, clock, hasKey: () => config.hasKey !== false, getTopic: id => id === TOPIC2.id ? TOPIC2 : TOPIC, getQuotes: () => QUOTES, prices: MOCK_PRICES,
    store: config.store === false ? null : { save: async v => { stored = structuredClone(v); }, load: async () => stored } });
  return { clock, model, flow, config, saved: () => stored };
}
async function outlineReady(x) { x.flow.select(TOPIC); await x.clock.runAll(); await x.flow.whenIdle(); assert.equal(x.flow.state().phase, DRAFT_PHASE.OUTLINE_READY, x.flow.state().fail?.message); }
async function writeDone(x) { const pending = x.flow.write(); await x.clock.runAll(); await pending; await x.flow.whenIdle(); }
async function validOutline() { const res = await createMockCardModel().chat(buildOutlineRequest(TOPIC)); const parsed = parseOutline(res.content, TOPIC); assert.equal(parsed.ok, true, parsed.reason); return parsed.outline; }
function memoryMarks() {
  const data = Object.create(null);
  return { data, marks: { all: () => structuredClone(data), get: k => structuredClone(data[k] || { tags: [], note: "", irrelevant: false }), set: async (k, v) => { data[k] = { ...(data[k] || {}), ...v }; }, remove: async k => { delete data[k]; } } };
}

test("S07-U01：标签备份只保留白名单字段，排除危险指纹、Key、正文和分析结果", () => {
  const normalized = normalizeMark({ tags: [" 重点 ", "重点", "", 3], note: "笔记", irrelevant: true, key: FAKE_KEY });
  assert.deepEqual(normalized, { tags: ["重点"], note: "笔记", irrelevant: true });
  const backup = makeMarksBackup({ abc: { ...normalized, bytes: "PDF", analysis: {}, apiKey: FAKE_KEY }, __proto__: { tags: ["坏"] } }, { abc: "A1.pdf" }, new Date("2026-12-04T00:00:00Z"));
  const text = JSON.stringify(backup);
  assert.equal(backup.kind, "fgm-tags-notes"); assert.equal(backup.version, 1); assert.equal(backup.marks.abc.name, "A1.pdf");
  assert.ok(!text.includes(FAKE_KEY) && !text.includes("PDF") && !text.includes("analysis") && !text.includes("apiKey"));
});

test("S07-U02：备份导入拒绝坏 JSON、错类型/版本、危险或非法指纹和错误字段", () => {
  for (const text of ["bad", "null", "{}", JSON.stringify({ kind: "fgm-tags-notes", version: 2, marks: {} })]) assert.throws(() => parseMarksBackup(text));
  for (const fp of ["__proto__", "constructor", "prototype", "带空格", "x".repeat(301)]) assert.throws(() => parseMarksBackup(JSON.stringify({ kind: "fgm-tags-notes", version: 1, marks: { [fp]: { tags: [], note: "", irrelevant: false } } })));
  for (const raw of [{ tags: "x", note: "", irrelevant: false }, { tags: [], note: 1, irrelevant: false }, { tags: [], note: "", irrelevant: "yes" }]) assert.throws(() => parseMarksBackup(JSON.stringify({ kind: "fgm-tags-notes", version: 1, marks: { abc: raw } })));
});

test("S07-U03：JSON 恢复逐篇写入，清空逐项删除且不碰其它存储", async () => {
  const store = memoryMarks(), other = { keep: true };
  const backup = makeMarksBackup({ a: { tags: ["甲"], note: "一", irrelevant: true }, b: { tags: ["乙"], note: "二", irrelevant: false } });
  assert.equal(await restoreMarksBackup(store, JSON.stringify(backup)), 2); assert.equal(store.data.a.note, "一");
  assert.equal(await clearMarks(store), 2); assert.deepEqual(Object.keys(store.data), []); assert.deepEqual(other, { keep: true });
});

test("S07-U04：管理控制器支持标签/笔记/筛选/不相关恢复；只读窗口不能改", async () => {
  const store = memoryMarks(), file = { id: "a", sha256: "fp", name: "A.pdf" }, irrelevant = [], live = {};
  const ctx = { store, S: { files: [file], readOnly: false }, fileById: () => file, analysis: { setIrrelevant: (id, on) => irrelevant.push([id, on]) }, frame: { act() {}, live(n, f) { live[n] = f; }, toast() {}, renderDrawer() {} } };
  globalThis.document = { addEventListener() {} };
  const ctl = createMarksController(ctx);
  await live.markTags({ id: "a" }, { value: "重点, 就业" }); await live.markNote({ id: "a" }, { value: "本机笔记" }); await live.markIrrelevant({ id: "a" }, { checked: true });
  assert.deepEqual(store.data.fp.tags, ["重点", "就业"]); assert.equal(store.data.fp.note, "本机笔记"); assert.equal(store.data.fp.irrelevant, true);
  assert.equal(ctl.matches(file, "重"), true); assert.equal(ctl.matches(file, "无"), false); assert.deepEqual(irrelevant, [["a", true]]);
  await live.markIrrelevant({ id: "a" }, { checked: false }); assert.equal(store.data.fp.irrelevant, false);
  ctx.S.readOnly = true; await live.markTags({ id: "a" }, { value: "不应写入" }); assert.deepEqual(store.data.fp.tags, ["重点", "就业"]);
  delete globalThis.document;
});

test("S07-U05：相同字节指纹相同，同名不同内容指纹不同", async () => {
  const a = new TextEncoder().encode("same"), b = new TextEncoder().encode("changed");
  assert.equal(await sha256Hex(a), await sha256Hex(new Uint8Array(a))); assert.notEqual(await sha256Hex(a), await sha256Hex(b));
});

test("S07-U06：OpenAlex URL 只有标准查询和 25 条，不带任何 Key", () => {
  const url = new URL(openAlexUrl(" artificial intelligence employment "));
  assert.equal(url.origin + url.pathname, "https://api.openalex.org/works"); assert.equal(url.searchParams.get("search"), "artificial intelligence employment");
  assert.equal(url.searchParams.get("per-page"), "25"); assert.deepEqual([...url.searchParams.keys()].sort(), ["per-page", "search"]);
  assert.ok(!/key|token|authorization/i.test(url.href)); assert.throws(() => openAlexUrl(" "));
});

test("S07-U07：inverted index 按实际位置还原文本、支持稀疏位置并拒绝非对象", () => {
  assert.equal(abstractFromInverted({ world: [3], Hello: [0], again: [2, 5], skipped: "bad" }), "Hello again world again");
  assert.equal(abstractFromInverted(null), ""); assert.equal(abstractFromInverted([]), "");
});

test("S07-U08：题录字段完整规范化，缺摘要为空，只允许 HTTPS 安全链接", () => {
  const w = normalizeOpenAlexWork({ id: "https://openalex.org/W1", display_name: "题", publication_year: 2024,
    authorships: [{ author: { display_name: "甲" } }, { author: { display_name: "乙" } }], primary_location: { source: { display_name: "期刊" }, landing_page_url: "http://bad" }, doi: "https://doi.org/10.1/x", abstract_inverted_index: { 摘要: [0] } });
  assert.deepEqual([w.title, w.authors, w.year, w.source, w.abstract, w.link], ["题", "甲、乙", "2024", "期刊", "摘要", "https://doi.org/10.1/x"]);
  assert.equal(normalizeOpenAlexWork({ id: "x", doi: "javascript:alert(1)" }).link, ""); assert.equal(safeHttps("javascript:alert(1)"), "");
});

test("S07-U09：30 条响应只取前 25 且保持相关度顺序；缺 id/link 不进入", () => {
  const works = Array.from({ length: 30 }, (_, i) => ({ id: "https://openalex.org/W" + i, title: "排名" + i, doi: "https://doi.org/" + i }));
  const parsed = parseOpenAlex({ results: works }); assert.equal(parsed.length, 25); assert.equal(parsed[0].title, "排名0"); assert.equal(parsed[24].title, "排名24");
  assert.equal(parseOpenAlex({ results: [{ id: "没有链接" }] }).length, 0); assert.throws(() => parseOpenAlex({}));
});

test("S07-U10：断网、429、HTTP 500、坏 JSON 各有明确中文错误且不带 Key", async () => {
  await assert.rejects(searchOpenAlex("x", { fetchImpl: async () => { throw new TypeError("offline"); } }), /网络断开.*不受影响/);
  await assert.rejects(searchOpenAlex("x", { fetchImpl: async () => ({ ok: false, status: 429 }) }), /调用次数超限.*稍后再试/);
  await assert.rejects(searchOpenAlex("x", { fetchImpl: async () => ({ ok: false, status: 500 }) }), /HTTP 500/);
  await assert.rejects(searchOpenAlex("x", { fetchImpl: async () => ({ ok: true, json: async () => ({ bad: true }) }) }), /读不出来/);
});

test("S07-U11：模拟检索明确标 simulated，支持 12 条、缺摘要、无结果、断网与 429", async () => {
  const normal = await searchOpenAlex("x", { fetchImpl: createMockOpenAlexFetch() });
  assert.equal(normal.length, 12); assert.ok(normal.every(x => x.simulated && x.abstract));
  const missing = await searchOpenAlex("x", { fetchImpl: createMockOpenAlexFetch({ scenario: "no-abstract" }) }); assert.equal(missing[0].abstract, "");
  assert.deepEqual(await searchOpenAlex("x", { fetchImpl: createMockOpenAlexFetch({ scenario: "empty" }) }), []);
  await assert.rejects(searchOpenAlex("x", { fetchImpl: createMockOpenAlexFetch({ scenario: "network" }) }), /网络断开/);
  await assert.rejects(searchOpenAlex("x", { fetchImpl: createMockOpenAlexFetch({ scenario: "rate_limit" }) }), /次数超限/);
  assert.equal(mockOpenAlexWorks(2)[0].simulated, true);
});

function searchHarness(delay = 30) {
  const S = { files: [{ id: "pdf", name: "原 PDF", status: READ_STATUS.TEXT }], readOnly: false }, acts = {}, binds = {}, lives = {};
  const ctx = { S, mock: true, analysis: { gapsGenerated: () => false }, searchFetch: createMockOpenAlexFetch({ delayMs: delay }), changed() {},
    frame: { act: (n, f) => acts[n] = f, bind: (n, f) => binds[n] = f, live: (n, f) => lives[n] = f, renderStep() {}, toast() {} } };
  globalThis.document = { getElementById: () => ({ value: "artificial intelligence employment" }) };
  const screen = createSearchScreen(ctx); return { S, ctx, acts, binds, lives, screen };
}

test("S07-U12：检索等待锁阻止重复提交，完成后保持 12 条原始相关度顺序", async () => {
  const h = searchHarness(); const first = h.screen.search(); const second = h.screen.search(); await first; await second;
  assert.equal(h.ctx.searchFetch.calls.length, 1); assert.equal(h.screen.snapshot().results.length, 12);
  assert.deepEqual(h.screen.snapshot().results.map(x => x.title), mockOpenAlexWorks(12).map(x => x.title));
  assert.ok(h.acts.searchOpenAlex && h.binds.searchPick && h.lives.searchQuery);
  delete globalThis.document;
});

test("S07-U13：勾选三篇加入题录清单，重复加入不重复；原 PDF 保留且无全文", async () => {
  const h = searchHarness(0); await h.screen.search();
  for (const r of h.screen.snapshot().results.slice(0, 3)) h.binds.searchPick({ id: r.id }, { checked: true });
  h.screen.addTitles(); h.screen.addTitles();
  const files = h.S.files.filter(x => x.status === READ_STATUS.TITLE_ONLY);
  assert.equal(files.length, 3); assert.equal(h.S.files[0].id, "pdf"); assert.ok(files.every(x => !x.bytes && x.pageCount === 0 && x.simulated));
  assert.ok(files.every(x => x.id.startsWith("openalex:") && x.reason.includes("没有全文"))); delete globalThis.document;
});

test("S07-U14：题录不占 60 个 PDF 名额；60 个全文时再新增会被拒绝", async () => {
  const full = Array.from({ length: 60 }, (_, i) => ({ id: "p" + i, name: `P${i}.pdf`, status: READ_STATUS.TEXT, sha256: "old" + i }));
  full.push({ id: "title", name: "题录", status: READ_STATUS.TITLE_ONLY, sha256: "openalex:x" });
  const ctx = { S: { files: full, readOnly: false }, frame: { toast() {} }, changed() {}, fileById(id) { return this.S.files.find(f => f.id === id); }, async saveDoc() {} };
  const intake = createIntake(ctx), file = { arrayBuffer: async () => new Uint8Array(textPdf(["Independent capacity test"])) };
  await intake.addFiles([{ name: "extra.pdf", size: 100, file }]); assert.equal(ctx.S.files.filter(f => f.status !== READ_STATUS.TITLE_ONLY).length, MAX_FILES);
  ctx.S.files.splice(0, 10); // 模拟十篇原 PDF 被移除，题录继续保留
  await intake.addFiles([{ name: "new.pdf", size: 100, file }]);
  assert.equal(ctx.S.files.filter(f => f.status !== READ_STATUS.TITLE_ONLY).length, 51); assert.ok(ctx.S.files.some(f => f.id === "title"));
});

test("S07-U15：提纲解析固定三部分、默认 2 段、保留合法双文献输入", async () => {
  const outline = await validOutline(); assert.deepEqual(outline.sections.map(x => x.name), [...DRAFT_SECTIONS]);
  assert.ok(outline.sections.every(s => s.paragraphs.length === 2 && s.paragraphs.every(p => p.text && p.docs.length >= 1)));
  const req = buildOutlineRequest(TOPIC); assert.equal(req.meta.phase, "outline"); assert.equal(req.thinking, false); assert.ok(req.messages[1].content.includes("Q3"));
});

test("S07-U16：提纲拒绝清单外、缺 docs、非中文、错部分、少于两段及非法响应", async () => {
  for (const scenario of ["invalid-ref", "invalid-missing"]) {
    const r = await createMockCardModel({ scenario }).chat(buildOutlineRequest(TOPIC)); assert.equal(parseOutline(r.content, TOPIC).ok, false);
  }
  for (const text of ["", "抱歉，我不能帮助你", "不是JSON", "{}"]) assert.equal(parseOutline(text, TOPIC).ok, false);
  const outline = await validOutline(); outline.sections[0].paragraphs.pop(); assert.equal(parseOutline(JSON.stringify({ sections: outline.sections }), TOPIC).ok, false);
  outline.sections.reverse(); assert.equal(validateOutline(outline, TOPIC).ok, false);
});

test("S07-U17：编辑只能删段/同部分调序/换已核实文献；最少段、每段一篇、每部分两篇均强制执行", async () => {
  const x = draftSetup(); await outlineReady(x);
  assert.equal(x.flow.moveParagraph("s1", "s1-p1", 1).ok, true); assert.equal(x.flow.moveParagraph("s1", "s1-p1", -2).ok, false);
  assert.equal(x.flow.removeParagraph("s1", "s1-p2").ok, true); assert.equal(x.flow.canWrite().ok, true);
  assert.equal(x.flow.replaceDocument("s2", "s2-p2", "A1", "W99").ok, false);
  assert.equal(x.flow.replaceDocument("s2", "s2-p2", "A1", "A2").ok, true);
  x.flow.removeParagraph("s1", "s1-p1"); assert.equal(x.flow.canWrite().ok, false); assert.match(x.flow.canWrite().reason, /段数/);
  const outline = await validOutline(); outline.sections[0].paragraphs[0].docs = []; assert.match(validateOutline(outline, TOPIC).reason, /每一段至少/);
  const one = await validOutline(); one.sections[0].paragraphs.forEach(p => p.docs = ["A1"]); assert.match(validateOutline(one, TOPIC).reason, /至少要有 2 篇/);
});

test("S07-U18：预计篇幅/时间随当前段数变化，模拟价格明确只用于流程", async () => {
  const outline = await validOutline(), first = estimateDraft(outline, MOCK_PRICES);
  assert.deepEqual(first.words, { low: 1200, high: 2400 }); assert.deepEqual(first.minutes, { low: 2, high: 3 }); assert.ok(first.cost.low < first.cost.high);
  outline.sections[0].paragraphs.pop(); const shorter = estimateDraft(outline, MOCK_PRICES);
  assert.equal(shorter.paragraphs, 5); assert.deepEqual(shorter.words, { low: 1000, high: 2000 }); assert.ok(shorter.cost.low < first.cost.low);
});

test("S07-U19：正常初稿三段、每段 200—400、每部分至少三次双编号且遵守每段文献限制", async () => {
  const x = draftSetup(); await outlineReady(x); const outline = structuredClone(x.flow.state().outline); await writeDone(x);
  const d = x.flow.state().draft; assert.equal(d.sections.length, 3); assert.equal(d.unverifiedCount, 0); assert.equal(d.simulated, true);
  for (const [i, s] of d.sections.entries()) {
    assert.ok(s.paragraphs.flatMap(p => p.sentences).filter(q => q.citation).length >= 3);
    for (const [j, p] of s.paragraphs.entries()) {
      const n = Array.from(p.sentences.map(q => q.text).join("")).length; assert.ok(n >= 200 && n <= 400, String(n));
      const allowed = new Set(outline.sections[i].paragraphs[j].docs);
      for (const sentence of p.sentences) {
        assert.ok(allowed.has(sentence.citation.doc)); const q = QUOTES.find(q => q.id === sentence.citation.quote);
        assert.equal(q.docId, sentence.citation.docId); assert.equal(q.verified, true); assert.equal(q.page, sentence.citation.page);
      }
    }
  }
  const usage = x.flow.usageReport(); assert.equal(usage.requests, 2); assert.ok(usage.costYuan != null && usage.outline && usage.draft);
});

test("S07-U20：无 Key 时选题、写初稿和重试均拒绝并保留原结果", async () => {
  const x = draftSetup({ hasKey: false }); assert.equal(x.flow.select(TOPIC).ok, false); assert.match(x.flow.select(TOPIC).reason, /先回到设置/);
  assert.equal((await x.flow.write()).ok, false); assert.equal(x.flow.retry().ok, false); assert.equal(x.flow.state().draft, null);
  const ready = draftSetup(); await outlineReady(ready); ready.config.hasKey = false; assert.equal((await ready.flow.write()).ok, false); assert.ok(ready.flow.state().outline);
});

test("S07-U21：写初稿失败保留提纲，重试只重做初稿并分别记录实际用量", async () => {
  const x = draftSetup({ byPhase: { draft: "error" } }); await outlineReady(x); const before = JSON.stringify(x.flow.state().outline);
  await writeDone(x); assert.equal(x.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED); assert.equal(JSON.stringify(x.flow.state().outline), before);
  assert.equal(x.model.calls.filter(c => c.phase === "draft").length, 4); x.config.byPhase.draft = "";
  x.flow.retry(); await x.clock.runAll(); await x.flow.whenIdle(); assert.equal(x.flow.state().phase, DRAFT_PHASE.DONE);
  assert.equal(x.model.calls.filter(c => c.phase === "outline").length, 1); assert.equal(x.flow.usageReport().outline.requests, 1); assert.equal(x.flow.usageReport().draft.requests, 1);
});

test("S07-U22：出提纲失败可重试；重试成功后才开始写初稿", async () => {
  const x = draftSetup({ byPhase: { outline: "error" } }); x.flow.select(TOPIC); await x.clock.runAll(); await x.flow.whenIdle();
  assert.equal(x.flow.state().phase, DRAFT_PHASE.OUTLINE_FAILED); assert.equal(x.flow.state().outline, null);
  x.config.byPhase.outline = ""; x.flow.retry(); await x.clock.runAll(); await x.flow.whenIdle(); assert.equal(x.flow.state().phase, DRAFT_PHASE.OUTLINE_READY);
  assert.equal(x.model.calls.filter(c => c.phase === "outline").length, 5); assert.equal(x.model.calls.filter(c => c.phase === "draft").length, 0);
});

test("S07-U23：写初稿每次使用 600 秒假时钟超时，四次失败可重试且不重复提纲", async () => {
  const x = draftSetup({ byPhase: { draft: "timeout" } }); await outlineReady(x); x.clock.delays.length = 0; await writeDone(x);
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED); assert.equal(x.flow.state().fail.kind, "timeout"); assert.match(x.flow.state().fail.message, /600 秒/);
  assert.equal(x.model.calls.filter(c => c.phase === "draft").length, 4); assert.equal(x.model.calls.filter(c => c.phase === "outline").length, 1);
  assert.ok(x.clock.delays.filter(x => x === 600000).length >= 4); assert.ok(x.flow.state().outline); assert.equal(x.flow.retry().ok, true);
});

test("S07-U24：Q 不存在/文献不匹配/不属该段只去该句引用；四句未核实保留原句并给顶部原句", async () => {
  const outline = await validOutline();
  for (const [scenario, count] of [["draft-q-mismatch", 1], ["draft-unverified", 4]]) {
    const res = await createMockCardModel({ scenario }).chat(buildDraftRequest(outline, TOPIC)); const parsed = parseDraft(res.content, outline, TOPIC, QUOTES);
    assert.equal(parsed.ok, true, parsed.reason); assert.equal(parsed.draft.unverifiedCount, count);
    const invalid = parsed.draft.sections.flatMap(s => s.paragraphs).flatMap(p => p.sentences).filter(s => !s.verified);
    assert.equal(invalid.length, count); assert.ok(invalid.every(s => s.text && s.citation === null));
  }
  const bad = await createMockCardModel({ scenario: "invalid-ref" }).chat(buildDraftRequest(outline, TOPIC));
  assert.equal(parseDraft(bad.content, outline, TOPIC, QUOTES).ok, false); assert.match(parseDraft(bad.content, outline, TOPIC, QUOTES).reason, /清单里没有/);
  const mismatch = await validOutline(); mismatch.sections[0].paragraphs[0].docs = ["A2", "A3"];
  const raw = await createMockCardModel().chat(buildDraftRequest(mismatch, TOPIC)); const value = JSON.parse(raw.content);
  value.sections[0].paragraphs[0].sentences[0].doc = "A1"; value.sections[0].paragraphs[0].sentences[0].quote = "Q1";
  const parsed = parseDraft(JSON.stringify(value), mismatch, TOPIC, QUOTES); assert.equal(parsed.draft.sections[0].paragraphs[0].sentences[0].citation, null);
});

test("S07-U25：初稿状态真实保存恢复，生成中刷新只转可重试而不伪造成功", async () => {
  const x = draftSetup(); await outlineReady(x); await writeDone(x); assert.equal(x.saved().phase, DRAFT_PHASE.DONE);
  const restored = draftSetup({}, x.saved()); await restored.flow.load(); assert.equal(restored.flow.state().phase, DRAFT_PHASE.DONE); assert.ok(restored.flow.state().draft);
  const running = structuredClone(x.saved()); running.phase = DRAFT_PHASE.DRAFT_RUNNING;
  const interrupted = draftSetup({}, running); await interrupted.flow.load(); assert.equal(interrupted.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED); assert.ok(interrupted.flow.state().outline);
});

test("S07-U26：改选已有初稿必须先确认；确认后旧提纲/初稿清除并为新选题出提纲", async () => {
  const x = draftSetup(); await outlineReady(x); await writeDone(x);
  const change = x.flow.select(TOPIC2); assert.equal(change.needConfirm, true); assert.equal(x.flow.state().topicId, "c1"); assert.ok(x.flow.state().draft);
  const accepted = x.flow.select(TOPIC2, { confirm: true }); assert.equal(accepted.ok, true); await x.clock.runAll(); await x.flow.whenIdle();
  assert.equal(x.flow.state().topicId, "c2"); assert.equal(x.flow.state().draft, null); assert.ok(x.flow.state().outline); assert.equal(x.flow.state().title, TOPIC2.title);
});

test("S07-U27：报告末尾为初稿；单独初稿只含初稿，并保留双编号、未核实、AI 与学校原句", async () => {
  const outline = await validOutline(), res = await createMockCardModel({ scenario: "draft-unverified" }).chat(buildDraftRequest(outline, TOPIC));
  const d = parseDraft(res.content, outline, TOPIC, QUOTES).draft, only = draftOnlyBlocks(d), md = blocksToMarkdown(only), text = JSON.stringify(only);
  assert.equal(only[0].text, "开题初稿"); assert.ok(text.includes(DRAFT_AI_NOTE) && text.includes(DRAFT_SCHOOL_NOTE));
  assert.ok(text.includes("[Q") && only.some(b => b.text.includes("【未核实】"))); assert.ok(!text.includes("主题概览") && !text.includes("研究缺口清单"));
  const full = reportBlocks({ generatedAt: "2026-12-04", N: 2, themes: [], gaps: [], topics: [], ideas: [], files: [], evidence: [], draft: d });
  const names = full.filter(b => b.type === "h1").map(b => b.text); assert.equal(names.at(-1), "七、开题初稿");
  const doc = inspectDocx((await import("../web/app/core/docx.js")).docxFromBlocks(only), { requiredText: [DRAFT_AI_NOTE, DRAFT_SCHOOL_NOTE, "【未核实】"] }); assert.ok(doc.text.includes("[Q"));
  fs.writeFileSync(path.join(OUT, "unit-draft.md"), md);
});

test("S07-U28：导出中心对总报告和单独初稿交付真实双格式字节，文件不含 Key", async () => {
  const outline = await validOutline(), raw = await createMockCardModel().chat(buildDraftRequest(outline, TOPIC)), draft = parseDraft(raw.content, outline, TOPIC, QUOTES).draft;
  const docs = [{ id: "a", name: QUOTES[0].key, card: { items: [] } }, { id: "b", name: QUOTES[1].key, card: { items: [] } }];
  const a = { state: () => ({ gaps: [], topics: [], quotes: QUOTES, N: 2 }), includedDocs: () => docs, isIncluded: () => true, effectiveTopics: () => [], doc: id => docs.find(d => d.id === id), on() {} };
  const ctx = { S: { files: docs, exported: false }, changed() {}, save() {}, frame: { renderTop() {}, go() {} } }, downloads = [];
  const flow = { state: () => ({ draft }), on() {} }, center = createExportCenter(ctx, { a, pipeline: {}, draftFlow: flow, download: async f => downloads.push({ ...f, data: Buffer.from(f.data) }) });
  assert.equal((await center.exportReport()).ok, true); assert.equal((await center.exportDraft()).ok, true);
  assert.deepEqual(downloads.map(x => x.name), ["文献分析报告.docx", "文献分析报告.md", "开题初稿.docx", "开题初稿.md"]);
  for (const file of downloads) assert.ok(!file.data.includes(Buffer.from(FAKE_KEY)));
  assert.ok(inspectDocx(downloads[2].data).text.includes("开题初稿"));
});

test("S07-U29：初稿和报告 HTML 对恶意模型文字只转义，不产生可执行节点", async () => {
  const outline = await validOutline(), raw = await createMockCardModel().chat(buildDraftRequest(outline, TOPIC)), value = JSON.parse(raw.content);
  value.sections[0].paragraphs[0].sentences[0].text += "<img src=x onerror=globalThis.bad=1>";
  const draft = parseDraft(JSON.stringify(value), outline, TOPIC, QUOTES), html = blocksToHtml(draftOnlyBlocks(draft.draft));
  assert.ok(html.includes("&lt;img src=x onerror=globalThis.bad=1&gt;")); assert.ok(!html.includes("<img"));
});

test("S07-U30：题录与已出卡片文献的分析/参考文献边界保持独立", async () => {
  const title = { id: "openalex:x", titleOnly: true, card: null, name: "开放题录" }, cards = [{ id: "a", card: { items: [] }, name: QUOTES[0].key }, { id: "b", card: { items: [] }, name: QUOTES[1].key }];
  const included = [...cards, title].filter(d => d.card && !d.titleOnly);
  assert.deepEqual(included.map(x => x.id), ["a", "b"]); assert.equal(title.card, null);
  const search = searchHarness(0); await search.screen.search(); const before = search.S.files.length;
  search.binds.searchPick({ id: search.screen.snapshot().results[0].id }, { checked: true }); search.screen.addTitles();
  assert.equal(search.S.files.length, before + 1); assert.equal(search.S.files[0].status, READ_STATUS.TEXT); delete globalThis.document;
});


test("S07-U31：已有提纲后清 Key，canWrite 禁用、核心请求不增，恢复后提纲保留且可继续", async () => {
  const x = draftSetup(); await outlineReady(x); const before = JSON.stringify(x.flow.state().outline), requests = x.model.calls.length;
  x.config.hasKey = false;
  assert.equal(x.flow.canWrite().ok, false); assert.match(x.flow.canWrite().reason, /^先回到设置那一步填好 Key$/);
  assert.equal((await x.flow.write()).ok, false); assert.equal(x.model.calls.length, requests); assert.equal(JSON.stringify(x.flow.state().outline), before);
  x.config.hasKey = true; assert.equal(x.flow.canWrite().ok, true); assert.equal(JSON.stringify(x.flow.state().outline), before);
});

test("S07-U32：写作失败后清 Key，canRetry/retry 均拒绝且不增发；恢复后重试不重复提纲", async () => {
  const x = draftSetup({ byPhase: { draft: "error" } }); await outlineReady(x); await writeDone(x);
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED);
  const before = JSON.stringify(x.flow.state().outline), requests = x.model.calls.length; x.config.hasKey = false;
  assert.equal(x.flow.canRetry().ok, false); assert.match(x.flow.canRetry().reason, /^先回到设置那一步填好 Key$/);
  assert.equal(x.flow.retry().ok, false); assert.equal(x.model.calls.length, requests); assert.equal(JSON.stringify(x.flow.state().outline), before);
  x.config.hasKey = true; x.config.byPhase.draft = ""; assert.equal(x.flow.canRetry().ok, true); x.flow.retry(); await x.clock.runAll(); await x.flow.whenIdle();
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DONE); assert.equal(x.model.calls.filter(c => c.phase === "outline").length, 1);
});
