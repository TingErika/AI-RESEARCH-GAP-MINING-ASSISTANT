/* 自测：mock-cards.js（要点卡片专用的模拟接口：摘录真的取自请求里的文字；场景按篇、按全局；04 的 P46、TB120） */
import test from "node:test";
import assert from "node:assert/strict";
import { createMockCardModel, parseMockScenarios, nameMatches, SCENARIOS } from "../../web/app/core/mock-cards.js";
import { buildWholeCardRequest, buildSummaryRequest, buildTranslateRequest } from "../../web/app/core/card-prompt.js";
import { parseCard, parseTranslations, isEnglishQuote, NOT_FOUND } from "../../web/app/core/card-parse.js";
import { verifyCard, countVerified } from "../../web/app/core/verify.js";
import { ModelError, OUTCOME } from "../../web/app/core/model.js";

const zh = n => Array.from({ length: 6 }, (_, i) => `这是第 ${n} 页的第 ${i + 1} 句话，讲的是人工智能对就业的影响。`).join("");
const en = n => Array.from({ length: 4 }, (_, i) => `Sentence ${i + 1} on page ${n} discusses how AI exposure changes employment in routine occupations. `).join("");
const mkDoc = (id, pageCount, english = false) => ({
  id, name: id + ".pdf", pageCount, status: "能读出文字", ocrPages: [],
  pages: Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, text: english ? en(i + 1) : zh(i + 1) })),
});
const run = (m, req) => m.chat(req);

test("正常：返回的卡片 5 项，摘录真的取自请求里的文字、页码对，解析合格、核实 5 条全过", async () => {
  const doc = mkDoc("A1", 12);
  const m = createMockCardModel();
  const r = await run(m, buildWholeCardRequest(doc, doc.pages));
  assert.equal(r.outcome, OUTCOME.OK);
  const p = parseCard(r.content, { pageCount: 12 });
  assert.equal(p.ok, true, p.reason);
  const v = verifyCard(p.card, doc);
  assert.equal(countVerified(v), 5);
  for (const it of v.items) {
    assert.ok(doc.pages[it.page - 1].text.includes(it.quote), "摘录在第 " + it.page + " 页的文字里：" + it.quote);
    assert.ok(it.quote.startsWith("这是第 " + it.page + " 页"), "摘录和页码对得上");
  }
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].phase, "card");
  assert.equal(m.calls[0].docId, "A1");
});

test("用量：输入按请求里所有消息的字数、输出按返回内容的字数（1 个字符算 1 个 token）", async () => {
  const doc = mkDoc("A1", 3);
  const m = createMockCardModel();
  const req = buildWholeCardRequest(doc, doc.pages);
  const r = await run(m, req);
  const expectIn = req.messages[0].content.length + req.messages[1].content.length;
  assert.deepEqual(r.usage, { inputTokens: expectIn, outputTokens: r.content.length });
  assert.equal(r.ok, true);
  assert.equal(r.model, "mock-cards");
});

test("英文文献：摘录是英文（走翻译），翻译阶段返回条数一致的简体中文", async () => {
  const doc = mkDoc("W01", 6, true);
  const m = createMockCardModel();
  const p = parseCard((await run(m, buildWholeCardRequest(doc, doc.pages))).content, { pageCount: 6 });
  assert.equal(p.ok, true);
  assert.ok(p.card.items.every(it => isEnglishQuote(it.quote)), "摘录全是英文");
  assert.equal(countVerified(verifyCard(p.card, doc)), 5, "英文摘录也能在原文里找到");
  const t = await run(m, buildTranslateRequest(doc, p.card.items.map(i => i.quote)));
  const pt = parseTranslations(t.content, 5);
  assert.equal(pt.ok, true, pt.reason);
  assert.equal(pt.translations.length, 5);
  assert.equal(m.calls[1].phase, "translate");
});

test("汇总：每一项只能从输入的摘录里挑、页码照抄，解析时 fromQuotes 检查能过", async () => {
  const doc = mkDoc("A1", 6);
  const m = createMockCardModel();
  const half = n => buildWholeCardRequest(doc, doc.pages.slice(n, n + 3));
  const c1 = parseCard((await run(m, half(0))).content, { pageCount: 6 }).card;
  const c2 = parseCard((await run(m, half(3))).content, { pageCount: 6 }).card;
  const req = buildSummaryRequest(doc, [c1, c2]);
  const r = await run(m, req);
  const fromQuotes = [...c1.items, ...c2.items].map(x => ({ quote: x.quote, page: x.page }));
  const p = parseCard(r.content, { pageCount: 6, fromQuotes });
  assert.equal(p.ok, true, p.reason);
  assert.equal(m.calls[2].phase, "summary");
  assert.equal(countVerified(verifyCard(p.card, doc)), 5);
});

