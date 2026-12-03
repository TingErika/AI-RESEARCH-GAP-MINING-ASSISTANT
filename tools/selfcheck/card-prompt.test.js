/* 自测：card-prompt.js（请求内容、页码标记、按页分段；04 的 TB108、P8、P9 第①条） */
import test from "node:test";
import assert from "node:assert/strict";
import {
  segmentPages, markPages, unmarkPages, textPages, buildCardRequest, buildSummaryRequest, buildTranslateRequest,
  chunkCards, requestChars, CARD_LIMITS, CARD_SYSTEM, SUMMARY_SYSTEM, TRANSLATE_SYSTEM, pageMark, quoteForSummary,
} from "../../web/app/core/card-prompt.js";
import { CARD_ITEMS, NOT_FOUND } from "../../web/app/core/card-parse.js";

const doc = {
  id: "d1", name: "A1.pdf", pageCount: 5,
  pages: [
    { page: 1, text: "第一页的研究问题。" }, { page: 2, text: null }, { page: 3, text: "   " },
    { page: 4, text: "第四页的方法。" }, { page: 5, text: "第五页的结论。" },
  ],
};

test("配置：每段 8000 字，取保守值，依据写在注释里（这里只查数字和它在一个合理的保守范围）", () => {
  assert.equal(CARD_LIMITS.segmentChars, 8000);
  assert.equal(CARD_LIMITS.summaryChars, 8000);
  assert.ok(CARD_LIMITS.segmentChars <= 8000, "厂商没选，取保守值：不超过最小的 8K 上下文");
  assert.equal(CARD_LIMITS.maxQuoteChars, 200);
});

test("页码标记：每页前面加【第 N 页】，只发有文字的页", () => {
  assert.equal(pageMark(7), "【第 7 页】");
  const pages = textPages(doc);
  assert.deepEqual(pages.map(p => p.page), [1, 4, 5], "null 和空白的页不发给模型");
  const s = markPages(pages);
  assert.equal(s, "【第 1 页】\n第一页的研究问题。\n\n【第 4 页】\n第四页的方法。\n\n【第 5 页】\n第五页的结论。");
  assert.deepEqual(unmarkPages(s), pages, "能从带标记的文字里把页拆回来");
  assert.deepEqual(unmarkPages("没有标记"), []);
});

test("按页分段：累加整页，加上下一页会超就另起一段；每页恰好属于一段、顺序不变", () => {
  const pages = [
    { page: 1, text: "a".repeat(30) }, { page: 2, text: "b".repeat(30) }, { page: 3, text: "c".repeat(30) }, { page: 4, text: "d".repeat(5) },
  ];
  const segs = segmentPages(pages, 70);
  assert.deepEqual(segs.map(s => [s.pages.map(p => p.page), s.chars]), [[[1, 2], 60], [[3, 4], 35]]);
  assert.deepEqual(segs.flatMap(s => s.pages.map(p => p.page)), [1, 2, 3, 4]);
  /* 单页超过上限的单独成段、不截断 */
  const segs2 = segmentPages([{ page: 1, text: "x".repeat(100) }, { page: 2, text: "y".repeat(10) }], 50);
  assert.deepEqual(segs2.map(s => [s.pages.map(p => p.page), s.chars]), [[[1], 100], [[2], 10]]);
  assert.deepEqual(segmentPages([], 100), []);
  assert.deepEqual(segmentPages([{ page: 1, text: "" }], 100), [{ pages: [{ page: 1, text: "" }], chars: 0 }]);
});

test("一段的请求：system 写明 5 项、页码标记、找不到写「文中未找到」、只返回 JSON；user 是带标记的文字；meta 带编号、名字、阶段", () => {
  const r = buildCardRequest(doc, { pages: textPages(doc) }, { allowedRefs: ["A1.pdf", "B2.pdf"] });
  assert.equal(r.messages[0].role, "system");
  assert.equal(r.messages[1].role, "user");
  for (const name of CARD_ITEMS) assert.ok(CARD_SYSTEM.includes(name), name);
  assert.ok(CARD_SYSTEM.includes("【第 N 页】"));
  assert.ok(CARD_SYSTEM.includes(NOT_FOUND));
  assert.ok(CARD_SYSTEM.includes("只返回一个 JSON 对象"));
  assert.ok(CARD_SYSTEM.includes("不要引用任何别的文献"));
  assert.ok(r.messages[1].content.startsWith("文献：A1.pdf（共 5 页，下面是第 1 至 5 页）"));
  assert.ok(r.messages[1].content.includes("【第 4 页】\n第四页的方法。"));
  assert.deepEqual(r.meta, { docId: "d1", name: "A1.pdf", phase: "card", pageCount: 5, allowedRefs: ["A1.pdf", "B2.pdf"] });
  assert.equal(requestChars(r), r.messages[0].content.length + r.messages[1].content.length);
});

