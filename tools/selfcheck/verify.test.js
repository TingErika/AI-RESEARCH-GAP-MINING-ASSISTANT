/* 自测：verify.js（摘录自动核实；04 的 P9、P39、ER14、ER48、AC56） */
import test from "node:test";
import assert from "node:assert/strict";
import { verifyQuote, verifyCard, countVerified, isEvidence, VERIFIED, VERIFIED_OCR, UNVERIFIED, TOO_FEW_EVIDENCE, MIN_VERIFIED } from "../../web/app/core/verify.js";
import { NOT_FOUND } from "../../web/app/core/card-parse.js";

const doc = {
  id: "d", ocrPages: [4],
  pages: [
    { page: 1, text: "本文研究人工智能对就业的影响，使用 2010 至 2020 年的数据。" },
    { page: 2, text: "We find that exposure to AI reduces employment in routine-\nintensive occupations." },
    { page: 3, text: "数据来自劳动力调查。" },
    { page: 4, text: null },                                              /* 识别以前没有文字 */
    { page: 5, text: "结论：暴露度高的职业就业减少。" },
    { page: 6, text: null },
  ],
};
const mk = items => ({ items });

test("P9 的门槛是 3 条；状态用词照 04", () => {
  assert.equal(MIN_VERIFIED, 3);
  assert.equal(VERIFIED, "已核实");
  assert.equal(VERIFIED_OCR, "已核实（识别文字）");
  assert.equal(UNVERIFIED, "未核实");
  assert.equal(NOT_FOUND, "文中未找到");
});

test("所标的页逐字找到 → 已核实，页码不变", () => {
  const r = verifyQuote(doc, "本文研究人工智能对就业的影响", 1);
  assert.equal(r.verified, true);
  assert.equal(r.status, VERIFIED);
  assert.equal(r.page, 1);
  assert.equal(r.by, "text");
  assert.deepEqual(r.searched, [1]);
});

test("统一空格换行、全角半角、大小写、连字、行末断词之后一致 → 已核实；其它改动 → 未核实", () => {
  assert.equal(verifyQuote(doc, "we find that exposure to ai reduces employment", 2).verified, true);
  assert.equal(verifyQuote(doc, "routine intensive occupations", 2).verified, true, "行末断词的连字符");
  assert.equal(verifyQuote(doc, "本文研究人工智能对就业的影响，使用２０１０至", 1).verified, true, "全角数字");
  assert.equal(verifyQuote(doc, "本文研究了人工智能对就业的影响", 1).verified, false, "多了一个字");
  assert.equal(verifyQuote(doc, "本文研究人工智能对就业的影响！", 1).verified, false, "标点不同");
  assert.equal(verifyQuote(doc, "这句话原文里没有", 1).verified, false);
  const nf = verifyQuote(doc, "这句话原文里没有", 1);
  assert.equal(nf.status, UNVERIFIED);
  assert.equal(nf.page, 1, "没找到时页码是原来标的");
});

test("所标的页找不到、前后各一页找到 → 仍算已核实，页码改正过来；隔两页不算", () => {
  const r = verifyQuote(doc, "数据来自劳动力调查", 2);
  assert.equal(r.verified, true);
  assert.equal(r.page, 3, "页码改正");
  assert.deepEqual(r.searched, [2, 1, 3]);
  assert.equal(verifyQuote(doc, "数据来自劳动力调查", 4).page, 3, "后一页找到");
  assert.equal(verifyQuote(doc, "数据来自劳动力调查", 5).verified, false, "隔了两页不算");
  assert.equal(verifyQuote(doc, "数据来自劳动力调查", 1).verified, false);
  /* 页码不是数的：前后没有可找的，未核实 */
  assert.equal(verifyQuote(doc, "数据来自劳动力调查", null).verified, false);
  assert.equal(verifyQuote(doc, "数据来自劳动力调查", "abc").verified, false);
  /* 边界：第 1 页的前一页不存在，只有后面 */
  assert.equal(verifyQuote(doc, "数据来自劳动力调查", 4).searched.includes(3), true);
});

