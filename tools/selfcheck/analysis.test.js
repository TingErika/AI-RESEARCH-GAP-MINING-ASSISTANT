/* 自测：归类、缺口、选题的核心逻辑（04 的 TB112、TB113、TB114、TB116、TB119；P12、P13、P16、P17、P18、P25、P31、ER42、ER49）。时间用假时钟 */
import test from "node:test";
import assert from "node:assert/strict";
import { createAnalysis, GEN, GROUP } from "../../web/app/core/analysis.js";
import { createMockCardModel, SCENARIOS } from "../../web/app/core/mock-cards.js";
import { createFakeClock, flush } from "./helpers.js";
import { numberQuotes, buildGroupRequest, parseGroups, buildMergeRequest, parseMerges, buildGapRequest, parseGaps, filterGaps, buildTopicRequest, parseTopics, filterTopics, resolveIdeas, docKey, codeOf } from "../../web/app/core/analysis-prompt.js";
import { GAP_TYPES, TOPIC_FIELDS, IDEA_PARTS, supportScore, totalScore, parseDocName, findVersions, countSupport, sortTopics, pickReps, etaRange, MIN_GAP_DOCS, MIN_TOPIC_QUOTES } from "../../web/app/core/analysis-util.js";
import { CARD_ITEMS, NOT_FOUND } from "../../web/app/core/card-parse.js";

/* ---------- 假数据 ---------- */
/* 文件名里作者、题名都带着编号：免得几篇假文献被当成同一研究的不同版本（P12 按题名、作者、年份判） */
const mkDoc = (code, n = 5, { verified = n, titleOnly = false } = {}) => ({
  id: "d" + code, name: code + "_作者" + code + "_题名" + code + "_2025.pdf", titleOnly,
  card: titleOnly ? null : { items: CARD_ITEMS.map((item, i) => (i < verified ? { item, text: "（模拟）" + code + " 的" + item + "概括。", quote: code + " 原文第 " + (i + 1) + " 句。", page: i + 1, verified: true } : { item, text: "x", quote: NOT_FOUND, page: null, notFound: true, verified: false })), verifiedCount: verified },
});
const entry = d => ({ id: d.id, name: d.name, card: d.card, titleOnly: d.titleOnly });
const J = x => JSON.stringify(x);

function setup({ docs = [], byPhase = {}, scenario, hasKey = true, saved = null } = {}) {
  const clock = createFakeClock();
  const cfg = { scenario, byPhase, sleep: clock.sleep, now: clock.now };
  const model = createMockCardModel(cfg);
  const store = { data: saved, load: async () => store.data, save: async v => { store.data = structuredClone(v); } };
  const a = createAnalysis({ model, clock, retryDelaysMs: [1000, 1000, 1000], store, hasKey: () => hasKey });
  a.setDocs(docs.map(entry));
  return { a, model, clock, store, cfg };
}
const phases = model => model.calls.map(c => c.phase);
const finish = async (a, clock) => { await clock.runAll(); await flush(); await a.whenIdle(); await flush(); };
const byCode = (name) => name.split("_")[0];