test("汇总请求：输入只放 item、text、quote、page，摘录截到 200 字，「文中未找到」的 page 是 null；规则写明只能从已给出的摘录里挑", () => {
  const cards = [
    { items: [{ item: "研究问题", text: "t", quote: "q".repeat(300), page: 2, verified: true }, { item: "方法", text: "x", quote: NOT_FOUND, page: null }] },
    { items: [{ item: "研究问题", text: "u", quote: "short", page: 9, ref: "junk" }] },
  ];
  const r = buildSummaryRequest(doc, cards);
  assert.ok(SUMMARY_SYSTEM.includes("只能从输入各段已经给出的原文摘录里挑"));
  assert.ok(SUMMARY_SYSTEM.includes("page 照抄"));
  const input = JSON.parse(r.messages[1].content.split("（JSON）：\n")[1]);
  assert.equal(input[0].items[0].quote.length, 200);
  assert.equal(input[0].items[0].verified, undefined, "内部字段不发给模型");
  assert.deepEqual(input[0].items[1], { item: "方法", text: "x", quote: NOT_FOUND, page: null });
  assert.equal(input[1].items[0].ref, undefined);
  assert.equal(r.meta.phase, "summary");
  assert.equal(r.meta.level, 2);
});

test("翻译请求：英文摘录用 JSON 数组发过去，要求条数一致、只返回 translations", () => {
  const r = buildTranslateRequest(doc, ["hello world", "second one"]);
  assert.ok(TRANSLATE_SYSTEM.includes("translations"));
  assert.ok(TRANSLATE_SYSTEM.includes("简体中文"));
  assert.deepEqual(JSON.parse(r.messages[1].content), ["hello world", "second one"]);
  assert.equal(r.meta.phase, "translate");
  assert.equal(r.meta.count, 2);
});

test("分组：每组的输入字数不超过上限，顺序不变，一组合不下时单独成组", () => {
  const mk = (n, q) => ({ items: Array.from({ length: n }, (_, i) => ({ item: "研究问题", text: "t", quote: q, page: 1 })) });
  const cards = [mk(5, "a".repeat(50)), mk(5, "b".repeat(50)), mk(5, "c".repeat(50))];
  const one = JSON.stringify({ items: cards[0].items.map(it => ({ item: it.item, text: it.text, quote: it.quote, page: it.page })) }).length;
  assert.ok(one > 400 && one < 600, "一张约 " + one + " 字");
  const groups = chunkCards(cards, one * 2 + 10);
  assert.deepEqual(groups.map(g => g.length), [2, 1], "上限放得下两张就两张一组");
  assert.deepEqual(chunkCards(cards, 300).map(g => g.length), [2, 1], "上限很小时也至少两张一组，保证每层都在变少");
  assert.deepEqual(chunkCards(cards, 100000), [cards]);
  assert.deepEqual(chunkCards([], 100), []);
  assert.deepEqual(chunkCards([mk(5, "z".repeat(1000))], 100).map(g => g.length), [1], "单张超限也单独成组");
});

test("v0.2（W07 的缺陷）：汇总输入里的摘录截到 200 字（quoteForSummary），汇总请求的规则写明原样照抄原文、英文照抄英文不用译文", () => {
  const long = "Word ".repeat(60).trim();
  assert.equal(quoteForSummary(long).length, 200);
  assert.equal(quoteForSummary("短句"), "短句");
  assert.equal(quoteForSummary(null), "");
  const req = buildSummaryRequest(doc, [{ items: [{ item: "方法", text: "t", quote: long, page: 2 }] }, { items: [{ item: "方法", text: "t", quote: "短句", page: 3 }] }]);
  const input = JSON.parse(req.messages[1].content.split("（JSON）：")[1]);
  assert.equal(input[0].items[0].quote.length, 200);
  assert.equal(input[1].items[0].quote, "短句");
  assert.match(SUMMARY_SYSTEM, /原样照抄/);
  assert.match(SUMMARY_SYSTEM, /英文文献的摘录照抄英文原文，不要翻译成中文，不要用译文代替/);
  assert.match(SUMMARY_SYSTEM, /只能从输入各段已经给出的原文摘录里挑一条/);
});