test("出错类场景：超时不返回、报错 500、网络断开、限流一次后正常、调用次数超限每次都是 429、Key 无效、余额不足", async () => {
  const doc = mkDoc("A1", 3);
  const req = () => buildWholeCardRequest(doc, doc.pages);
  const pending = createMockCardModel({ scenario: SCENARIOS.TIMEOUT }).chat(req());
  assert.equal(await Promise.race([pending.then(() => "returned", () => "rejected"), new Promise(r => setTimeout(() => r("pending"), 20))]), "pending");
  const e1 = await createMockCardModel({ scenario: SCENARIOS.ERROR }).chat(req()).catch(e => e);
  assert.equal(e1.kind, OUTCOME.ERROR);
  assert.equal(e1.status, 500);
  const e2 = await createMockCardModel({ scenario: SCENARIOS.NETWORK }).chat(req()).catch(e => e);
  assert.equal(e2.kind, OUTCOME.ERROR);
  assert.equal(e2.network, true);
  assert.match(e2.message, /网络断开/);
  const rl = createMockCardModel({ scenario: SCENARIOS.RATE_LIMIT });
  const e3 = await rl.chat(req()).catch(e => e);
  assert.equal(e3.kind, OUTCOME.RATE_LIMIT);
  assert.equal(e3.status, 429);
  assert.equal((await rl.chat(req())).outcome, OUTCOME.OK, "重新请求就正常");
  const q = createMockCardModel({ scenario: SCENARIOS.QUOTA });
  for (let i = 0; i < 4; i++) assert.equal((await q.chat(req()).catch(e => e)).kind, OUTCOME.RATE_LIMIT);
  const k = await createMockCardModel({ scenario: SCENARIOS.BAD_KEY }).chat(req()).catch(e => e);
  assert.equal(k.kind, OUTCOME.BAD_KEY);
  assert.equal(k.status, 401);
  assert.equal(k.retryable, false);
  assert.ok(k instanceof ModelError);
  const b = await createMockCardModel({ scenario: SCENARIOS.NO_BALANCE }).chat(req()).catch(e => e);
  assert.equal(b.kind, OUTCOME.NO_BALANCE);
  assert.equal(b.retryable, false);
});

test("不合格类场景：拒答、空结果、格式读不出来、缺项、页码超出、繁体中文、引用清单外的文献 → parseCard 各报各的原因；编造的摘录解析合格但核实不过", async () => {
  const doc = mkDoc("A1", 3);
  const req = () => buildWholeCardRequest(doc, doc.pages);
  const kindOf = async (sc, opts = {}) => { const m = createMockCardModel({ scenario: sc }); const r = await m.chat(req()); const p = parseCard(r.content, { pageCount: 3, allowedRefs: ["A1.pdf"], ...opts }); return { p, r, m }; };
  assert.equal((await kindOf(SCENARIOS.REFUSE)).p.kind, "REFUSE");
  assert.equal((await kindOf(SCENARIOS.REFUSE)).r.outcome, OUTCOME.REFUSE);
  assert.equal((await kindOf(SCENARIOS.EMPTY)).p.kind, "EMPTY");
  assert.equal((await kindOf(SCENARIOS.INVALID_FORMAT)).p.kind, "FORMAT");
  assert.equal((await kindOf(SCENARIOS.INVALID_MISSING)).p.kind, "MISSING");
  assert.equal((await kindOf(SCENARIOS.INVALID_PAGE)).p.kind, "PAGE");
  assert.equal((await kindOf(SCENARIOS.INVALID_LANGUAGE)).p.kind, "LANGUAGE");
  assert.match((await kindOf(SCENARIOS.INVALID_LANGUAGE)).p.reason, /不是简体中文/);
  const ref = await kindOf(SCENARIOS.INVALID_REF);
  assert.equal(ref.p.kind, "REF");
  assert.match(ref.p.reason, /W99/);
  assert.equal((await kindOf(SCENARIOS.INVALID_REF, { allowedRefs: ["A1.pdf", "W99 清单外的文献.pdf"] })).p.ok, true, "清单里有它就不算清单外");
  const fab = await kindOf(SCENARIOS.INVALID_FABRICATED);
  assert.equal(fab.p.ok, true, "编造的摘录页码在范围内，P10 查不出");
  assert.equal(countVerified(verifyCard(fab.p.card, doc)), 0, "核实时全部「未核实」");
  assert.equal((await kindOf(SCENARIOS.OK)).p.ok, true);
});

test("只返回 1 条能核实的摘录（ER48）：解析合格，核实只有 1 条，重新请求还是这样", async () => {
  const doc = mkDoc("N17", 5);
  const m = createMockCardModel({ scenario: SCENARIOS.ONE_VERIFIED });
  for (let i = 0; i < 2; i++) {
    const p = parseCard((await run(m, buildWholeCardRequest(doc, doc.pages))).content, { pageCount: 5 });
    assert.equal(p.ok, true);
    const v = verifyCard(p.card, doc);
    assert.equal(countVerified(v), 1);
    assert.equal(v.tooFewEvidence, true);
    assert.equal(v.items[0].verified, true);
  }
});