/* ---------- analysis-util ---------- */
test("6.4 的固定文字：缺口 6 类、选题 7 项、研究思路 3 部分，一个字不改", () => {
  assert.deepEqual(GAP_TYPES, ["没人研究过的问题", "没研究过的对象或场景", "方法或数据的不足", "结论互相矛盾", "作者明确提出的前进方向", "原因和机制没弄清"]);
  assert.deepEqual(TOPIC_FIELDS, ["题目", "要回答的研究问题", "对应的缺口", "新意在哪里", "价值在哪里", "支撑文献及原文摘录", "难点与风险"]);
  assert.deepEqual(IDEA_PARTS, ["可能的数据或材料来源", "技术路线或研究设计", "主要难点"]);
});
test("P17「文献支撑」由程序算：5/4/3/2 分的规则，只来自 1 篇的是 0（不列出）；总分 = 35% + 35% + 30%", () => {
  assert.equal(supportScore(3, 5), 5); assert.equal(supportScore(4, 9), 5);
  assert.equal(supportScore(3, 3), 4); assert.equal(supportScore(3, 4), 4);
  assert.equal(supportScore(2, 4), 3); assert.equal(supportScore(2, 9), 3);
  assert.equal(supportScore(2, 3), 2);
  assert.equal(supportScore(1, 9), 0); assert.equal(supportScore(2, 2), 0); assert.equal(supportScore(3, 2), 0);
  assert.equal(totalScore(5, 5, 5), 5); assert.equal(totalScore(4, 3, 2), 3.1); assert.equal(totalScore(1, 1, 2), 1.3);
});
test("P12 疑似同一研究的不同版本：从文件名取编号、作者、题名、年份；W01 与 W02、W03 与 W05 要提示；题名相同但作者年份都对不上的不提示", () => {
  assert.deepEqual(parseDocName("W01_Brynjolfsson等_Canaries_in_the_Coal_Mine_2025.pdf"), { code: "W01", authors: "Brynjolfsson等", title: "Canaries in the Coal Mine", year: "2025" });
  assert.deepEqual(parseDocName("N17_大语言模型冲击与高等教育远期暴露率：测度方法、就业效应与满意度分析_2026.pdf").year, "2026");
  const names = ["W01_Brynjolfsson等_Canaries_in_the_Coal_Mine_2025.pdf", "W02_Brynjolfsson等_Canaries_2025年12月修订版.pdf", "W03_HumlumVestergaard_NBER33777_StillWaters_2026.pdf", "W05_HumlumVestergaard_BFI工作论文早期版_2025.pdf", "W09_张三_Canaries_in_the_Coal_Mine_2021.pdf"];
  const pairs = findVersions(names.map((n, i) => ({ id: "d" + i, name: n })));
  assert.deepEqual(pairs.map(p => [p.a.code, p.b.code]), [["W01", "W02"], ["W03", "W05"]], "W09 题名和 W01 一样，但作者、年份都对不上，不提示");
  const cs = countSupport(["d0", "d1", "d2", "d3", "d4"], pairs);
  assert.equal(cs.count, 3, "两对版本各只算 1 篇");
  assert.deepEqual(cs.groups, [["d0", "d1"], ["d2", "d3"], ["d4"]]);
  assert.equal(countSupport(["d4"], pairs).count, 1);
});
test("P16 主题按篇数从多到少，一样多按代表文献编号从小到大；代表文献是已核实最多的前 3 篇", () => {
  const info = { a: { verified: 2, code: "N10" }, b: { verified: 5, code: "N02" }, c: { verified: 4, code: "A1" }, d: { verified: 5, code: "B3" }, e: { verified: 1, code: "A2" }, f: { verified: 3, code: "A3" } };
  const sorted = sortTopics([{ id: "t1", docs: ["a", "b"] }, { id: "t2", docs: ["c", "d", "e"] }, { id: "t3", docs: ["f"] }], info);
  assert.deepEqual(sorted.map(t => t.id), ["t2", "t1", "t3"]);
  assert.deepEqual(sortTopics([{ id: "x", docs: ["c"] }, { id: "y", docs: ["f"] }], info).map(t => t.id), ["x", "y"], "A1 排在 A3 前");
  assert.deepEqual(pickReps([{ id: "a", verified: 2, code: "N10" }, { id: "b", verified: 5, code: "N02" }, { id: "c", verified: 4, code: "A1" }, { id: "d", verified: 5, code: "B3" }]).map(x => x.id), ["d", "b", "c"], "一样多的按编号从小到大：B3 在 N02 前");
  assert.deepEqual(pickReps([{ id: "a", verified: 0, code: "N10" }]).map(x => x.id), ["a"]);
});
test("P15 预计要等多久：第一次按篇数估（每 10 篇 1 分钟，最少 2 分钟）、选题 2 至 3 分钟；之后按上一次的实际用时", () => {
  assert.deepEqual(etaRange("gap", 5, null), [2, 2]); assert.deepEqual(etaRange("gap", 58, null), [6, 6]);
  assert.deepEqual(etaRange("topic", 58, null), [2, 3]);
  assert.deepEqual(etaRange("gap", 58, 150000), [3, 3]); assert.deepEqual(etaRange("topic", 58, 90000), [2, 2]);
});

