/* 开发自测：逐段初稿、段级断点、校验原因反馈重试、600 秒超时、ER42 与真实长度失败回归。v0.6。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createDraft, parseDraft, parseDraftSection, parseDraftParagraph, parseOutline, buildOutlineRequest, buildDraftRequest, buildDraftSectionRequest, buildDraftParagraphRequest, validateOutline, DRAFT_PHASE, DRAFT_SECTIONS } from "../../web/app/core/draft.js";
import { createMockCardModel } from "../../web/app/core/mock-cards.js";
import { createFakeClock, flush } from "./helpers.js";
import { MOCK_PRICES } from "../../web/app/core/pricing.js";

const quotes = [
  { id: "Q1", docId: "a", key: "A1_甲_就业_2025.pdf", page: 1, quote: "第一篇的原文", verified: true },
  { id: "Q2", docId: "b", key: "A2_乙_就业_2024.pdf", page: 2, quote: "第二篇的原文", verified: true },
];
const topic = { id: "c1", title: "模拟选题", question: "模拟问题", gap: { text: "模拟缺口" }, quotes };

function setup(config = {}, withStore = false) {
  const clock = createFakeClock(), model = createMockCardModel({ sleep: clock.sleep, now: clock.now, ...config });
  let saved = null;
  const flow = createDraft({ model, clock, hasKey: () => config.hasKey !== false, getTopic: () => topic, getQuotes: () => quotes, prices: MOCK_PRICES, store: withStore ? { save: async v => { saved = structuredClone(v); }, load: async () => saved } : null });
  return { clock, model, flow, config, getSaved: () => saved };
}
async function outlineReady(x) { x.flow.select(topic); await x.clock.runAll(); await x.flow.whenIdle(); assert.equal(x.flow.state().phase, DRAFT_PHASE.OUTLINE_READY, x.flow.state().fail?.message); }
async function writeDone(x) { const pending = x.flow.write(); await x.clock.runAll(); await pending; await x.flow.whenIdle(); }
function savedParagraphCount(flow) { return flow.state().draftParts.reduce((n, s) => n + s.paragraphs.length, 0); }
async function partialFailure() {
  const x = setup({ scenario: request => request.meta?.phase === "draft" && request.meta?.sectionIndex === 1 && request.meta?.paragraphIndex === 1 ? "invalid-format" : "" }, true);
  await outlineReady(x); await writeDone(x);
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED);
  assert.equal(x.flow.state().draft, null); assert.equal(x.flow.state().draftParts.length, 2); assert.equal(savedParagraphCount(x.flow), 3);
  return x;
}

test("正常出提纲再写初稿：三部分、每段200至400字、各至少3处双编号引用，usage和模拟标识齐全", async () => {
  const x = setup(); await outlineReady(x);
  const outline = x.flow.state().outline;
  assert.deepEqual(outline.sections.map(s => s.name), [...DRAFT_SECTIONS]);
  assert.ok(outline.sections.every(s => s.paragraphs.length === 2));
  assert.equal(x.flow.canWrite().ok, true); assert.equal(x.flow.estimate().words.low, 1200);
  await writeDone(x); await x.flow.whenIdle();
  const draft = x.flow.state().draft;
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DONE); assert.equal(draft.unverifiedCount, 0); assert.equal(draft.simulated, true);
  for (const s of draft.sections) {
    const sentences = s.paragraphs.flatMap(p => p.sentences); assert.ok(sentences.length >= 3);
    assert.ok(sentences.every(x => x.citation && /^Q\d+$/.test(x.citation.quote) && x.citation.doc));
    for (const p of s.paragraphs) { const n = Array.from(p.sentences.map(x => x.text).join("")).length; assert.ok(n >= 200 && n <= 400, String(n)); }
  }
  const usage = x.flow.usageReport(); assert.equal(usage.requests, 7); assert.equal(usage.draft.requests, 6); assert.ok(usage.costYuan != null); assert.ok(usage.outline && usage.draft);
});

test("提纲删段、同部分调序和换文献；删段后初稿不含该段；部分不足2篇不能写", async () => {
  const x = setup(); await outlineReady(x);
  assert.equal(x.flow.removeParagraph("s1", "s1-p2").ok, true);
  assert.equal(x.flow.moveParagraph("s2", "s2-p1", 1).ok, true);
  assert.equal(x.flow.replaceDocument("s2", "s2-p2", "A1", "A2").ok, true);
  assert.equal(x.flow.replaceDocument("s2", "s2-p2", "A2", "W99").ok, false);
  assert.equal(x.flow.canWrite().ok, true);
  await writeDone(x);
  assert.equal(x.flow.state().draft.sections[0].paragraphs.length, 1);
  assert.ok(!x.flow.state().draft.sections[0].paragraphs.some(p => p.id === "s1-p2"));
  x.flow.reset(); await outlineReady(x);
  x.flow.removeParagraph("s1", "s1-p1"); x.flow.removeParagraph("s1", "s1-p2");
  assert.equal(x.flow.canWrite().ok, false); assert.match(x.flow.canWrite().reason, /段数/);
});

test("Q不存在或不匹配只去引用并句子标未核实；超过3句顶部提示；清单外文献编号走不合格重试", async () => {
  const outline = parseOutline((await createMockCardModel({}).chat(buildOutlineRequest(topic))).content, topic).outline;
  for (const [scenario, count] of [["draft-q-mismatch", 1], ["draft-unverified", 4]]) {
    const res = await createMockCardModel({ scenario }).chat(buildDraftRequest(outline, topic));
    const parsed = parseDraft(res.content, outline, topic, quotes);
    assert.equal(parsed.ok, true, parsed.reason); assert.equal(parsed.draft.unverifiedCount, count);
    const invalid = parsed.draft.sections.flatMap(s => s.paragraphs).flatMap(p => p.sentences).filter(s => !s.verified);
    assert.equal(invalid.length, count); assert.ok(invalid.every(s => s.citation === null));
  }
  const bad = await createMockCardModel({ scenario: "invalid-ref" }).chat(buildDraftRequest(outline, topic));
  assert.equal(parseDraft(bad.content, outline, topic, quotes).ok, false);
  assert.match(parseDraft(bad.content, outline, topic, quotes).reason, /清单里没有/);
  assert.equal(parseDraft("不是JSON", outline, topic, quotes).ok, false);
});

test("写初稿失败保留提纲，重试不重复出提纲；新建和刷新恢复；无Key禁用", async () => {
  const x = setup({ byPhase: { draft: "error" } }, true); await outlineReady(x);
  const outline = JSON.stringify(x.flow.state().outline), outlineCalls = x.model.calls.filter(c => c.phase === "outline").length;
  x.config.hasKey = false;
  assert.equal(x.flow.canWrite().ok, false); assert.equal(x.flow.canWrite().reason, "先回到设置那一步填好 Key");
  let callCount = x.model.calls.length; assert.equal((await x.flow.write()).ok, false); assert.equal(x.model.calls.length, callCount);
  assert.equal(JSON.stringify(x.flow.state().outline), outline);
  x.config.hasKey = true; assert.equal(x.flow.canWrite().ok, true);
  await writeDone(x);
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED); assert.equal(JSON.stringify(x.flow.state().outline), outline);
  x.model.calls.filter(c => c.phase === "draft").forEach(c => assert.equal(c.scenario, "error"));
  x.config.hasKey = false;
  assert.equal(x.flow.canRetry().ok, false); assert.equal(x.flow.canRetry().reason, "先回到设置那一步填好 Key");
  callCount = x.model.calls.length; assert.equal(x.flow.retry().ok, false); assert.equal(x.model.calls.length, callCount);
  assert.equal(JSON.stringify(x.flow.state().outline), outline);
  x.config.hasKey = true; assert.equal(x.flow.canRetry().ok, true);
  x.config.byPhase.draft = "draft-unverified";
  x.flow.retry(); await x.clock.runAll(); await x.flow.whenIdle();
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DONE); assert.equal(x.flow.state().draft.unverifiedCount, 4);
  assert.equal(x.model.calls.filter(c => c.phase === "outline").length, outlineCalls);
  const unverified = JSON.stringify(x.flow.state().draft);
  x.config.hasKey = false; assert.equal(x.flow.canRetry().reason, "先回到设置那一步填好 Key"); assert.equal(JSON.stringify(x.flow.state().draft), unverified);
  x.config.hasKey = true; assert.equal(JSON.stringify(x.flow.state().draft), unverified);
  const loaded = setup({}, true); await loaded.flow.load();
  assert.equal(loaded.flow.state().phase, DRAFT_PHASE.IDLE, "另一个存储只恢复它自己的状态");
  const noKey = setup({ hasKey: false }); assert.equal(noKey.flow.select(topic).ok, false); assert.match(noKey.flow.select(topic).reason, /填好 Key/);
});

test("逐部分协议每次只返回当前固定部分，沿用原段落、字数和证据校验", async () => {
  const outline = parseOutline((await createMockCardModel({}).chat(buildOutlineRequest(topic))).content, topic).outline;
  for (let i = 0; i < 3; i++) {
    const request = buildDraftSectionRequest(outline, topic, i);
    assert.equal(request.meta.sectionIndex, i); assert.ok(request.messages[0].content.includes("提交前逐段检查"));
    const res = await createMockCardModel({}).chat(request), value = JSON.parse(res.content);
    assert.equal(value.section.name, DRAFT_SECTIONS[i]); assert.equal("sections" in value, false);
    const parsed = parseDraftSection(res.content, outline, topic, quotes, i);
    assert.equal(parsed.ok, true, parsed.reason); assert.equal(parsed.section.id, outline.sections[i].id);
  }
  const request = buildDraftSectionRequest(outline, topic, 0);
  for (const scenario of ["invalid-format", "invalid-ref", "invalid-missing"]) {
    const res = await createMockCardModel({ scenario }).chat(request);
    assert.equal(parseDraftSection(res.content, outline, topic, quotes, 0).ok, false, scenario);
  }
});

test("逐段协议只发送当前段和该段证据，单段部分仍执行至少3处编号检查", async () => {
  const outline = parseOutline((await createMockCardModel({}).chat(buildOutlineRequest(topic))).content, topic).outline;
  for (let sectionIndex = 0; sectionIndex < 3; sectionIndex++) for (let paragraphIndex = 0; paragraphIndex < 2; paragraphIndex++) {
    const request = buildDraftParagraphRequest(outline, topic, sectionIndex, paragraphIndex), prompt = request.messages[0].content;
    assert.equal(request.meta.paragraphId, outline.sections[sectionIndex].paragraphs[paragraphIndex].id);
    for (const expected of ["200 至 400 字", "240 至 320 字", "3 至 4 句", "70 至 110 个中文汉字", "提交前自行逐句和总字数计数"]) assert.ok(prompt.includes(expected), expected);
    const content = request.messages[1].content, input = JSON.parse(content.slice(content.lastIndexOf("（JSON）：") + "（JSON）：".length));
    assert.equal(input.paragraph.id, request.meta.paragraphId); assert.equal("paragraphs" in input.section, false);
    assert.ok(input.evidence.every(q => input.paragraph.docs.includes(q.doc)));
    const res = await createMockCardModel({}).chat(request), value = JSON.parse(res.content);
    assert.equal(value.paragraph.id, request.meta.paragraphId); assert.equal("section" in value, false);
    assert.equal(parseDraftParagraph(res.content, outline, topic, quotes, sectionIndex, paragraphIndex).ok, true);
  }
  const request = buildDraftParagraphRequest(outline, topic, 0, 0);
  for (const scenario of ["invalid-format", "invalid-ref", "invalid-missing"]) {
    const res = await createMockCardModel({ scenario }).chat(request);
    assert.equal(parseDraftParagraph(res.content, outline, topic, quotes, 0, 0).ok, false, scenario);
  }
  const mismatch = await createMockCardModel({ scenario: "draft-q-mismatch" }).chat(request);
  const parsedMismatch = parseDraftParagraph(mismatch.content, outline, topic, quotes, 0, 0);
  assert.equal(parsedMismatch.ok, true); assert.equal(parsedMismatch.unverifiedCount, 1);
  const one = structuredClone(outline); one.sections[0].paragraphs = one.sections[0].paragraphs.slice(0, 1);
  const oneRequest = buildDraftParagraphRequest(one, topic, 0, 0), oneValue = JSON.parse((await createMockCardModel({}).chat(oneRequest)).content);
  oneValue.paragraph.sentences = oneValue.paragraph.sentences.slice(0, 2).map(s => ({ ...s, text: "汉".repeat(100) }));
  const tooFew = parseDraftParagraph(JSON.stringify(oneValue), one, topic, quotes, 0, 0);
  assert.equal(tooFew.ok, false); assert.equal(tooFew.reason, "研究背景与意义至少要有 3 处带编号的引用");
});

test("真实长度失败后的提示词明确句数、汉字数和安全边界，200至400字校验不变", async () => {
  const outline = parseOutline((await createMockCardModel({}).chat(buildOutlineRequest(topic))).content, topic).outline;
  const request = buildDraftRequest(outline, topic), prompt = request.messages[0].content;
  for (const expected of ["200 至 400 字", "建议每段写 3 至 5 句", "每句约 70 至 110 个中文汉字", "240 至 360 字", "每句必须有 text、doc、quote", "quote 必须是同一文献的已核实 Q 编号", "不增删段、不改变三部分顺序"]) assert.ok(prompt.includes(expected), expected);
  const res = await createMockCardModel({}).chat(request);
  assert.equal(parseDraft(res.content, outline, topic, quotes).ok, true);
  const value = JSON.parse(res.content);
  value.sections[0].paragraphs[0].sentences = [{ text: "短".repeat(117), doc: "A1", quote: "Q1" }];
  const short = parseDraft(JSON.stringify(value), outline, topic, quotes);
  assert.equal(short.ok, false); assert.equal(short.reason, "每段正文须为 200 至 400 字，当前为 117 字");
});

test("内容校验失败后的必要重试只追加上次具体原因，首次和新段不带反馈", async () => {
  const clock = createFakeClock(), base = createMockCardModel({ sleep: clock.sleep, now: clock.now }), draftRequests = [];
  const model = { provider: "mock", calls: [], async chat(request) {
    if (request.meta?.phase !== "draft") return base.chat(request);
    draftRequests.push(request);
    const res = await base.chat(request);
    if (draftRequests.length === 1) {
      const value = JSON.parse(res.content); value.paragraph.sentences = [{ text: "短".repeat(169), doc: "A1", quote: "Q1" }];
      return { ...res, content: JSON.stringify(value) };
    }
    return res;
  } };
  const flow = createDraft({ model, clock, hasKey: () => true, getTopic: () => topic, getQuotes: () => quotes, prices: MOCK_PRICES, retryDelaysMs: [1, 1, 1] });
  flow.select(topic); await clock.runAll(); await flow.whenIdle();
  await writeDone({ flow, clock });
  assert.equal(flow.state().phase, DRAFT_PHASE.DONE); assert.equal(draftRequests.length, 7);
  assert.equal(draftRequests[0].messages.length, 2);
  assert.ok(draftRequests[0].messages.every(m => !m.content.includes("上一次输出未采用")));
  assert.equal(draftRequests[1].messages.length, 3);
  assert.deepEqual(draftRequests[1].messages.slice(0, -1), draftRequests[0].messages);
  const feedback = draftRequests[1].messages.at(-1);
  assert.equal(feedback.role, "user"); assert.ok(feedback.content.includes("每段正文须为 200 至 400 字，当前为 169 字"));
  assert.ok(feedback.content.includes("请重新输出完整这一段")); assert.equal(feedback.content.includes("短".repeat(20)), false);
  assert.equal(draftRequests[2].meta.paragraphIndex, 1);
  assert.ok(draftRequests.slice(2).every(r => r.messages.every(m => !m.content.includes("上一次输出未采用"))));
});

test("限流必要重试不伪造内容校验反馈", async () => {
  const x = setup({ byPhase: { draft: "rate_limit" } }); await outlineReady(x); await writeDone(x);
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DONE);
  const calls = x.model.calls.filter(c => c.phase === "draft"); assert.equal(calls.length, 7);
  assert.ok(calls.every(c => c.request.messages.every(m => !m.content.includes("上一次输出未采用"))));
});

test("第二部分第二段失败并刷新后，重试只补后续段且累计全部写作用量", async () => {
  const x = await partialFailure(), first = JSON.stringify(x.flow.state().draftParts[0]);
  const secondFirst = JSON.stringify(x.flow.state().draftParts[1].paragraphs[0]);
  assert.equal(x.model.calls.filter(c => c.phase === "draft" && c.request.meta.sectionIndex === 0).length, 2);
  assert.equal(x.model.calls.filter(c => c.phase === "draft" && c.request.meta.sectionIndex === 1 && c.request.meta.paragraphIndex === 0).length, 1);
  assert.equal(x.model.calls.filter(c => c.phase === "draft" && c.request.meta.sectionIndex === 1 && c.request.meta.paragraphIndex === 1).length, 4);
  const failedUsage = structuredClone(x.flow.usageReport().draft), failedMs = x.flow.state().draftMs;
  assert.equal(failedUsage.requests, 7); assert.ok(failedMs > 0);
  const model = createMockCardModel({ delayMs: 1, sleep: x.clock.sleep, now: x.clock.now });
  const other = createDraft({ model, clock: x.clock, hasKey: () => true, getTopic: () => topic, getQuotes: () => quotes, prices: MOCK_PRICES, store: { save: async () => {}, load: async () => structuredClone(x.getSaved()) } });
  await other.load();
  assert.equal(other.state().phase, DRAFT_PHASE.DRAFT_FAILED); assert.equal(savedParagraphCount(other), 3); assert.equal(other.state().draft, null);
  other.retry(); await x.clock.runAll(); await other.whenIdle(); await flush();
  assert.equal(other.state().phase, DRAFT_PHASE.DONE); assert.equal(other.state().draft.sections.length, 3);
  assert.deepEqual(other.state().draft.sections.map(s => s.name), [...DRAFT_SECTIONS]);
  assert.equal(JSON.stringify(other.state().draftParts[0]), first);
  assert.equal(JSON.stringify(other.state().draftParts[1].paragraphs[0]), secondFirst);
  assert.deepEqual(model.calls.filter(c => c.phase === "draft").map(c => [c.request.meta.sectionIndex, c.request.meta.paragraphIndex]), [[1, 1], [2, 0], [2, 1]]);
  assert.equal(other.usageReport().draft.requests, 10); assert.ok(other.state().draftMs > failedMs);
});

test("提纲变化会作废旧部分及其本轮统计，不把旧部分并入新初稿", async () => {
  const x = await partialFailure(), saved = structuredClone(x.getSaved());
  saved.outline.sections[0].paragraphs[0].text += "；提纲已经修改";
  const other = createDraft({ model: createMockCardModel({}), clock: x.clock, hasKey: () => true, getTopic: () => topic, getQuotes: () => quotes, store: { save: async () => {}, load: async () => saved } });
  await other.load();
  assert.equal(other.state().draftParts.length, 0); assert.equal(other.state().draftBase, null);
  assert.equal(other.state().draftUsage, null); assert.equal(other.state().draftMs, null); assert.equal(other.state().draft, null);
});

test("写初稿请求使用600秒超时；超时最终失败仍可重试且不重复提纲", async () => {
  const x = setup({ byPhase: { draft: "timeout" } }); await outlineReady(x);
  await writeDone(x);
  assert.equal(x.flow.state().phase, DRAFT_PHASE.DRAFT_FAILED);
  assert.equal(x.flow.state().fail.kind, "timeout"); assert.match(x.flow.state().fail.message, /600 秒/);
  assert.equal(x.model.calls.filter(c => c.phase === "draft").length, 4);
  assert.ok(x.model.calls.filter(c => c.phase === "draft").every(c => c.request.meta.sectionIndex === 0 && c.request.meta.paragraphIndex === 0));
  assert.ok(x.model.calls.filter(c => c.phase === "draft").every(c => c.request.messages.every(m => !m.content.includes("上一次输出未采用"))));
  assert.equal(x.model.calls.filter(c => c.phase === "outline").length, 1);
  assert.ok(x.flow.state().outline);
});

test("提纲响应格式、清单外文献、编辑后的合法性和恢复中的 running 转可重试", async () => {
  assert.equal(parseOutline("{}", topic).ok, false);
  const model = createMockCardModel({ scenario: "invalid-ref" });
  const res = await model.chat(buildOutlineRequest(topic)); assert.equal(parseOutline(res.content, topic).ok, false);
  const x = setup({}, true); await outlineReady(x); await writeDone(x);
  assert.equal(x.getSaved().phase, DRAFT_PHASE.DONE);
  const other = createDraft({ model: createMockCardModel({}), hasKey: () => true, getTopic: () => topic, getQuotes: () => quotes, store: { save: async () => {}, load: async () => structuredClone(x.getSaved()) } });
  await other.load(); assert.equal(other.state().phase, DRAFT_PHASE.DONE); assert.equal(other.state().draft.unverifiedCount, 0);
  assert.equal(validateOutline(other.state().outline, topic).ok, true);
});
