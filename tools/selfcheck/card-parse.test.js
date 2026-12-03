/* 自测：card-parse.js（返回内容的解析和合格性检查；04 的 P10、P48、ER13） */
import test from "node:test";
import assert from "node:assert/strict";
import { parseCard, parseTranslations, extractJson, looksLikeRefusal, isSimplifiedChinese, isEnglishQuote, matchInputQuote, INVALID, CARD_ITEMS, NOT_FOUND } from "../../web/app/core/card-parse.js";
import { normalizeText } from "../../web/app/core/normalize.js";

const good = (over = {}) => ({
  items: CARD_ITEMS.map((name, i) => ({ item: name, text: "这是第 " + (i + 1) + " 项的概括。", quote: "原文第 " + (i + 1) + " 句。", page: i + 1, ...over })),
});
const J = x => JSON.stringify(x);

test("合格的卡片：5 项齐全、每项有概括、摘录、页码 → { ok: true, card }，项按 5 项的固定顺序", () => {
  const r = parseCard(J(good()), { pageCount: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.card.items.length, 5);
  assert.deepEqual(r.card.items.map(i => i.item), CARD_ITEMS);
  assert.equal(r.card.items[0].page, 1);
  assert.equal(r.card.notFoundCount, 0);
  /* 顺序乱了按名字对回去；围栏、前后废话都能读 */
  const shuffled = { items: [...good().items].reverse() };
  const r2 = parseCard("好的，结果如下：\n```json\n" + J(shuffled) + "\n```", { pageCount: 10 });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.card.items.map(i => i.page), [1, 2, 3, 4, 5]);
  /* 页码写成字符串、写成「第 3 页」也认 */
  const r3 = parseCard(J({ items: good({ page: "3" }).items.map((it, i) => (i === 0 ? { ...it, page: "第 3 页" } : it)) }), { pageCount: 10 });
  assert.equal(r3.ok, true);
  assert.equal(r3.card.items[0].page, 3);
  assert.equal(r3.card.items[1].page, 3);
});