/* ---------- analysis-prompt ---------- */
test("摘录编号：只有已核实的摘录才编号，编号 Q1、Q2…，带文献编号和页码", () => {
  const qs = numberQuotes([mkDoc("N01", 5), mkDoc("N02", 2)]);
  assert.deepEqual(qs.map(q => q.id), ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7"]);
  assert.equal(qs[5].code, "N02"); assert.equal(qs[0].item, "研究问题"); assert.equal(qs[0].page, 1);
  assert.equal(docKey("W01_x.pdf"), "W01_x"); assert.equal(codeOf("W01_Brynjolfsson等_Canaries_2025.pdf"), "W01"); assert.equal(codeOf("文献.pdf"), "文献");
});
test("归类请求：输入每篇的 5 项概括（不发自verify的摘录），题录文献只有 key；规则写明每篇只归 1 个主题、不漏、名称中文不超过 15 字", () => {
  const req = buildGroupRequest([mkDoc("N01"), { id: "t1", name: "A9_只有题录.pdf", titleOnly: true, card: null }]);
  const input = JSON.parse(req.messages[1].content.split("（JSON）：")[1]);
  assert.equal(input.length, 2); assert.equal(input[0].items.length, 5); assert.equal(input[0].items[0].item, "研究问题"); assert.equal("quote" in input[0].items[0], false);
  assert.equal(input[1].titleOnly, true);
  assert.equal(req.meta.phase, "group");
  assert.match(req.messages[0].content, /每篇文献只归入最贴近的 1 个主题，不能漏掉任何一篇/);
  assert.match(req.messages[0].content, /不超过 15 个字/);
});
test("解析归类：合格；引用清单外的文献、漏了一篇、一篇归到两个主题、主题名不是中文 → 不合格（自动重新请求）；主要结论只保留指到已核实摘录的", () => {
  const docs = [mkDoc("N01"), mkDoc("N02", 2), mkDoc("N03")];
  const k = n => docKey(n + "_作者" + n + "_题名" + n + "_2025.pdf");
  const good = { topics: [{ name: "人工智能与就业", docs: [k("N01"), k("N02")], conclusions: [{ text: "概括", key: k("N01"), item: 4 }, { text: "概括2", key: k("N02"), item: 5 }, { text: "x", key: "N99", item: 1 }] }, { name: "技能适配", docs: [k("N03")], conclusions: [] }], irrelevant: [k("N03")] };
  const p = parseGroups(J(good), docs);
  assert.equal(p.ok, true, p.reason);
  assert.equal(p.result.topics.length, 2);
  assert.deepEqual(p.result.topics[0].docs, ["dN01", "dN02"]);
  assert.equal(p.result.topics[0].conclusions.length, 1, "指到清单外的那条不要；N02 只有 2 条已核实，指到它第 5 项的那条也不要");
  assert.equal(p.result.topics[0].conclusions[0].quote, "N01 原文第 4 句。", "带上那条已核实的摘录和页码");
  assert.equal(p.result.topics[0].conclusions[0].page, 4);
  assert.deepEqual(p.result.irrelevant, ["dN03"]);
});
test("解析归类（续）：第 5 项没核实的结论不要", () => {
  const docs = [mkDoc("N01"), mkDoc("N02", 2)];
  const kk = n => docKey(n + "_作者" + n + "_题名" + n + "_2025.pdf");
  const r = parseGroups(J({ topics: [{ name: "主题", docs: [kk("N01"), kk("N02")], conclusions: [{ text: "a", key: kk("N02"), item: 5 }, { text: "b", key: kk("N02"), item: 2 }] }], irrelevant: [] }), docs);
  assert.equal(r.result.topics[0].conclusions.length, 1);
  assert.equal(r.result.topics[0].conclusions[0].itemIndex, 1);
});
test("解析归类：不合格的几种", () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const k = n => docKey(n + "_作者" + n + "_题名" + n + "_2025.pdf");
  assert.equal(parseGroups(J({ topics: [{ name: "甲", docs: [k("N01")], conclusions: [] }] }), docs).kind, "ASSIGN", "漏了两篇");
  assert.equal(parseGroups(J({ topics: [{ name: "甲", docs: [k("N01"), "N99.pdf"], conclusions: [] }, { name: "乙", docs: [k("N02"), k("N03")], conclusions: [] }] }), docs).kind, "REF");
  assert.equal(parseGroups(J({ topics: [{ name: "甲", docs: [k("N01")], conclusions: [] }, { name: "乙", docs: [k("N01"), k("N02"), k("N03")], conclusions: [] }] }), docs).kind, "ASSIGN");
  assert.equal(parseGroups(J({ topics: [{ name: "AI and jobs", docs: [k("N01"), k("N02"), k("N03")], conclusions: [] }] }), docs).kind, "LANGUAGE");
  assert.equal(parseGroups("不是 JSON", docs).kind, "FORMAT");
  assert.equal(parseGroups("", docs).kind, "EMPTY");
  assert.equal(parseGroups(J({ topics: [{ name: "甲甲甲甲甲甲甲甲甲甲甲甲甲甲甲甲甲甲甲甲", docs: [k("N01"), k("N02"), k("N03")], conclusions: [] }] }), docs).result.topics[0].name.length, 15, "名称超过 15 个字截到 15");
});
test("合并（P16）：from、to 必须是输入里的主题，不能自己并自己；并进另一个也要并掉的不合格", () => {
  const ts = [{ id: "t1", docs: [1] }, { id: "t2", docs: [1, 2] }, { id: "t3", docs: [3] }];
  assert.deepEqual(parseMerges(J({ merges: [{ from: "t1", to: "t2", reason: "最相近" }] }), ts).merges, [{ from: "t1", to: "t2", reason: "最相近" }]);
  assert.equal(parseMerges(J({ merges: [{ from: "t1", to: "t1" }] }), ts).kind, "REF");
  assert.equal(parseMerges(J({ merges: [{ from: "t9", to: "t2" }] }), ts).kind, "REF");
  assert.equal(parseMerges(J({ merges: [{ from: "t1", to: "t2" }, { from: "t2", to: "t3" }] }), ts).kind, "REF");
  assert.equal(buildMergeRequest(ts).meta.phase, "merge");
});
test("缺口请求和解析：类型必须在 6 类里、摘录编号必须存在；程序核对：支撑不到 2 篇的不列、疑似同一版本只算 1 篇、按支撑篇数排、写明 N", () => {
  const quotes = numberQuotes([mkDoc("W01"), mkDoc("W02"), mkDoc("N03")]);
  const topics = [{ id: "t1", docs: ["dW01", "dW02", "dN03"] }, { id: "t2", docs: [] }];
  const req = buildGapRequest({ topics, quotes, direction: "AI 在制造业的效果", N: 3 });
  assert.equal(req.meta.phase, "gap");
  assert.match(req.messages[1].content, /使用者的研究方向（优先考虑）：AI 在制造业的效果/);
  const input = JSON.parse(req.messages[1].content.split("（JSON）：")[1]);
  assert.equal(input[0].quotes.length, 15);
  const raw = { gaps: [{ topic: "t1", text: "缺口甲", type: GAP_TYPES[0], quotes: ["Q1", "Q6"] }, { topic: "t1", text: "缺口乙", type: GAP_TYPES[1], quotes: ["Q11", "Q1", "Q6"] }, { topic: "t1", text: "只有一篇", type: GAP_TYPES[2], quotes: ["Q1", "Q2"] }] };
  const p = parseGaps(J(raw), { topics, quotes });
  assert.equal(p.ok, true, p.reason);
  const pairs = findVersions([{ id: "dW01", name: "W01_Brynjolfsson等_Canaries_in_the_Coal_Mine_2025.pdf" }, { id: "dW02", name: "W02_Brynjolfsson等_Canaries_2025年12月修订版.pdf" }, { id: "dN03", name: "N03_x_2025.pdf" }]);
  const g = filterGaps(p.gaps, { quotes, topics, pairs, N: 3 });
  assert.deepEqual(g.map(x => x.text), ["缺口乙"], "缺口甲的支撑是 W01、W02（同一研究的两个版本），只算 1 篇，不列；只有一篇的那个也不列");
  assert.equal(g[0].supportCount, 2, "W01、W02 算 1 篇，加 N03 共 2 篇"); assert.equal(g[0].N, 3); assert.equal(g[0].id, "g1");
  assert.deepEqual(g[0].quotes.map(q => q.id), ["Q11", "Q1", "Q6"]);
  assert.deepEqual(g[0].dupGroups, [["dW01", "dW02"]]);
  const noPairs = [];
  const g2 = filterGaps(p.gaps, { quotes, topics, pairs: noPairs, N: 3 });
  assert.deepEqual(g2.map(x => x.text), ["缺口乙", "缺口甲"], "支撑 3 篇的排在 2 篇的前面");
  assert.equal(parseGaps(J({ gaps: [{ topic: "t1", text: "甲", type: "随便", quotes: ["Q1", "Q6"] }] }), { topics, quotes }).kind, "TYPE");
  assert.equal(parseGaps(J({ gaps: [{ topic: "t1", text: "甲", type: GAP_TYPES[0], quotes: ["Q1", "Q999"] }] }), { topics, quotes }).kind, "QUOTE");
  assert.equal(parseGaps(J({ gaps: [{ topic: "t1", text: "English text", type: GAP_TYPES[0], quotes: ["Q1", "Q6"] }] }), { topics, quotes }).kind, "LANGUAGE");
  assert.deepEqual(parseGaps(J({ gaps: [] }), { topics, quotes }).gaps, []);
});
const topicRaw = (gapId, qs, over = {}) => ({ gap: gapId, title: "题目", question: "问题", noveltyText: "新意", valueText: "价值", risks: "风险", quotes: qs, novelty: 4, noveltyReason: "理由", value: 3, valueReason: "理由", ideas: [{ text: "一", quote: qs[0] }, { text: "二", quote: null }, { text: "三", quote: "nope" }], rankReason: "排序理由", ...over });
test("选题解析和核对：7 项没有空项、分数 1 至 5、摘录存在、缺口存在；文献支撑由程序算；一条缺口最多 2 个；按总分排；研究思路的出处", () => {
  const quotes = numberQuotes([mkDoc("N01"), mkDoc("N02"), mkDoc("N03")]);
  const gaps = filterGaps(parseGaps(J({ gaps: [{ topic: "t", text: "甲", type: GAP_TYPES[0], quotes: ["Q1", "Q6"] }, { topic: "t", text: "乙", type: GAP_TYPES[1], quotes: ["Q6", "Q11"] }] }), { topics: [{ id: "t" }], quotes }).gaps, { quotes, topics: [{ id: "t" }], pairs: [], N: 3 });
  assert.equal(gaps.length, 2);
  const req = buildTopicRequest({ gaps, quotes, direction: "", N: 3 });
  assert.equal(req.meta.phase, "topic");
  const ok = parseTopics(J({ topics: [topicRaw("g1", ["Q1", "Q2", "Q6"]), topicRaw("g1", ["Q1", "Q6", "Q11"], { novelty: 5 }), topicRaw("g2", ["Q1", "Q6", "Q11", "Q15"])] }), { gaps, quotes });
  assert.equal(ok.ok, true, ok.reason);
  const ts = filterTopics(ok.topics, { quotes, gaps, pairs: [] });
  assert.equal(ts.length, 3);
  assert.deepEqual(ts.map(t => t.support), [4, 4, 2], "3 篇 3 条是 4 分；3 篇 4 条也是 4 分；2 篇 3 条是 2 分");
  assert.equal(ts[0].total, 4, "5×0.35+3×0.35+4×0.3 = 4.0 排第一");
  assert.equal(ts[0].rank, 1);
  assert.equal(ts[0].gap.text, "甲");
  assert.equal(ts.filter(t => t.gapId === "g1").length, 2);
  const ideas = resolveIdeas(ts[0], quotes);
  assert.deepEqual(ideas.map(x => x.from), ["doc", "ai", "unverified"], "quote 写了不存在编号的去掉出处并标未核实，不冒充 AI 推测");
  assert.equal(ideas[2].unverified, true);
  assert.equal(ideas[2].status, "未核实");
  assert.equal(ideas[2].quote, null);
  assert.equal(ideas[0].quote.id, ts[0].quoteIds[0]);
  /* 一条缺口最多 2 个：第三个被挤掉 */
  const four = filterTopics(parseTopics(J({ topics: [1, 2, 3].map(() => topicRaw("g1", ["Q1", "Q6", "Q11"])) }), { gaps, quotes }).topics, { quotes, gaps, pairs: [] });
  assert.equal(four.length, 2);
  /* 不合格的几种 */
  assert.equal(parseTopics(J({ topics: [topicRaw("g1", ["Q1", "Q6", "Q11"], { risks: "" }) ] }), { gaps, quotes }).kind, "MISSING");
  assert.equal(parseTopics(J({ topics: [topicRaw("g1", ["Q1", "Q6", "Q11"], { novelty: 6 }) ] }), { gaps, quotes }).kind, "SCORE");
  assert.equal(parseTopics(J({ topics: [topicRaw("g1", ["Q1", "Q6", "Q999"]) ] }), { gaps, quotes }).kind, "QUOTE");
  assert.equal(parseTopics(J({ topics: [topicRaw("g99", ["Q1", "Q6", "Q11"]) ] }), { gaps, quotes }).kind, "REF");
  assert.equal(parseTopics(J({ topics: [topicRaw("g1", ["Q1", "Q6", "Q11"], { ideas: [{ text: "a", quote: null }] }) ] }), { gaps, quotes }).kind, "MISSING");
  /* 只来自 1 篇的候选不列出 */
  const one = filterTopics(parseTopics(J({ topics: [topicRaw("g1", ["Q1", "Q2", "Q3"])] }), { gaps, quotes }).topics, { quotes, gaps, pairs: [] });
  assert.equal(one.length, 0);
});