test("识别出来的页：摘录是和识别出的文字比对的，标「已核实（识别文字）」；识别以前那页没有文字，找不到", () => {
  assert.equal(verifyQuote(doc, "任何一句话", 4).verified, false, "识别以前第 4 页没有文字");
  const after = { ...doc, pages: doc.pages.map(p => (p.page === 4 ? { page: 4, text: "识别出来的第四页文字。" } : p)) };
  const r = verifyQuote(after, "识别出来的第四页文字", 4);
  assert.equal(r.verified, true);
  assert.equal(r.status, VERIFIED_OCR);
  assert.equal(r.by, "ocr");
  /* 文字页上的摘录哪怕在识别页前后找到，按摘录所在的页定 */
  assert.equal(verifyQuote(after, "识别出来的第四页文字", 3).status, VERIFIED_OCR);
  assert.equal(verifyQuote(after, "数据来自劳动力调查", 4).status, VERIFIED);
});

test("一整张卡片：每项加核实状态，「文中未找到」的不算；已核实不到 3 条标「能用的证据太少」，不当支撑", () => {
  const card = mk([
    { item: "研究问题", text: "t", quote: "本文研究人工智能对就业的影响", page: 1 },
    { item: "数据或材料", text: "t", quote: "数据来自劳动力调查", page: 2 },
    { item: "方法", text: "t", quote: "改写过的句子", page: 2 },
    { item: "主要结论", text: "t", quote: NOT_FOUND, page: null },
    { item: "作者自己提到的不足与未来方向", text: "t", quote: "暴露度高的职业就业减少", page: 5 },
  ]);
  const v = verifyCard(card, doc);
  assert.equal(countVerified(v), 3);
  assert.equal(v.verifiedCount, 3);
  assert.equal(v.tooFewEvidence, false);
  assert.equal(v.evidenceNote, undefined);
  assert.deepEqual(v.items.map(i => i.status), [VERIFIED, VERIFIED, UNVERIFIED, NOT_FOUND, VERIFIED]);
  assert.equal(v.items[1].page, 3, "页码改正过来");
  assert.equal(v.items[3].notFound, true);
  assert.equal(isEvidence(v), true);
  assert.equal(card.items[1].page, 2, "不改传入的卡片");
  /* 只核实了 1 条 */
  const few = verifyCard(mk([
    { item: "研究问题", text: "t", quote: "本文研究人工智能对就业的影响", page: 1 },
    { item: "数据或材料", text: "t", quote: "改写过的句子", page: 2 },
    { item: "方法", text: "t", quote: "改写过的句子", page: 2 },
    { item: "主要结论", text: "t", quote: "改写过的句子", page: 5 },
    { item: "作者自己提到的不足与未来方向", text: "t", quote: NOT_FOUND, page: null },
  ]), doc);
  assert.equal(few.verifiedCount, 1);
  assert.equal(few.tooFewEvidence, true);
  assert.equal(few.evidenceNote, undefined, "「能用的证据太少」这几个字由流程写进 evidenceNote，这里只给判断");
  assert.equal(TOO_FEW_EVIDENCE, "能用的证据太少");
  assert.equal(isEvidence(few), false);
  /* 全部未核实、全部文中未找到是特例 */
  assert.equal(verifyCard(mk(card.items.map(i => ({ ...i, quote: "不存在" }))), doc).tooFewEvidence, true);
  assert.equal(verifyCard(mk(card.items.map(i => ({ ...i, quote: NOT_FOUND, page: null }))), doc).verifiedCount, 0);
  /* 卡片上的其它字段（翻译等）保留 */
  const v3 = verifyCard({ ...card, docId: "x", items: card.items.map((i, k) => (k === 0 ? { ...i, translation: "译" } : i)) }, doc);
  assert.equal(v3.docId, "x");
  assert.equal(v3.items[0].translation, "译");
});