test("「文中未找到」：quote 写「文中未找到」或 page 为 null 的项不算缺项，不查页码；概括空着就写「文中未找到」", () => {
  const items = good().items.map((it, i) => (i === 1 ? { item: it.item, text: "", quote: NOT_FOUND, page: null } : it));
  const r = parseCard(J({ items }), { pageCount: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.card.items[1].notFound, true);
  assert.equal(r.card.items[1].page, null);
  assert.equal(r.card.items[1].text, NOT_FOUND);
  assert.equal(r.card.notFoundCount, 1);
});

test("不合格：返回空的内容、拒答", () => {
  assert.deepEqual(parseCard("", {}), { ok: false, kind: "EMPTY", reason: INVALID.EMPTY });
  assert.deepEqual(parseCard("   \n ", {}), { ok: false, kind: "EMPTY", reason: INVALID.EMPTY });
  assert.equal(parseCard("抱歉，我不能帮助你整理这篇文献。", {}).kind, "REFUSE");
  assert.equal(parseCard("I'm sorry, but I can't help with that request.", {}).kind, "REFUSE");
  assert.equal(looksLikeRefusal("I am sorry, I cannot assist with that."), true);
  assert.equal(looksLikeRefusal(J(good())), false, "有 JSON 的不算拒答");
  assert.equal(parseCard(null, {}).kind, "EMPTY");
});

test("不合格：格式读不出来（不是 JSON、没有 items、JSON 坏了）", () => {
  assert.equal(parseCard("以下是要点卡片：1. 研究问题……", {}).kind, "FORMAT");
  assert.equal(parseCard(J({ result: [] }), {}).kind, "FORMAT");
  assert.equal(parseCard('{"items": [', {}).kind, "FORMAT");
  assert.equal(extractJson('{"items": ['), null);
  assert.equal(extractJson(""), null);
  assert.deepEqual(extractJson("x {\"a\":1} y"), { a: 1 });
});

test("不合格：缺了必填的项（只有 4 项、某项没概括、某项没摘录）", () => {
  const four = parseCard(J({ items: good().items.slice(0, 4) }), { pageCount: 10 });
  assert.equal(four.kind, "MISSING");
  assert.match(four.reason, /4 项/);
  const noText = parseCard(J({ items: good().items.map((it, i) => (i === 2 ? { ...it, text: "" } : it)) }), { pageCount: 10 });
  assert.equal(noText.kind, "MISSING");
  assert.match(noText.reason, /方法没有概括/);
  const noQuote = parseCard(J({ items: good().items.map((it, i) => (i === 0 ? { ...it, quote: "" } : it)) }), { pageCount: 10 });
  assert.equal(noQuote.kind, "MISSING");
});

test("不合格：页码超出这篇文献的页数、页码不是正整数", () => {
  const r = parseCard(J(good()), { pageCount: 4 });
  assert.equal(r.kind, "PAGE");
  assert.match(r.reason, /第 5 页，这篇共 4 页/);
  assert.equal(parseCard(J(good()), { pageCount: null }).ok, true, "不知道页数时不查范围");
  assert.equal(parseCard(J(good({ page: 0 })), { pageCount: 10 }).kind, "PAGE");
  assert.equal(parseCard(J(good({ page: 1.5 })), { pageCount: 10 }).kind, "PAGE");
  assert.equal(parseCard(J(good({ page: "abc" })), { pageCount: 10 }).kind, "PAGE");
});

test("不合格：该用简体中文的地方不是简体中文（繁体、英文、日文假名、没有汉字）", () => {
  const trad = parseCard(J(good({ text: "本文探討人工智慧對就業之影響" })), { pageCount: 10 });
  assert.equal(trad.kind, "LANGUAGE");
  assert.equal(parseCard(J(good({ text: "This paper studies AI and employment." })), { pageCount: 10 }).kind, "LANGUAGE");
  assert.equal(parseCard(J(good({ text: "これは日本語です" })), { pageCount: 10 }).kind, "LANGUAGE");
  assert.equal(parseCard(J(good({ text: "12345" })), { pageCount: 10 }).kind, "LANGUAGE");
  assert.equal(parseCard(J(good()), { pageCount: 10 }).ok, true);
  /* 判定函数本身 */
  assert.equal(isSimplifiedChinese("人工智能对就业的影响（含标点、English 混排）"), true);
  assert.equal(isSimplifiedChinese("勞動力"), false);
  assert.equal(isSimplifiedChinese(""), false);
  assert.equal(isSimplifiedChinese(null), false);
});

test("不合格：引用了本次清单里没有的文献（ref、source、「文献」字段）；清单内的和没写的都算合格", () => {
  const refs = ["A1.pdf", "B2.pdf"];
  const bad = parseCard(J(good({ ref: "W99.pdf" })), { pageCount: 10, allowedRefs: refs });
  assert.equal(bad.kind, "REF");
  assert.match(bad.reason, /W99\.pdf/);
  assert.equal(parseCard(J(good({ ref: "A1.pdf" })), { pageCount: 10, allowedRefs: refs }).ok, true);
  assert.equal(parseCard(J(good({ source: "C3.pdf" })), { pageCount: 10, allowedRefs: refs }).kind, "REF");
  assert.equal(parseCard(J(good({ ref: "X.pdf" })), { pageCount: 10, allowedRefs: null }).ok, true, "没给清单就不查");
  assert.equal(parseCard(J(good({ ref: "A1.pdf" })), { pageCount: 10 }).card.items[0].ref, undefined, "内部字段不带出去");
});

test("不合格：汇总时引用了不存在的摘录（改写、页码换了、拼了两条）", () => {
  const fromQuotes = [{ quote: "原文第 1 句。", page: 1 }, { quote: "原文第 2 句。", page: 2 }];
  const card = good().items.map((it, i) => ({ ...it, quote: i < 2 ? fromQuotes[i].quote : NOT_FOUND, page: i < 2 ? fromQuotes[i].page : null }));
  assert.equal(parseCard(J({ items: card }), { pageCount: 10, fromQuotes }).ok, true);
  /* 规范化后一致也算（空格、全角半角） */
  const card2 = card.map((it, i) => (i === 0 ? { ...it, quote: "原文第１句。" } : it));
  assert.equal(parseCard(J({ items: card2 }), { pageCount: 10, fromQuotes }).ok, true);
  const card3 = card.map((it, i) => (i === 0 ? { ...it, quote: "原文第 1 句（改写）。" } : it));
  assert.equal(parseCard(J({ items: card3 }), { pageCount: 10, fromQuotes }).kind, "QUOTE");
  const card4 = card.map((it, i) => (i === 1 ? { ...it, page: 3 } : it));
  /* v0.2（W07 的缺陷）：摘录和输入一致、只是页码写错了，也算一致，页码用输入的那一条 */
  const p4 = parseCard(J({ items: card4 }), { pageCount: 10, fromQuotes });
  assert.equal(p4.ok, true);
  assert.equal(p4.card.items[1].page, 2, "页码改成输入的那一条的");
});

test("W07 的缺陷：英文摘录只在空格、引号、破折号的写法上和输入不同，规范化以后一致，用输入的原文和页码", () => {
  const full = "The “wrong kind” of AI—task-based models—may reduce employment; we call this ‘hollowing out’.";
  const fromQuotes = [{ quote: full, page: 7 }];
  const mk = q => good().items.map((it, i) => (i === 2 ? { ...it, quote: q, page: 7 } : { ...it, quote: NOT_FOUND, page: null }));
  const p = parseCard(J({ items: mk('The "wrong kind" of AI-task-based models-may reduce employment; we call this \'hollowing out\'.') }), { pageCount: 15, fromQuotes });
  assert.equal(p.ok, true, "弯引号、破折号、空格的差别不算改写");
  assert.equal(p.card.items[2].quote, full, "卡片上用输入的原文");
  assert.equal(p.card.items[2].page, 7);
});

test("W07 的缺陷：模型照抄的是汇总输入里截短到 200 字的那一段，也算一致，卡片上用完整的原文", () => {
  const full = "Word ".repeat(60).trim() + " END-OF-QUOTE.";   /* 300 多个字符，超过 200 */
  const sent = full.slice(0, 200);
  assert.notEqual(normalizeText(sent), normalizeText(full));
  const fromQuotes = [{ quote: full, page: 3, sent }];
  const mk = q => good().items.map((it, i) => (i === 0 ? { ...it, quote: q, page: 3 } : { ...it, quote: NOT_FOUND, page: null }));
  assert.equal(parseCard(J({ items: mk(sent) }), { pageCount: 15, fromQuotes }).ok, true);
  assert.equal(parseCard(J({ items: mk(sent) }), { pageCount: 15, fromQuotes }).card.items[0].quote, full);
  /* 没给 sent 的旧用法：截短的对不上完整的，只有全文才一致 */
  assert.equal(parseCard(J({ items: mk(sent) }), { pageCount: 15, fromQuotes: [{ quote: full, page: 3 }] }).kind, "QUOTE");
  assert.equal(parseCard(J({ items: mk(full) }), { pageCount: 15, fromQuotes: [{ quote: full, page: 3 }] }).ok, true);
});

test("W07 的缺陷：摘录被改写、换成译文、或者换了文献，仍按不合格「汇总时引用了不存在的摘录」", () => {
  const en = "We find that exposure to task-based models reduces employment.";
  const fromQuotes = [{ quote: en, page: 4 }, { quote: "人工智能显著提升了生产率。", page: 2 }];
  const mk = q => good().items.map((it, i) => (i === 1 ? { ...it, quote: q, page: 4 } : { ...it, quote: NOT_FOUND, page: null }));
  assert.equal(parseCard(J({ items: mk("任务型模型降低了就业。") }), { pageCount: 15, fromQuotes }).kind, "QUOTE", "译文代替原文");
  assert.equal(parseCard(J({ items: mk("We find that task-based models raise employment.") }), { pageCount: 15, fromQuotes }).kind, "QUOTE", "改写");
  assert.equal(parseCard(J({ items: mk("Another paper says something else entirely.") }), { pageCount: 15, fromQuotes }).kind, "QUOTE", "编造");
  assert.equal(parseCard(J({ items: mk(en) }), { pageCount: 15, fromQuotes }).ok, true);
});

test("matchInputQuote：规范化一致就返回输入的那一条；空白串、对不上返回 null", () => {
  assert.equal(matchInputQuote("原文 第１句", [{ quote: "原文第 1 句。", page: 1 }]), null, "句号不同就不一致");
  assert.equal(matchInputQuote("原文 第１句。", [{ quote: "原文第 1 句。", page: 1 }])?.page, 1);
  assert.equal(matchInputQuote("   ", [{ quote: "x", page: 1 }]), null);
  assert.equal(matchInputQuote("x", null), null);
});

test("翻译的解析：条数一致、每句是简体中文；少一句、有空句、不是中文、格式不对都不合格", () => {
  const ok = parseTranslations(J({ translations: ["第一句的翻译。", "第二句的翻译。" ] }), 2);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.translations, ["第一句的翻译。", "第二句的翻译。"]);
  assert.equal(parseTranslations(J({ translations: ["只有一句。" ] }), 2).kind, "MISSING");
  assert.equal(parseTranslations(J({ translations: ["第一句。", "" ] }), 2).kind, "MISSING");
  assert.equal(parseTranslations(J({ translations: ["第一句。", "第二句的翻譯" ] }), 2).kind, "LANGUAGE");
  assert.equal(parseTranslations(J({ translations: ["第一句。", "second sentence." ] }), 2).kind, "LANGUAGE");
  assert.equal(parseTranslations("不是 JSON", 2).kind, "FORMAT");
  assert.equal(parseTranslations("", 2).kind, "EMPTY");
  assert.equal(parseTranslations("抱歉，我不能翻译。", 2).kind, "REFUSE");
  assert.equal(parseTranslations(J({ translations: ["第一句。"] }), null).ok, true, "不要求条数时不查");
});

test("英文摘录的判定：有拉丁字母、没有汉字", () => {
  assert.equal(isEnglishQuote("We find that exposure to AI reduces employment."), true);
  assert.equal(isEnglishQuote("本文研究 AI 的影响。"), false);
  assert.equal(isEnglishQuote("人工智能。"), false);
  assert.equal(isEnglishQuote("1234"), false);
});