/* ---------- analysis.js 流程 ---------- */
test("归类（TB112）：模型按主题分，带主要结论；按篇数排、代表文献不超过 3 篇；只有 1 篇的主题让模型合并（P16）", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03"), mkDoc("N04"), mkDoc("N05"), mkDoc("N06")];
  const { a, model, clock } = setup({ docs });
  const gp = a.group();
  await finish(a, clock);
  await gp;
  const s = a.snapshot();
  assert.equal(s.grouping.status, "done", JSON.stringify(s.grouping.fail));
  assert.ok(s.topics.length >= 2 && s.topics.length <= 10, "主题数 " + s.topics.length);
  assert.ok(s.topics.every(t => t.docs.length >= 1 && t.name.length <= 15));
  assert.ok(s.topics.every(t => t.reps.length <= 3));
  assert.ok(s.topics.every(t => t.conclusions <= 3), "主要结论最多 3 条");
  assert.ok(a.state().grouping.topics.every(t => (t.conclusions || []).every(c => c.docId && c.quote && c.page)), "每条主要结论带已核实的摘录和页码");
  assert.ok(phases(model).includes("group"));
  assert.equal(s.grouping.topics + s.grouping.merged >= s.topics.length, true);
  const names = s.included.map(byCode);
  assert.deepEqual([...names].sort(), ["N01", "N02", "N03", "N04", "N05", "N06"], "默认全部纳入（每一项都有默认值）");
});
test("确认屏的操作（P13、P25、P32）：剔除、移到已有主题、新建主题、空主题自动消失、不能改名称、不相关的默认剔除和「全部恢复纳入」", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03"), mkDoc("N04")];
  const { a, clock } = setup({ docs, byPhase: { group: SCENARIOS.IRRELEVANT } });
  const gp = a.group(); await finish(a, clock); await gp;
  let s = a.snapshot();
  assert.equal(s.irrelevant.length, 1, "模拟把最后一篇标成不相关");
  assert.ok(s.excluded.some(n => n.startsWith("N04_")), "不相关的默认剔除");
  assert.equal(a.effectiveTopics().length, 2);
  const nt = a.createTopic("  新建的主题名字 ");
  assert.equal(nt.ok, true); assert.equal(nt.name, "新建的主题名字");
  assert.equal(a.createTopic("").ok, false); assert.equal(a.createTopic("English").ok, false);
  assert.equal(a.move("dN01", nt.id).ok, true);
  assert.equal(a.move("dN01", "nope").ok, false);
  s = a.snapshot();
  assert.equal(s.topics.length, 3);
  const moved = s.topics.find(t => t.id === nt.id);
  assert.deepEqual(moved.docs, ["N01_作者N01_题名N01_2025.pdf"]);
  assert.equal(moved.userMade, true);
  /* 把剩下的都移走：原来的两个主题自动消失 */
  for (const id of ["dN02", "dN03", "dN04"]) a.move(id, nt.id);
  assert.equal(a.effectiveTopics().length, 1);
  /* 剔除一篇 */
  assert.equal(a.exclude("dN02", true).ok, true);
  assert.ok(a.snapshot().excluded.some(n => n.startsWith("N02")));
  a.restoreAll();
  s = a.snapshot();
  assert.equal(s.irrelevant.length, 0);
  assert.ok(!s.excluded.some(n => n.startsWith("N04")), "全部恢复纳入以后不相关的那篇也回来了");
});
test("确认以后连续生成缺口和选题（TB113、TB114、TB116）：每条缺口至少 2 篇支撑、都写明类型和 N、按支撑排；选题 3 至 5 个、7 项齐全、每条缺口最多 2 个；期间状态依次是 gap、topic、done", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03"), mkDoc("N04"), mkDoc("N05"), mkDoc("N06")];
  const { a, model, clock, store } = setup({ docs });
  const gp = a.group(); await finish(a, clock); await gp;
  a.setDirection("人工智能在制造业的效果");
  const cp = a.confirm();
  assert.equal(a.state().phase, GEN.GAP);
  assert.equal(a.footState(5)[2], false); assert.match(a.footState(5)[3], /正在生成缺口/);
  await finish(a, clock);
  const c = await cp;
  assert.equal(c.ok, true, c.reason);
  const st = a.state();
  assert.equal(st.phase, GEN.DONE, JSON.stringify(st.fail));
  assert.deepEqual(phases(model).filter(x => x !== "card"), ["group", "gap", "topic"]);
  assert.equal(st.N, 6);
  assert.ok(st.gaps.length >= 1);
  for (const g of st.gaps) {
    assert.ok(g.supportCount >= MIN_GAP_DOCS, g.text);
    assert.ok(GAP_TYPES.includes(g.type));
    assert.equal(g.N, 6);
    assert.ok(g.quotes.length >= 2 && g.quotes.every(q => q.quote && q.page && q.docId));
    assert.ok(new Set(g.docs).size >= MIN_GAP_DOCS);
  }
  assert.ok(st.gaps.every((g, i) => i === 0 || st.gaps[i - 1].supportCount >= g.supportCount), "按支撑篇数从多到少");
  assert.equal(a.footState(5)[2], true); assert.equal(a.footState(4)[2], true);
  assert.ok(st.topics.length >= 1 && st.topics.length <= 5, "选题 " + st.topics.length);
  for (const t of st.topics) {
    for (const f of ["title", "question", "noveltyText", "valueText", "risks"]) assert.ok(t[f], f);
    assert.ok(t.novelty >= 1 && t.novelty <= 5 && t.value >= 1 && t.value <= 5);
    assert.ok(t.quotes.length >= MIN_TOPIC_QUOTES && t.quotes.every(q => q.quote));
    assert.ok(t.support >= 2 && t.total >= 1 && t.total <= 5);
    assert.ok(t.gap, "每个选题对应 1 条缺口");
    assert.equal(t.ideas.length, 3);
  }
  assert.ok(st.topics.every((t, i) => i === 0 || st.topics[i - 1].total >= t.total));
  assert.ok(store.data && store.data.gaps && store.data.gaps.length === st.gaps.length, "结果存下来了");
  assert.ok(a.usageReport().requests >= 3, "用量记了");
});
test("改了确认内容只重算后半段（TB116、AC36）：剔除 2 篇再确认，只重新发缺口和选题的请求，归类不重做；结果里不再有这 2 篇；重算进行中不能点确认", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03"), mkDoc("N04"), mkDoc("N05"), mkDoc("N06")];
  const { a, model, clock } = setup({ docs, byPhase: { topic: SCENARIOS.TOPICS_FEW } });
  const gp = a.group(); await finish(a, clock); await gp;
  const cp = a.confirm(); await finish(a, clock); await cp;
  const before = phases(model).length;
  const groupsBefore = phases(model).filter(x => x === "group").length;
  a.exclude("dN05", true); a.exclude("dN06", true);
  assert.equal(a.state().dirty, true, "改了以后标成还没重算");
  assert.match(a.footState(5)[3], /确认内容改过/);
  const r = a.confirm();
  assert.equal(a.busy(), true, "确认以后立刻进入重算");
  assert.equal(a.canConfirm().ok, false); assert.match(a.canConfirm().reason, /正在重算/);
  assert.equal((await a.confirm()).ok, false);
  await finish(a, clock);
  assert.equal((await r).ok, true);
  const st = a.state();
  assert.equal(phases(model).filter(x => x === "group").length, groupsBefore, "归类没有重做");
  assert.deepEqual(phases(model).slice(before).filter(x => x !== "card"), ["gap", "topic"]);
  assert.equal(st.N, 4);
  assert.ok(st.gaps.every(g => g.docs.every(id => id !== "dN05" && id !== "dN06")));
  assert.ok(st.topics.every(t => t.docs.every(id => id !== "dN05" && id !== "dN06")));
  assert.equal(st.dirty, false);
});
test("能用的文献太少（P31、AC77）：只纳入 1 篇时不能确认，写明原因；2 至 4 篇提示「文献很少」但可以；没有 Key 时不能点（ER42）", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a } = setup({ docs });
  a.exclude("dN02", true); a.exclude("dN03", true);
  let c = a.canConfirm();
  assert.equal(c.ok, false); assert.match(c.reason, /至少要有 2 篇有全文的文献才能找缺口（现在纳入了 1 篇）/);
  assert.equal((await a.confirm()).ok, false);
  a.exclude("dN03", false);
  c = a.canConfirm();
  assert.equal(c.ok, true); assert.match(c.reason, /文献很少/);
  const b = setup({ docs, hasKey: false });
  assert.equal(b.a.canConfirm().ok, false); assert.equal(b.a.canConfirm().reason, "先回到设置那一步填好 Key");
  assert.equal((await b.a.confirm()).ok, false);
});
test("出错（ER49、P10、P38）：找缺口超时 → 自动重新请求 3 次（间隔用注入的）仍失败 → gap-failed，说明原因；「重试」从缺口接着做并成功", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a, model, clock, cfg } = setup({ docs, byPhase: { gap: SCENARIOS.TIMEOUT } });
  const gp = a.group(); await finish(a, clock); await gp;
  const cp = a.confirm();
  await finish(a, clock); await cp;
  const st = a.state();
  assert.equal(st.phase, GEN.GAP_FAILED);
  assert.equal(st.fail.step, "gap");
  assert.match(st.fail.info.message, /超过 180 秒没有返回/);
  assert.equal(phases(model).filter(x => x === "gap").length, 4);
  assert.equal(a.footState(5)[2], false); assert.match(a.footState(5)[3], /生成缺口失败，点「重试」/);
  /* 场景按请求种类存在模拟接口的配置对象里：改掉它再重试 */
  cfg.byPhase = {};
  const r = a.retry();
  await finish(a, clock);
  assert.equal((await r).ok, true);
  assert.equal(a.state().phase, GEN.DONE, JSON.stringify(a.state().fail));
});
test("出错：出选题返回的内容不合格（缺项）→ 重新请求 3 次仍不合格 → topic-failed，缺口还在；「重试」只重做出选题，不重做缺口", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a, model, clock, cfg } = setup({ docs, byPhase: { topic: SCENARIOS.INVALID_MISSING } });
  const gp = a.group(); await finish(a, clock); await gp;
  const cp = a.confirm(); await finish(a, clock); await cp;
  const st = a.state();
  assert.equal(st.phase, GEN.TOPIC_FAILED);
  assert.equal(st.fail.step, "topic");
  assert.match(st.fail.info.message, /缺了必填的项/);
  assert.ok(st.gaps && st.gaps.length >= 1, "缺口清单还在");
  const gapsCalls = phases(model).filter(x => x === "gap").length;
  const topicCalls = phases(model).filter(x => x === "topic").length;
  assert.equal(topicCalls, 4);
  cfg.byPhase.topic = "";
  const r = a.retry();
  await finish(a, clock);
  assert.equal((await r).step, "topic");
  assert.equal(a.state().phase, GEN.DONE);
  assert.equal(phases(model).filter(x => x === "gap").length, gapsCalls, "缺口没有重做");
  assert.equal(phases(model).filter(x => x === "topic").length, 5);
});
test("出错：限流一次后正常（自动等待、重新请求）、接口报错 3 次仍不行、网络断开、拒答、返回空、格式读不出来、编造引用：各按类别失败，说明用 04 的原句", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const cases = [[SCENARIOS.RATE_LIMIT, GEN.DONE, null, 2], [SCENARIOS.ERROR, GEN.GAP_FAILED, /模型接口报错/, 4], [SCENARIOS.NETWORK, GEN.GAP_FAILED, /网络断开/, 4], [SCENARIOS.REFUSE, GEN.GAP_FAILED, /模型拒答/, 4], [SCENARIOS.EMPTY, GEN.GAP_FAILED, /返回空的内容/, 4], [SCENARIOS.INVALID_FORMAT, GEN.GAP_FAILED, /格式读不出来/, 4], [SCENARIOS.INVALID_FABRICATED, GEN.GAP_FAILED, /不存在或未核实的摘录/, 4], [SCENARIOS.QUOTA, GEN.GAP_FAILED, /厂商限制了调用次数/, 4]];
  for (const [sc, phase, msg, calls] of cases) {
    const { a, model, clock } = setup({ docs, byPhase: { gap: sc } });
    const gp = a.group(); await finish(a, clock); await gp;
    const cp = a.confirm(); await finish(a, clock); await cp;
    assert.equal(a.state().phase, phase, sc + " " + JSON.stringify(a.state().fail));
    if (msg) assert.match(a.state().fail.info.message, msg, sc);
    assert.equal(phases(model).filter(x => x === "gap").length, calls, sc);
  }
});
test("空结果和候选不足（P15 ④、P18）：一条合格缺口也没有 → gaps 是空数组、选题也是空、页面话由界面给；只出 1 个候选时照实给 1 个", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  let x = setup({ docs, byPhase: { gap: SCENARIOS.GAPS_EMPTY } });
  const gp = x.a.group(); await finish(x.a, x.clock); await gp;
  const cp = x.a.confirm(); await finish(x.a, x.clock); await cp;
  assert.equal(x.a.state().phase, GEN.DONE);
  assert.deepEqual(x.a.state().gaps, []);
  assert.deepEqual(x.a.state().topics, []);
  assert.equal(phases(x.model).includes("topic"), false, "没有缺口就不发选题请求");
  x = setup({ docs, byPhase: { topic: SCENARIOS.TOPICS_FEW } });
  const gp2 = x.a.group(); await finish(x.a, x.clock); await gp2;
  const cp2 = x.a.confirm(); await finish(x.a, x.clock); await cp2;
  assert.equal(x.a.state().phase, GEN.DONE);
  assert.equal(x.a.state().topics.length, 1);
});
test("证据太少的文献不当支撑（P39）：已核实不到 3 条的那篇不进缺口和选题的支撑，但仍出现在归类里", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03"), mkDoc("N04", 5, { verified: 2 })];
  const { a, clock } = setup({ docs });
  const gp = a.group(); await finish(a, clock); await gp;
  assert.ok(a.snapshot().topics.some(t => t.docs.some(n => n.startsWith("N04"))));
  const cp = a.confirm(); await finish(a, clock); await cp;
  assert.equal(a.state().N, 4, "N 数的是纳入并出了卡片的篇数");
  assert.ok(a.state().gaps.every(g => !g.docs.includes("dN04")));
  assert.ok(a.state().quotes.every(q => q.docId !== "dN04"));
});
test("归类失败：说明原因，可以重试归类；确认屏不能确认；页面重新加载恢复（存下来的结果、改过的归类和剔除）", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a, model, clock, store, cfg } = setup({ docs, byPhase: { group: SCENARIOS.ERROR } });
  const gp = a.group(); await finish(a, clock); await gp;
  assert.equal(a.state().grouping.status, GROUP.FAILED);
  assert.match(a.state().grouping.fail.message, /模型接口报错/);
  assert.equal(a.canConfirm().ok, true, "归类失败不挡着确认（确认屏按「未归类」显示）");
  cfg.byPhase.group = "";
  const r = a.retry();
  await finish(a, clock);
  assert.equal((await r).step, "group");
  assert.equal(a.state().grouping.status, GROUP.DONE);
  const cp = a.confirm(); await finish(a, clock); await cp;
  assert.equal(a.state().phase, GEN.DONE);
  a.exclude("dN03", true);
  await flush();
  const again = setup({ docs, saved: store.data });
  await again.a.load();
  const s = again.a.snapshot();
  assert.equal(s.phase, GEN.DONE);
  assert.equal(s.gaps.length, a.state().gaps.length);
  assert.ok(s.excluded.some(n => n.startsWith("N03")));
});

