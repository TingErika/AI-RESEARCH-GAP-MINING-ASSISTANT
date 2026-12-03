/* v0.1（2026-12-03）：Test 独立设计并执行开发第 2、3、4 步的纯逻辑和流程用例。
   预期直接来自 04-PRD.md v0.5；不调用真实模型，不读取密钥文件。所有 Key 都是无效的合成字符串。 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS, createRunner, TaskError } from "../web/app/core/runner.js";
import { createModel, createMockModel, ModelError } from "../web/app/core/model.js";
import { runConnectionTest } from "../web/app/core/connect.js";
import { CARD_ITEMS, NOT_FOUND, parseCard } from "../web/app/core/card-parse.js";
import { verifyQuote, verifyCard, countVerified, isEvidence, VERIFIED_OCR } from "../web/app/core/verify.js";
import { createMockCardModel } from "../web/app/core/mock-cards.js";
import { createPipeline, PROC } from "../web/app/core/process.js";
import { READ_STATUS } from "../web/app/core/pdf-text.js";
import { findVersions, countSupport, supportScore, totalScore, GAP_TYPES } from "../web/app/core/analysis-util.js";
import { parseGroups, parseGaps, filterGaps, parseTopics, filterTopics, resolveIdeas } from "../web/app/core/analysis-prompt.js";
import { createAnalysis, GEN, GROUP } from "../web/app/core/analysis.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../web");
const FAKE_KEY = "sk-TEST-234-INDEPENDENT-NOT-A-REAL-KEY";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) });
const okData = text => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 3, completion_tokens: 2 }, model: "deepseek-flash" });

function quoteCard(prefix = "原句", verified = true) {
  return { items: CARD_ITEMS.map((item, i) => ({ item, text: `关于${item}的概括`, quote: `${prefix}${i + 1}。`, page: 1, verified, notFound: false })) };
}
function analysisDocs(n = 6) {
  const names = ["A1_甲_问题_2024.pdf", "A2_乙_数据_2024.pdf", "A3_丙_方法_2024.pdf", "B1_丁_结论_2024.pdf", "B2_戊_不足_2024.pdf", "B3_己_方向_2024.pdf"];
  return Array.from({ length: n }, (_, i) => ({ id: `d${i}`, name: names[i], card: quoteCard(`文献${i}的原句`) }));
}
function localDoc(id, name, pageCount = 1, english = false) {
  const lines = english
    ? ["This study asks how automation changes employment.", "The data cover workers in several regions.", "The method compares exposed and unexposed jobs.", "The results show different employment outcomes.", "The authors call for longer follow-up research.", "The appendix describes robustness checks."]
    : ["本文研究人工智能如何影响就业。", "数据来自多个地区的劳动者调查。", "方法采用暴露度与就业结果的比较。", "结果显示不同职业的影响存在差异。", "作者建议未来使用更长期的追踪数据。", "附录报告了多项稳健性检验。"];
  return { id, name, pageCount, status: READ_STATUS.TEXT, pages: [{ page: 1, text: lines.join("\n") }] };
}
function makePipeline(docs, config = {}, options = {}) {
  const model = createMockCardModel(config);
  const byId = Object.fromEntries(docs.map(d => [d.id, d]));
  const pipeline = createPipeline({ model, getDoc: async id => byId[id], retryDelaysMs: [1, 2, 3], timeoutMs: 15, ...options });
  pipeline.enqueue(docs.map(d => ({ id: d.id, name: d.name, pageCount: d.pageCount, status: d.status })));
  return { model, pipeline };
}
async function waitUntil(fn, ms = 3000) {
  const start = Date.now();
  while (Date.now() - start < ms) { if (fn()) return true; await sleep(10); }
  return false;
}
async function bounded(promise, ms, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("等待超时：" + label)), ms); })]); }
  finally { clearTimeout(timer); }
}
async function settlePipeline(pipeline, ms = 5000) {
  assert.equal(await waitUntil(() => pipeline.progress().status === "finished", ms), true, "处理流程应到达 finished，而不是队列瞬时空");
}
async function settleAnalysis(a, ms = 5000) {
  assert.equal(await waitUntil(() => [GEN.DONE, GEN.GAP_FAILED, GEN.TOPIC_FAILED].includes(a.state().phase), ms), true, "分析应到达完成或失败终态");
}
function validTopics(gaps, quotes, count = 1) {
  return Array.from({ length: count }, (_, i) => {
    const gap = gaps[i % gaps.length];
    const qs = gap.quotes.slice(0, 3).map(q => q.id);
    return { gap: gap.id, title: `候选题目${i + 1}`, question: "要回答的问题是什么", noveltyText: "相近研究仍然较少", valueText: "结果可以服务政策分析", risks: "数据期限可能较短", quotes: qs,
      novelty: 4, noveltyReason: "只有少量相近研究", value: 3, valueReason: "价值明确但有难点", rankReason: "按总分排序",
      ideas: [{ text: "沿用已有数据来源", quote: qs[0] }, { text: "采用对照研究设计", quote: null }, { text: "注意样本代表性", quote: qs[1] }] };
  });
}

test("U01 AC57：PRD 的 180/600 秒、3 次重试和 10/30/60 秒默认值；缩短计时时仍按 4 次尝试失败", async () => {
  assert.equal(LIMITS.timeoutMs, 180000);
  assert.equal(LIMITS.draftTimeoutMs, 600000);
  assert.equal(LIMITS.maxRetries, 3);
  assert.deepEqual([...LIMITS.retryDelaysMs], [10000, 30000, 60000]);
  const runner = createRunner({ timeoutMs: 5, retryDelaysMs: [1, 2, 3] });
  const result = await runner.add({ id: "slow", run: () => new Promise(() => {}) });
  assert.equal(result.ok, false);
  assert.equal(result.error.kind, "timeout");
  assert.equal(result.attempts, 4);
  assert.deepEqual(runner.events.filter(e => e.type === "retry").map(e => e.delayMs), [1, 2, 3]);
});

test("U02 AC57：限流自动减半并发且最多重试 3 次", async () => {
  const model = createMockModel({ script: { default: "rate_limit" } });
  const runner = createRunner({ concurrency: 4, retryDelaysMs: [1, 1, 1] });
  const result = await runner.add({ id: "limited", run: () => model.chat({ messages: [] }) });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 4);
  assert.deepEqual(runner.events.filter(e => e.type === "rate-limit").map(e => e.concurrency), [2, 1, 1, 1]);
});

test("U03 AC28/AC53：DeepSeek 假 fetch 各发文字、看图一次，Key 只在 Authorization 头", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, method: init.method, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return response(200, okData("收到"));
  };
  const model = createModel({ provider: "deepseek", apiKey: FAKE_KEY, model: "deepseek-v4-pro", fetchImpl });
  const result = await runConnectionTest(model, { timeoutMs: 100 });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen.map(x => x.body.model).sort(), ["deepseek-flash", "deepseek-v4-pro"]);
  assert.ok(seen.some(x => x.body.messages.at(-1).content.some?.(p => p.type === "image_url")));
  for (const r of seen) {
    assert.equal(r.auth, `Bearer ${FAKE_KEY}`);
    assert.equal(r.url, "https://api.deepseek.com/chat/completions");
    assert.equal(r.url.includes(FAKE_KEY), false);
    assert.equal(JSON.stringify(r.body).includes(FAKE_KEY), false);
    assert.equal("meta" in r.body, false);
  }
  assert.equal(JSON.stringify(model.calls).includes(FAKE_KEY), false);
});

test("U04 AC18/AC28：DeepSeek 无效 Key、接口回显和网络错误均不泄露合成 Key", async () => {
  for (const status of [401, 403]) {
    const model = createModel({ provider: "deepseek", apiKey: FAKE_KEY, fetchImpl: async () => response(status, { error: { message: `bad ${FAKE_KEY}` } }) });
    await assert.rejects(model.chat({ messages: [] }), e => e.kind === "bad_key" && !e.message.includes(FAKE_KEY));
  }
  const http = createModel({ provider: "deepseek", apiKey: FAKE_KEY, fetchImpl: async () => response(500, { error: { message: `echo ${FAKE_KEY}` } }) });
  await assert.rejects(http.chat({ messages: [] }), e => e.kind === "error" && e.message.includes("***") && !e.message.includes(FAKE_KEY));
  const net = createModel({ provider: "deepseek", apiKey: FAKE_KEY, fetchImpl: async () => { throw new Error(`offline ${FAKE_KEY}`); } });
  await assert.rejects(net.chat({ messages: [] }), e => e.network === true && !e.message.includes(FAKE_KEY));
});

test("U05 AC25/AC53：DeepSeek 余额、限流、断网、服务错误分类及中文连接说明", async () => {
  const cases = [[402, "no_balance"], [429, "rate_limit"], [500, "error"]];
  for (const [status, kind] of cases) {
    const model = createModel({ provider: "deepseek", apiKey: FAKE_KEY, fetchImpl: async () => response(status, {}) });
    await assert.rejects(model.chat({ messages: [] }), e => e.kind === kind);
  }
  const run = async (chatError, visionError) => runConnectionTest({
    vendorId: "deepseek", model: "deepseek-flash",
    chat: async () => { if (chatError) throw new ModelError(chatError); return { ok: true }; },
    vision: async () => { if (visionError) throw new ModelError(visionError); return { ok: true }; },
  }, { timeoutMs: 50 });
  assert.match((await run("bad_key", null)).msg, /Key 无效.*改 Key/);
  assert.match((await run("no_balance", null)).msg, /余额不足.*充值/);
  assert.match((await run("rate_limit", null)).msg, /限制了调用次数.*等几分钟/);
  assert.match((await run("timeout", null)).msg, /超时.*检查网络/);
});

test("U06 AC53：文字和看图分别失败时，提示必须指出对应模型及另一侧状态", async () => {
  const run = (chatBad, visionBad) => runConnectionTest({
    vendorId: "deepseek", model: "deepseek-flash",
    chat: async () => chatBad ? { ok: false, kind: "error" } : { ok: true },
    vision: async () => visionBad ? { ok: false, kind: "error" } : { ok: true },
  });
  const c = await run(true, false), v = await run(false, true), both = await run(true, true);
  assert.equal(c.ok, false); assert.match(c.msg, /文字模型不能用/); assert.match(c.msg, /看图模型可以连接/);
  assert.equal(v.ok, false); assert.match(v.msg, /看图模型不能用/); assert.match(v.msg, /文字模型可以连接/);
  const unavailable = await runConnectionTest({
    vendorId: "deepseek", model: "deepseek-flash",
    chat: async () => ({ ok: false, kind: "model_unavailable" }),
    vision: async () => ({ ok: false, kind: "model_unavailable" }),
  });
  assert.match(unavailable.msg, /文字模型和看图模型都不能用/);
});

test("U07 AC05/AC70（结构）：卡片严格为 PRD 五项；未找到不补页码", () => {
  const raw = CARD_ITEMS.map((item, i) => i === 4 ? { item, text: NOT_FOUND, quote: NOT_FOUND, page: null } : { item, text: `第${i + 1}项概括`, quote: `原句${i + 1}`, page: String(i + 1) });
  const p = parseCard(JSON.stringify({ items: raw.reverse() }), { pageCount: 5 });
  assert.equal(p.ok, true);
  assert.deepEqual(p.card.items.map(x => x.item), [...CARD_ITEMS]);
  assert.deepEqual(p.card.items.map(x => x.page), [1, 2, 3, 4, null]);
  assert.equal(p.card.notFoundCount, 1);
  assert.equal(p.card.items[4].quote, NOT_FOUND);
});

test("U08 AC57/AC69：空、拒答、格式错、缺项、页码越界、清单外引用、非简体均不采用", () => {
  const good = JSON.stringify({ items: CARD_ITEMS.map((item, i) => ({ item, text: `有效概括${i}`, quote: `原句${i}`, page: 1 })) });
  const variants = [
    ["", "EMPTY"], ["抱歉，我不能帮助你整理这篇文献。", "REFUSE"], ["不是 JSON", "FORMAT"],
    [JSON.stringify({ items: CARD_ITEMS.slice(0, 4).map((item, i) => ({ item, text: `概括${i}`, quote: "原句", page: 1 })) }), "MISSING"],
    [JSON.stringify({ items: CARD_ITEMS.map((item, i) => ({ item, text: `概括${i}`, quote: "原句", page: i === 0 ? 9 : 1 })) }), "PAGE"],
    [JSON.stringify({ items: CARD_ITEMS.map((item, i) => ({ item, text: `概括${i}`, quote: "原句", page: 1, ref: i === 0 ? "清单外.pdf" : null })) }), "REF"],
    [JSON.stringify({ items: CARD_ITEMS.map((item, i) => ({ item, text: i === 0 ? "這是繁體概括" : `概括${i}`, quote: "原句", page: 1 })) }), "LANGUAGE"],
  ];
  assert.equal(parseCard(good, { pageCount: 2, allowedRefs: ["清单外.pdf"] }).ok, true);
  for (const [content, kind] of variants) assert.equal(parseCard(content, { pageCount: 2, allowedRefs: [] }).kind, kind);
});

test("U09 AC21/AC56：统一全半角、大小写、连字和断词；邻页改正；其它改动不核实", () => {
  const doc = { pages: [{ page: 1, text: "无关内容" }, { page: 2, text: "ＡＢＣ， Ｆｉｎａｎｃｉａｌ employ-\nment" }] };
  const hit = verifyQuote(doc, "abc, ﬁnancial employment", 1);
  assert.equal(hit.verified, true); assert.equal(hit.page, 2);
  assert.equal(verifyQuote(doc, "abc! ﬁnancial employment", 1).verified, false);
  assert.equal(verifyQuote(doc, "abc, ﬁnancial employments", 1).verified, false);
});

test("U10 AC56：识别页使用专门状态；少于 3 条已核实不能当支撑", () => {
  const doc = { pages: [{ page: 1, text: "原句1。原句2。原句3。原句4。原句5。" }], ocrPages: [1] };
  const verified = verifyCard(quoteCard(), doc);
  assert.equal(countVerified(verified), 5);
  assert.ok(verified.items.every(x => x.status === VERIFIED_OCR));
  const low = verifyCard({ items: quoteCard().items.map((x, i) => i ? { ...x, quote: `不存在${i}` } : x) }, { pages: doc.pages });
  assert.equal(countVerified(low), 1);
  assert.equal(low.tooFewEvidence, true);
  assert.equal(isEvidence(low), false);
});

test("U11 AC05/P48/AC70：模拟流程出五项卡片，英文保留原文并附 AI 翻译且翻译计费", async () => {
  const docs = [localDoc("zh", "N06_中文.pdf"), localDoc("en", "W07_English.pdf", 1, true)];
  const { pipeline, model } = makePipeline(docs, {});
  pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await settlePipeline(pipeline);
  assert.equal(pipeline.progress().done, 2);
  for (const d of docs) {
    const card = pipeline.card(d.id);
    assert.deepEqual(card.items.map(x => x.item), [...CARD_ITEMS]);
    assert.ok(countVerified(card) >= 3);
    for (const x of card.items.filter(x => !x.notFound)) assert.ok(d.pages[0].text.replace(/\s+/g, " ").includes(x.quote));
  }
  const en = pipeline.card("en");
  assert.ok(en.items.filter(x => !x.notFound).every(x => x.translationAI && /中文翻译/.test(x.translation)));
  assert.ok(model.calls.some(c => c.phase === "translate"));
  assert.ok(pipeline.usageReport().total.requests >= 3);
});

test("U12 AC55/AC57（结构）：长文按页分段汇总，最终摘录只能来自各段原文", async () => {
  const base = localDoc("long", "W05_Long.pdf", 6, true);
  const doc = { ...base, pages: Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: `Page ${i + 1} contains an original research sentence for segmentation. Another sentence documents the method and results clearly.` })) };
  const { pipeline, model } = makePipeline([doc], {}, { limits: { segmentChars: 90, summaryChars: 180 } });
  pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await settlePipeline(pipeline);
  assert.equal(pipeline.item("long").proc, PROC.DONE);
  assert.ok(model.calls.filter(c => c.phase === "card").length >= 3);
  assert.ok(model.calls.some(c => c.phase === "summary"));
  const originals = doc.pages.map(p => p.text.replace(/\s+/g, " "));
  for (const item of pipeline.card("long").items.filter(x => !x.notFound)) assert.ok(originals.some(t => t.includes(item.quote)));
});

test("U13 ER47/W07：汇总照抄截短输入可恢复完整原文；改写仍重试并失败，真实 W07 不在此复验", async () => {
  const doc = { ...localDoc("long", "W07_Long_English.pdf", 3, true), pages: Array.from({ length: 3 }, (_, i) => ({ page: i + 1, text: `${"Original English evidence with curved punctuation and enough detail. ".repeat(5)}Page ${i + 1}.` })) };
  const good = makePipeline([doc], { scenario: "summary-truncated" }, { limits: { segmentChars: 100, summaryChars: 8000 } });
  good.pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await settlePipeline(good.pipeline);
  assert.equal(good.pipeline.item("long").proc, PROC.DONE);
  assert.ok(good.pipeline.card("long").items.filter(x => !x.notFound).every(x => x.quote.length > 200));
  const bad = makePipeline([doc], { scenario: "summary-bad" }, { limits: { segmentChars: 100, summaryChars: 8000 } });
  bad.pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await settlePipeline(bad.pipeline);
  assert.equal(bad.pipeline.item("long").proc, PROC.FAIL);
  assert.equal(bad.model.calls.filter(c => c.phase === "summary").length, 4);
  assert.match(bad.pipeline.item("long").fail.message, /汇总/);
});

test("U14 AC19/AC47：单篇恢复后只重试该篇；持续失败可剔除，其它篇不重做", async () => {
  const docs = [localDoc("a", "A1_重试.pdf"), { ...localDoc("b", "B1_损坏.pdf"), status: READ_STATUS.BROKEN }, localDoc("c", "C1_正常.pdf")];
  const cfg = { byName: { A1: "error" } };
  const { pipeline, model } = makePipeline(docs, cfg);
  pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await settlePipeline(pipeline);
  assert.equal(pipeline.item("a").proc, PROC.FAIL);
  assert.equal(pipeline.item("a").requestAttempts, 4);
  const cCalls = model.calls.filter(c => c.docId === "c").length;
  delete cfg.byName.A1;
  assert.equal(pipeline.retry("a").ok, true);
  await settlePipeline(pipeline);
  assert.equal(pipeline.item("a").proc, PROC.DONE);
  assert.equal(model.calls.filter(c => c.docId === "c").length, cCalls);
  pipeline.retry("b");
  await settlePipeline(pipeline);
  assert.equal(pipeline.canSkip("b"), true);
  assert.equal(pipeline.skip("b").ok, true);
  assert.equal(pipeline.item("b").skip, true);
  assert.equal(pipeline.item("c").proc, PROC.DONE);
});

test("U15 AC50：停止后无新请求、在途结果保存；改 Key 必须确认才继续", async () => {
  const docs = Array.from({ length: 4 }, (_, i) => localDoc(`d${i}`, `N0${i + 1}_停止.pdf`));
  const { pipeline, model } = makePipeline(docs, { delayMs: 30 }, { concurrency: 1, timeoutMs: 1000 });
  pipeline.start({ vendor: "mock", model: "old", key: "old-key" });
  assert.equal(pipeline.canEditSettings().allowed, false);
  await waitUntil(() => model.calls.length >= 1);
  pipeline.stop();
  const stoppedAt = model.calls.length;
  await bounded(pipeline.whenIdle(), 1000, "正常在途请求停止后的收尾");
  await sleep(60);
  assert.equal(model.calls.length, stoppedAt);
  assert.equal(pipeline.progress().status, "stopped");
  assert.equal(pipeline.canEditSettings().allowed, true);
  pipeline.noteSettings({ vendor: "mock", model: "new", key: "new-key" });
  const blocked = pipeline.resume();
  assert.equal(blocked.needConfirm, true);
  assert.equal(model.calls.length, stoppedAt);
  assert.equal(pipeline.resume({ confirm: true }).ok, true);
  await settlePipeline(pipeline);
  assert.equal(pipeline.progress().done, 4);
});

test("U29 AC50/P38：在超时后的退避等待中停止，不再发自动重试，确认继续后处理到终态", async () => {
  const docs = Array.from({ length: 2 }, (_, i) => localDoc(`d${i}`, `N0${i + 1}_退避停止.pdf`));
  const { pipeline, model } = makePipeline(docs, { delayMs: 30 }, { concurrency: 1, timeoutMs: 5, retryDelaysMs: [50, 50, 50] });
  pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await waitUntil(() => model.calls.length >= 1);
  pipeline.stop();
  await sleep(100);
  const calls = model.calls.length;
  assert.equal(pipeline.progress().status, "stopped");
  await sleep(100);
  assert.equal(model.calls.length, calls, "停止时不得再发自动重试");
  assert.equal(pipeline.resume({ confirm: true }).ok, true);
  await bounded(settlePipeline(pipeline), 3000, "继续后处理完成");
});

test("U16 AC54（前半）：页数少的先处理，超过 50 页排最后", async () => {
  const docs = [localDoc("long", "W05_长.pdf", 60), localDoc("short", "N06_短.pdf", 2), localDoc("mid", "A1_中.pdf", 5)];
  const { pipeline } = makePipeline(docs, {});
  pipeline.start({ vendor: "mock", model: "mock", key: FAKE_KEY });
  await settlePipeline(pipeline);
  assert.deepEqual(pipeline.run.order, ["short", "mid", "long"]);
});

test("U17 AC08/AC58：指定同版本组提示并只算一篇；题名同但作者年份都不同不提示", () => {
  const docs = [
    { id: "w1", name: "W01_Brynjolfsson等_Canaries_in_the_Coal_Mine_2025.pdf" },
    { id: "w2", name: "W02_Brynjolfsson等_Canaries_2025年12月修订版.pdf" },
    { id: "w3", name: "W03_HumlumVestergaard_NBER33777_StillWaters_2026.pdf" },
    { id: "w5", name: "W05_HumlumVestergaard_BFI工作论文早期版_2025.pdf" },
    { id: "x1", name: "X01_甲_Same_Title_2020.pdf" },
    { id: "x2", name: "X02_乙_Same_Title_2024.pdf" },
  ];
  const pairs = findVersions(docs);
  assert.ok(pairs.some(p => new Set([p.a.id, p.b.id]).has("w1") && new Set([p.a.id, p.b.id]).has("w2")));
  assert.ok(pairs.some(p => new Set([p.a.id, p.b.id]).has("w3") && new Set([p.a.id, p.b.id]).has("w5")));
  assert.equal(pairs.some(p => [p.a.id, p.b.id].includes("x1") && [p.a.id, p.b.id].includes("x2")), false);
  assert.equal(countSupport(["w1", "w2"], pairs).count, 1);
  assert.equal(countSupport(["w1", "w2", "w3"], pairs).count, 2);
});

test("U18 AC08/P10：归类每篇恰好一次；漏归、外部编号和繁体主题均判不合格", () => {
  const docs = analysisDocs(3);
  const keys = docs.map(d => d.name.replace(/\.pdf$/, ""));
  const good = parseGroups(JSON.stringify({ topics: [{ name: "就业影响", docs: keys, conclusions: [] }], irrelevant: [] }), docs);
  assert.equal(good.ok, true);
  assert.equal(good.result.topics[0].docs.length, 3);
  assert.equal(parseGroups(JSON.stringify({ topics: [{ name: "就业影响", docs: keys.slice(1), conclusions: [] }] }), docs).kind, "ASSIGN");
  assert.equal(parseGroups(JSON.stringify({ topics: [{ name: "就业影响", docs: [...keys.slice(1), "外部文献"], conclusions: [] }] }), docs).kind, "REF");
  assert.equal(parseGroups(JSON.stringify({ topics: [{ name: "就業影響", docs: keys, conclusions: [] }] }), docs).kind, "LANGUAGE");
});

test("U19 AC07/AC43/AC58：缺口只保留两篇已核实文献；同版本不凑数；按有效支撑数排序", () => {
  const pairs = [{ a: { id: "a" }, b: { id: "b" } }];
  const quotes = ["a", "b", "c", "d"].flatMap((docId, di) => [0, 1].map(i => ({ id: `Q${di * 2 + i + 1}`, docId, key: docId, quote: `原句${di}${i}`, page: 1, verified: true })));
  const topics = [{ id: "t1", docs: ["a", "b", "c"] }, { id: "t2", docs: ["d"] }];
  const parsed = parseGaps(JSON.stringify({ gaps: [
    { topic: "t1", text: "只有同版本两篇", type: GAP_TYPES[0], quotes: ["Q1", "Q3"] },
    { topic: "t1", text: "两篇有效支撑", type: GAP_TYPES[1], quotes: ["Q1", "Q5"] },
    { topic: "t2", text: "三篇有效支撑", type: GAP_TYPES[2], quotes: ["Q1", "Q5", "Q7"] },
  ] }), { topics, quotes });
  assert.equal(parsed.ok, true);
  const gaps = filterGaps(parsed.gaps, { quotes, topics, pairs, N: 4 });
  assert.equal(gaps.length, 2);
  assert.deepEqual(gaps.map(g => g.supportCount), [3, 2]);
  assert.ok(gaps.every(g => g.N === 4 && g.quotes.every(q => q.verified)));
});

test("U20 AC10/AC61：选题七项、2 篇 3 条、每缺口最多 2 个、最多 5 个", () => {
  const quotes = ["a", "b", "c"].flatMap((docId, di) => [0, 1].map(i => ({ id: `Q${di * 2 + i + 1}`, docId, key: docId, quote: `原句${di}${i}`, page: 1, verified: true })));
  const gaps = Array.from({ length: 4 }, (_, i) => ({ id: `g${i + 1}`, text: `缺口${i + 1}`, type: GAP_TYPES[0], supportCount: 3, quotes: quotes.slice(0, 4) }));
  const parsed = parseTopics(JSON.stringify({ topics: validTopics(gaps, quotes, 8) }), { gaps, quotes });
  assert.equal(parsed.ok, true);
  const filtered = filterTopics(parsed.topics, { quotes, gaps, pairs: [] });
  assert.equal(filtered.length, 5);
  assert.equal(Math.max(...gaps.map(g => filtered.filter(t => t.gapId === g.id).length)), 2);
  assert.ok(filtered.every(t => t.title && t.question && t.noveltyText && t.valueText && t.risks && t.quotes.length >= 3 && t.supportCount >= 2));
  const oneDoc = validTopics(gaps, quotes, 1)[0]; oneDoc.quotes = ["Q1", "Q2", "Q1"];
  const oneParsed = parseTopics(JSON.stringify({ topics: [oneDoc] }), { gaps, quotes });
  assert.equal(filterTopics(oneParsed.topics, { quotes, gaps, pairs: [] }).length, 0);
  const duplicateDocs = validTopics(gaps, quotes, 1)[0]; duplicateDocs.quotes = ["Q1", "Q3", "Q5"];
  const duplicateParsed = parseTopics(JSON.stringify({ topics: [duplicateDocs] }), { gaps, quotes });
  assert.equal(filterTopics(duplicateParsed.topics, { quotes, gaps, pairs: [{ a: { id: "a" }, b: { id: "b" } }] }).length, 1);
});

test("U21 AC12/AC61：P17 文献支撑分档、35/35/30 总分和降序排列", () => {
  assert.deepEqual([[3, 5], [3, 3], [2, 4], [2, 3], [1, 5]].map(x => supportScore(...x)), [5, 4, 3, 2, 0]);
  assert.equal(totalScore(4, 3, 2), 3.1);
  const quotes = ["a", "b"].flatMap((docId, di) => [0, 1].map(i => ({ id: `Q${di * 2 + i + 1}`, docId, key: docId, quote: `原句${di}${i}`, page: 1, verified: true })));
  const gaps = [{ id: "g1", text: "缺口", type: GAP_TYPES[0], supportCount: 2, quotes }];
  const ts = validTopics(gaps, quotes, 2);
  ts[0].novelty = 2; ts[0].value = 2; ts[1].novelty = 5; ts[1].value = 5;
  const parsed = parseTopics(JSON.stringify({ topics: ts }), { gaps, quotes });
  assert.equal(parsed.ok, true);
  const out = filterTopics(parsed.topics, { quotes, gaps, pairs: [] });
  assert.equal(out.length, 2);
  assert.ok(out[0].total > out[1].total);
  assert.deepEqual(out.map(t => t.rank), [1, 2]);
  assert.equal(out[0].support, 2);
});

test("U22 AC11/P10/P22：研究思路附出处必须是已核实摘录；不存在的出处编号不得静默改成 AI 推测", () => {
  const quotes = ["a", "b"].flatMap((docId, di) => [0, 1].map(i => ({ id: `Q${di * 2 + i + 1}`, docId, key: docId, quote: `原句${di}${i}`, page: 1, verified: true })));
  const gaps = [{ id: "g1", text: "缺口", type: GAP_TYPES[0], supportCount: 2, quotes }];
  const raw = validTopics(gaps, quotes, 1)[0];
  raw.ideas[0].quote = "Q999";
  const parsed = parseTopics(JSON.stringify({ topics: [raw] }), { gaps, quotes });
  if (!parsed.ok) {
    assert.equal(parsed.ok, false, "P10 的合法处理分支：本次不采用并重新请求");
    return;
  }
  const resolved = resolveIdeas(filterTopics(parsed.topics, { quotes, gaps, pairs: [] })[0], quotes)[0];
  const markedUnverified = resolved.unverified === true || resolved.status === "未核实" || /未核实/.test(resolved.text);
  assert.ok(resolved.from !== "doc" && resolved.from !== "ai" && markedUnverified,
    "P22 的另一合法分支是去掉出处并标未核实；实际 from=" + resolved.from + "，unverified=" + markedUnverified);
});

test("U23 AC06/AC07/AC34/AC62：确认后自动连续出缺口和选题；剔除两篇与方向进入本轮请求", async () => {
  const model = createMockCardModel();
  const a = createAnalysis({ model, retryDelaysMs: [1, 1, 1], timeoutMs: 20 });
  const docs = analysisDocs(6);
  a.setDocs(docs);
  await a.group();
  assert.equal(a.state().grouping.status, GROUP.DONE);
  assert.ok(a.effectiveTopics().flatMap(t => t.docs).every((id, _, all) => all.indexOf(id) === all.lastIndexOf(id)));
  a.setDirection("制造业就业质量");
  a.exclude("d0", true); a.exclude("d3", true);
  assert.equal(a.confirm().ok, true);
  await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.DONE);
  assert.ok(a.state().gaps.length > 0 && a.state().topics.length > 0);
  const used = JSON.stringify({ gaps: a.state().gaps, topics: a.state().topics });
  assert.equal(used.includes('"docId":"d0"') || used.includes('"docId":"d3"'), false);
  for (const phase of ["gap", "topic"]) {
    const calls = model.calls.filter(c => c.phase === phase);
    assert.equal(calls.length, 1);
    assert.match(calls[0].request.messages[1].content, /制造业就业质量/);
  }
  assert.equal(a.state().N, 4);
});

test("U24 AC59：移动到已有/新建主题，一篇只出现一次，原主题清空后消失", async () => {
  const a = createAnalysis({ model: createMockCardModel(), retryDelaysMs: [1, 1, 1] });
  a.setDocs(analysisDocs(4));
  await a.group();
  const first = a.effectiveTopics()[0], second = a.effectiveTopics()[1];
  assert.ok(first && second);
  const moving = first.docs[0];
  assert.equal(a.move(moving, second.id).ok, true);
  assert.equal(a.effectiveTopics().flatMap(t => t.docs).filter(id => id === moving).length, 1);
  const made = a.createTopic("新的就业质量主题");
  assert.equal(made.ok, true);
  for (const id of [...a.effectiveTopics().find(t => t.id === second.id).docs]) a.move(id, made.id);
  assert.equal(a.effectiveTopics().some(t => t.id === second.id), false);
  assert.equal(a.effectiveTopics().find(t => t.id === made.id).docs.length, 3);
});

test("U25 AC60/AC61：空缺口不发选题请求；合格候选不足时保留实际数量", async () => {
  const model = createMockCardModel({ byPhase: { gap: "gaps-empty" } });
  const a = createAnalysis({ model, retryDelaysMs: [1, 1, 1] });
  a.setDocs(analysisDocs(2));
  await a.group(); a.confirm(); await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.DONE);
  assert.deepEqual(a.state().gaps, []);
  assert.deepEqual(a.state().topics, []);
  assert.equal(model.calls.filter(c => c.phase === "topic").length, 0);
  const fewModel = createMockCardModel({ byPhase: { topic: "topics-few" } });
  const few = createAnalysis({ model: fewModel, retryDelaysMs: [1, 1, 1] });
  few.setDocs(analysisDocs(6)); await few.group(); few.confirm(); await settleAnalysis(few);
  assert.equal(few.state().topics.length, 1);
  assert.ok(few.state().gaps.length >= 1);
});

test("U26 ER49：缺口/选题失败可重试；重算失败保留旧结果；重试不重复已成功阶段", async () => {
  const cfg = { byPhase: {} };
  const model = createMockCardModel(cfg);
  const a = createAnalysis({ model, retryDelaysMs: [1, 1, 1], timeoutMs: 20 });
  a.setDocs(analysisDocs(6)); await a.group(); a.confirm(); await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.DONE);
  const oldGaps = JSON.stringify(a.state().gaps), oldTopics = JSON.stringify(a.state().topics);
  const groupCalls = model.calls.filter(c => c.phase === "group").length;
  a.setDirection("第一次重算"); cfg.byPhase.gap = "error";
  a.confirm(); await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.GAP_FAILED);
  assert.equal(JSON.stringify(a.state().gaps), oldGaps);
  assert.equal(JSON.stringify(a.state().topics), oldTopics);
  delete cfg.byPhase.gap; const beforeGapRetry = model.calls.filter(c => c.phase === "gap").length;
  a.retry(); await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.DONE);
  assert.equal(model.calls.filter(c => c.phase === "gap").length, beforeGapRetry + 1);
  assert.equal(model.calls.filter(c => c.phase === "group").length, groupCalls);
  a.setDirection("第二次重算"); cfg.byPhase.topic = "error";
  a.confirm(); await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.TOPIC_FAILED);
  assert.ok(a.state().gaps.length > 0);
  assert.ok(a.state().topics.length > 0);
  delete cfg.byPhase.topic;
  const gapBefore = model.calls.filter(c => c.phase === "gap").length, topicBefore = model.calls.filter(c => c.phase === "topic").length;
  a.retry(); await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.DONE);
  assert.equal(model.calls.filter(c => c.phase === "gap").length, gapBefore);
  assert.equal(model.calls.filter(c => c.phase === "topic").length, topicBefore + 1);
});

test("U27 AC65/AC69/AC77：1 篇不可确认、无 Key 不可重算、忙时防重复；已有提纲先确认", async () => {
  let key = true, outline = true;
  const model = createMockCardModel({ delayMs: 15 });
  const a = createAnalysis({ model, hasKey: () => key, hasOutline: () => outline, retryDelaysMs: [1, 1, 1] });
  a.setDocs(analysisDocs(2)); await a.group();
  a.exclude("d1", true);
  assert.equal(a.canConfirm().ok, false); assert.match(a.canConfirm().reason, /至少要有 2 篇/);
  a.exclude("d1", false);
  key = false; assert.equal(a.canConfirm().ok, false); assert.match(a.canConfirm().reason, /先回到设置/);
  key = true;
  const need = a.confirm();
  assert.equal(need.needConfirm, true);
  assert.match(need.message, /提纲和初稿将被清除/);
  assert.equal(model.calls.filter(c => c.phase === "gap").length, 0);
  assert.equal(a.confirm({ confirm: true }).ok, true);
  assert.equal(a.busy(), true);
  assert.equal(a.canConfirm().ok, false);
  await settleAnalysis(a);
  assert.equal(a.state().phase, GEN.DONE);
});

test("U30 AC49/AC50：停止后改 Key 已确认继续，立即刷新恢复不得再次要求确认或停在原地", async () => {
  const saved = { run: null, cards: {}, usage: null };
  const store = {
    saveRun: async v => { const copy = structuredClone(v); await sleep(20); saved.run = copy; },
    loadRun: async () => saved.run,
    saveCard: async (id, c) => { saved.cards[id] = structuredClone(c); },
    loadCards: async () => saved.cards,
    saveUsage: async v => { saved.usage = structuredClone(v); },
    loadUsage: async () => saved.usage,
  };
  const docs = Array.from({ length: 2 }, (_, i) => localDoc(`d${i}`, `N0${i + 1}_立即刷新.pdf`));
  const first = makePipeline(docs, { delayMs: 40 }, { concurrency: 1, timeoutMs: 1000, store });
  first.pipeline.start({ vendor: "mock", model: "old", key: "old-key" });
  await waitUntil(() => first.model.calls.length >= 1);
  first.pipeline.stop();
  await bounded(first.pipeline.whenIdle(), 1000, "首次停止的在途请求");
  first.pipeline.noteSettings({ vendor: "mock", model: "new", key: "new-key" });
  assert.equal(first.pipeline.resume({ confirm: true }).ok, true);
  const second = makePipeline([], { delayMs: 40 }, { concurrency: 1, timeoutMs: 1000, store, getDoc: async id => docs.find(d => d.id === id) });
  const restored = await second.pipeline.load();
  assert.equal(restored.needsConfirm, false, "恢复到了确认前的 settingsChanged=true，导致刷新后仍停在原地");
  assert.equal(restored.interrupted, true, "确认后的 running 状态应在刷新后按中断恢复；实际 restored=" + JSON.stringify(restored) + "，savedStatus=" + saved.run?.status + "，savedChanged=" + saved.run?.settingsChanged);
  first.pipeline.stop(); second.pipeline.stop();
});

test("U28 AC28/AC67：发布源码不含本次合成 Key/常见硬编码 sk，脚本只从本仓库加载", () => {
  const files = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(?:html|js|mjs|css)$/.test(e.name)) files.push(p); } };
  walk(WEB);
  assert.ok(files.length > 20);
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    assert.equal(text.includes(FAKE_KEY), false, path.relative(WEB, f));
    if (!f.includes(`${path.sep}vendor${path.sep}`)) assert.equal(/sk-[A-Za-z0-9]{20,}/.test(text), false, path.relative(WEB, f));
  }
  const html = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(scripts, ["app/main.js"]);
});
