/* 自测：normalize.js（文字规范化，04 的 P9 第②条） */
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeText, normalizeWithMap } from "../../web/app/core/normalize.js";

const cp = (...codes) => String.fromCodePoint(...codes);

test("全角的字母、数字、标点转成半角", () => {
  assert.equal(normalizeText("ＡＢＣｘｙｚ"), "abcxyz");
  assert.equal(normalizeText("１２３４５"), "12345");
  assert.equal(normalizeText("（ａ，ｂ；ｃ：ｄ）"), "(a,b;c:d)");
  assert.equal(normalizeText("５０％"), "50%");
  assert.equal(normalizeText("ｗｏｒｋｉｎｇ　ｐａｐｅｒ"), "workingpaper");
  /* 中文特有的标点没有半角对应，保留 */
  assert.equal(normalizeText("就业。影响、《报告》"), "就业。影响、《报告》");
});

test("英文不分大小写", () => {
  assert.equal(normalizeText("Artificial Intelligence"), normalizeText("ARTIFICIAL intelligence"));
  assert.equal(normalizeText("AI"), "ai");
  assert.equal(normalizeText("École"), "école");
});

test("英文连字 ﬁ ﬂ（以及同一组的 ﬀ ﬃ ﬄ ﬅ ﬆ）拆开", () => {
  assert.equal(normalizeText(cp(0xFB01) + "nancial " + cp(0xFB02) + "ow"), "financialflow");
  assert.equal(normalizeText("o" + cp(0xFB00) + " " + cp(0xFB03) + "cient " + cp(0xFB04) + "oor"), "offfficientffloor");
  assert.equal(normalizeText(cp(0xFB00)), "ff");
  assert.equal(normalizeText(cp(0xFB03)), "ffi");
  assert.equal(normalizeText(cp(0xFB05) + " " + cp(0xFB06)), "stst");
});

test("行末断词处的连字符去掉，其它连字符保留", () => {
  assert.equal(normalizeText("the exam-\nple shows"), "theexampleshows");
  assert.equal(normalizeText("exam- \n ple"), "example");
  assert.equal(normalizeText("exam-\r\nple"), "example");
  /* 换行后是大写字母，更像复合词被折行，连字符保留 */
  assert.equal(normalizeText("labor-\nMarket"), "labor-market");
  /* 不在行末的连字符保留 */
  assert.equal(normalizeText("well-known state-of-the-art"), "well-knownstate-of-the-art");
  /* 连字符前面不是字母，不算断词 */
  assert.equal(normalizeText("增长 -\n5%"), "增长-5%");
});

test("空格、换行、制表符、全角空格都去掉", () => {
  assert.equal(normalizeText("  a \t b \n c " + cp(0x3000) + " d\r\n"), "abcd");
  assert.equal(normalizeText("人工智能 就业\n影响"), "人工智能就业影响");
  assert.equal(normalizeText(""), "");
  assert.equal(normalizeText(null), "");
  assert.equal(normalizeText(undefined), "");
});

test("零宽字符和软连字符去掉（U+00AD U+200B U+200C U+200D U+2060 U+FEFF）", () => {
  assert.equal(normalizeText("a" + cp(0x200B) + "b" + cp(0xAD) + "c" + cp(0xFEFF)), "abc");
  assert.equal(normalizeText(cp(0x200C) + cp(0x200D) + cp(0x2060)), "");
});

test("先做 Unicode 规范化（NFC），带音标的字母的两种写法算一样", () => {
  const composed = cp(0xE9);              /* é 一个码位 */
  const decomposed = "e" + cp(0x301);     /* e + 组合用重音符 */
  assert.equal(normalizeText(composed), normalizeText(decomposed));
  assert.equal(normalizeText(composed), composed);
});

test("normalizeWithMap：map 指回原字符串的下标，展开的连字两个字符指同一个下标", () => {
  const r = normalizeWithMap("A " + cp(0xFB01) + " c");
  assert.equal(r.text, "afic");
  assert.deepEqual(r.map, [0, 2, 2, 4]);
  const r2 = normalizeWithMap("Ｂｃ");
  assert.equal(r2.text, "bc");
  assert.deepEqual(r2.map, [0, 1]);
  const r3 = normalizeWithMap("x-\ny");
  assert.equal(r3.text, "xy");
  assert.deepEqual(r3.map, [0, 3]);
});

test("v0.2（W07 的缺陷）：英文的弯引号、书名号、各种破折号、省略号统一写法（PDF 读出的和模型照抄的常常只差在这里）", () => {
  assert.equal(normalizeText("The “wrong kind” of AI"), normalizeText('The "wrong kind" of AI'));
  assert.equal(normalizeText("‘hollowing out’"), normalizeText("'hollowing out'"));
  assert.equal(normalizeText("AI—task based—models"), normalizeText("AI-task based-models"));
  assert.equal(normalizeText("AI–task‐based‑models"), normalizeText("AI-task-based-models"));
  assert.equal(normalizeText("more…"), normalizeText("more..."));
  assert.equal(normalizeText("«x»"), normalizeText('"x"'));
  assert.equal(normalizeText("—"), "-");
  /* 中文标点不动 */
  assert.equal(normalizeText("《报告》"), "《报告》");
  /* 带下标映射时，映射指着原文字符 */
  const r = normalizeWithMap("“a”");
  assert.equal(r.text, '"a"');
  assert.deepEqual(r.map, [0, 1, 2]);
});