test("P32：上传屏取消勾选要同步为分析剔除；重新勾选同步恢复，确认屏恢复后不被旧的外部状态反复覆盖", () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a } = setup({ docs });
  const withExcluded = () => docs.map(d => ({ ...entry(d), excluded: d.id === "dN02" }));
  a.setDocs(withExcluded());
  assert.ok(a.snapshot().excluded.some(n => n.startsWith("N02")), "外部取消勾选以后，N02 不纳入");
  assert.equal(a.includedDocs().length, 2);
  a.restoreAll();
  a.setDocs(withExcluded());
  assert.equal(a.includedDocs().length, 3, "确认屏主动恢复以后，相同的外部快照不再覆盖");
  a.setDocs(docs.map(entry));
  assert.equal(a.includedDocs().length, 3);
});

test("TB116：生成进行中又改了研究方向，完成后仍保留「还没重算」，不把这次改动悄悄清掉", async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a, clock } = setup({ docs });
  const gp = a.group(); await finish(a, clock); await gp;
  const cp = a.confirm();
  a.setDirection("生成期间改的新方向");
  await finish(a, clock); await cp;
  assert.equal(a.state().phase, GEN.DONE, JSON.stringify(a.state().fail));
  assert.equal(a.state().direction, "生成期间改的新方向");
  assert.equal(a.state().dirty, true);
  assert.match(a.footState(5)[3], /确认内容改过/);
});