test("汇总时改写摘录（ER47）：只对汇总请求起作用，fromQuotes 检查报「汇总时引用了不存在的摘录」", async () => {
  const doc = mkDoc("W05", 4);
  const m = createMockCardModel({ scenario: SCENARIOS.SUMMARY_BAD });
  const c = parseCard((await run(m, buildWholeCardRequest(doc, doc.pages.slice(0, 2)))).content, { pageCount: 4 }).card;
  assert.equal(c.items[0].quote.includes("改写"), false, "抽要点的请求正常");
  const s = await run(m, buildSummaryRequest(doc, [c]));
  const p = parseCard(s.content, { pageCount: 4, fromQuotes: c.items.map(x => ({ quote: x.quote, page: x.page })) });
  assert.equal(p.ok, false);
  assert.equal(p.kind, "QUOTE");
});

test("场景怎么选：按篇（byName 能用编号对上文件名、不误伤 N170）优先于 byId、优先于全局；全局可以是函数；不认识的场景名当正常", async () => {
  const doc = (id, n, name) => ({ ...mkDoc(id, n), name });
  const m = createMockCardModel({ scenario: SCENARIOS.OK, byName: { N17: SCENARIOS.BAD_KEY, W05: SCENARIOS.NO_BALANCE }, byId: { x9: SCENARIOS.REFUSE } });
  const pick = (d, extra = {}) => m.chat({ ...buildWholeCardRequest(d, d.pages), meta: { ...buildWholeCardRequest(d, d.pages).meta, ...extra } }).catch(e => e);
  assert.equal((await pick(mkDoc("N17", 2))).kind, OUTCOME.BAD_KEY);
  assert.equal((await pick(doc("N170", 2, "N170 - something.pdf"))).outcome, OUTCOME.OK, "N17 不对上 N170");
  assert.equal((await pick(mkDoc("W05", 2))).kind, OUTCOME.NO_BALANCE);
  assert.equal((await pick(mkDoc("zz", 2), { docId: "x9" })).outcome, OUTCOME.REFUSE);
  assert.equal((await pick(mkDoc("A1", 2), { docId: "x9", name: "N17" })).kind, OUTCOME.BAD_KEY, "byName 优先于 byId");
  const fn = createMockCardModel({ scenario: r => (r.meta?.name === "B2.pdf" ? SCENARIOS.EMPTY : SCENARIOS.OK) });
  assert.equal((await fn.chat(buildWholeCardRequest(mkDoc("B2", 2), mkDoc("B2", 2).pages))).content, "");
  assert.equal((await createMockCardModel({ scenario: "no-such" }).chat(buildWholeCardRequest(mkDoc("A1", 2), mkDoc("A1", 2).pages))).outcome, OUTCOME.OK);
  assert.equal(nameMatches("N17.pdf", "N17"), true);
  assert.equal(nameMatches("N17 - xxx.pdf", "n17"), true);
  assert.equal(nameMatches("N170.pdf", "N17"), false);
  assert.equal(nameMatches("xN17.pdf", "N17"), false);
  assert.equal(nameMatches("N17.pdf", ""), false);
});

test("网址上的写法：mockScenario 是全局，mockFile 按篇（id: 开头是按编号），不认识的场景名和不合规格式的忽略，mockDelay 是等待毫秒", () => {
  const r = parseMockScenarios("?mock=1&mockScenario=rate_limit&mockFile=N17:timeout,W05:refuse,id:abc:bad_key,N01:nope,bad&mockDelay=200");
  assert.equal(r.global, "rate_limit");
  assert.deepEqual(r.byName, { N17: "timeout", W05: "refuse" });
  assert.deepEqual(r.byId, { abc: "bad_key" });
  assert.equal(r.delayMs, 200);
  assert.deepEqual(parseMockScenarios(""), { global: "", byName: {}, byId: {}, delayMs: 0 });
});

test("等待和计时可以注入；calls 记每次调用的阶段、编号、场景、结果", async () => {
  let t = 0;
  const m = createMockCardModel({ delayMs: 50, sleep: async ms => { t += ms; }, now: () => t });
  const r = await m.chat(buildWholeCardRequest(mkDoc("A1", 2), mkDoc("A1", 2).pages));
  assert.equal(t, 50);
  assert.equal(r.elapsedMs, 50);
  assert.deepEqual([m.calls[0].phase, m.calls[0].docId, m.calls[0].scenario, m.calls[0].outcome], ["card", "A1", "ok", "ok"]);
  assert.equal(m.provider, "mock");
});
