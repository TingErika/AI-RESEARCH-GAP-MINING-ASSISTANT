/* 自测：locate.js（在一页文字里找一句话，返回命中的起止位置） */
import test from "node:test";
import assert from "node:assert/strict";
import { locateQuote } from "../../web/app/core/locate.js";

const cp = (...codes) => String.fromCodePoint(...codes);
const NOT_FOUND = { found: false, start: -1, end: -1 };

test("完全一样的话：起止位置指回原文", () => {
  const page = "前一句话。本文利用工业企业层面数据，识别工业机器人应用对制造业就业的影响。后面还有。";
  const r = locateQuote(page, "本文利用工业企业层面数据，识别工业机器人应用对制造业就业的影响");
  assert.equal(r.found, true);
  assert.equal(page.slice(r.start, r.end), "本文利用工业企业层面数据，识别工业机器人应用对制造业就业的影响");
  assert.equal(r.start, 5);
  assert.equal(r.end, 5 + 31);
});

test("空格、换行、大小写、全角半角不同也算找到，位置指回原文的相应范围", () => {
  const page = "世界经济  2026  年第 8 期\n生成式人工智能应用显著降低了岗位平均薪资。\n";
  const r = locateQuote(page, "生成式 人工智能应用 显著降低了岗位平均薪资");
  assert.equal(r.found, true);
  assert.ok(page.slice(r.start, r.end).startsWith("生成式"));
  assert.ok(page.slice(r.start, r.end).endsWith("。") === false);
  assert.equal(page.slice(r.start, r.end), "生成式人工智能应用显著降低了岗位平均薪资");

  const page2 = "The  Labor\n\tMarket  Effects of ＡＩ (2024)";
  const r2 = locateQuote(page2, "the labor market effects of ai");
  assert.equal(r2.found, true);
  assert.equal(page2.slice(r2.start, r2.end), "The  Labor\n\tMarket  Effects of ＡＩ");

  const page3 = "结论：（显著）";
  const r3 = locateQuote(page3, "结论:(显著)");
  assert.equal(r3.found, true);
  assert.equal(page3.slice(r3.start, r3.end), "结论：（显著）");
});

test("行末断词和连字：摘录写成一个词，原文在行末断了", () => {
  const page = "We use payroll records to study how recent advances in AI relate to employ-\nment across occupations.";
  const r = locateQuote(page, "relate to employment across occupations");
  assert.equal(r.found, true);
  assert.equal(page.slice(r.start, r.end), "relate to employ-\nment across occupations");
  const page2 = "The " + cp(0xFB01) + "nancial sector";
  const r2 = locateQuote(page2, "the financial sector");
  assert.equal(r2.found, true);
  assert.equal(page2.slice(r2.start, r2.end), "The ﬁnancial sector");
});

test("找不到、摘录是空的、页面没文字", () => {
  const page = "本文研究人工智能对就业的影响。";
  assert.deepEqual(locateQuote(page, "原文没有这句话"), NOT_FOUND);
  assert.deepEqual(locateQuote(page, ""), NOT_FOUND);
  assert.deepEqual(locateQuote(page, "   \n "), NOT_FOUND);
  assert.deepEqual(locateQuote("", "任意"), NOT_FOUND);
  assert.deepEqual(locateQuote(null, "任意"), NOT_FOUND);
  /* 只差一个字也不算找到（其余必须逐字一致） */
  assert.deepEqual(locateQuote(page, "本文研究人工智能对就业的影响！"), NOT_FOUND);
});

test("同一句出现多次取第一处", () => {
  const page = "重复的句子。中间。重复的句子。";
  const r = locateQuote(page, "重复的句子");
  assert.equal(r.found, true);
  assert.equal(r.start, 0);
  assert.equal(page.slice(r.start, r.end), "重复的句子");
});

test("摘录带首尾空白也能找到，位置从第一个有字的地方开始", () => {
  const page = " 人工智能显著降低了岗位平均薪资。";
  const r = locateQuote(page, "  人工智能显著降低了岗位平均薪资 \n");
  assert.equal(r.found, true);
  assert.equal(page.slice(r.start, r.end), "人工智能显著降低了岗位平均薪资");
});