test("TB114：模型即使返回 6 个都合格的候选，程序核对后最多显示 5 个，并重新排好名次", () => {
  const quotes = numberQuotes([mkDoc("N01"), mkDoc("N02"), mkDoc("N03")]);
  const gaps = [1, 2, 3].map(i => ({ id: "g" + i, text: "缺口" + i, type: GAP_TYPES[0] }));
  const raw = Array.from({ length: 6 }, (_, i) => topicRaw("g" + (i % 3 + 1), ["Q1", "Q6", "Q11"], { title: "题目" + i, novelty: i < 2 ? 5 : 4 }));
  const parsed = parseTopics(J({ topics: raw }), { gaps, quotes });
  assert.equal(parsed.ok, true, parsed.reason);
  const filtered = filterTopics(parsed.topics, { quotes, gaps, pairs: [] });
  assert.equal(filtered.length, 5);
  assert.deepEqual(filtered.map(t => t.rank), [1, 2, 3, 4, 5]);
  assert.ok(filtered.every((t, i) => i === 0 || filtered[i - 1].total >= t.total));
});

test("清空并重来以后能重新归类和生成：上一轮的分析调度器不能一直处于停止状态", { timeout: 2000 }, async () => {
  const docs = [mkDoc("N01"), mkDoc("N02"), mkDoc("N03")];
  const { a, model, clock } = setup({ docs });
  a.group();
  a.reset();
  const before = model.calls.length;
  a.setDocs(docs.map(entry));
  const gp = a.group();
  await flush();
  assert.ok(phases(model).slice(before).includes("group"), "重置以后真正调用了归类接口");
  await finish(a, clock); await gp;
  assert.equal(a.state().grouping.status, GROUP.DONE, JSON.stringify(a.state().grouping.fail));
  const cp = a.confirm(); await finish(a, clock); await cp;
  assert.equal(a.state().phase, GEN.DONE, JSON.stringify(a.state().fail));
});
