/* 自测：pdf-text.js（P5 的逐页判定、整篇判定，以及用 pdf.js 读造出来的小文件） */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyPage, classifyDocument, extractPdfText, itemsToText,
  READ_STATUS, OCR_REASON, MIN_READABLE_CHARS, GARBLED_RATIO, SYMBOL_RATIO,
} from "../../web/app/core/pdf-text.js";
import { sha256Hex } from "../../web/app/core/fingerprint.js";
import { makeFixtures } from "../fixtures/make-fixtures.js";

const cp = (...codes) => String.fromCodePoint(...codes);
const repeat = (s, n) => s.repeat(n);
const EN = repeat("The quick brown fox jumps over the lazy dog. ", 3);   /* 135 个字母 */

/* ---------- classifyPage ---------- */

test("classifyPage：取不出文字层（null 或空串）算读不出文字", () => {
  assert.equal(classifyPage(null).kind, "unreadable");
  assert.equal(classifyPage(null).why, "no-text");
  assert.equal(classifyPage(undefined).kind, "unreadable");
  assert.equal(classifyPage("").kind, "unreadable");
  assert.equal(classifyPage("   \n\t ").kind, "unreadable");
  assert.equal(classifyPage("   ").why, "few-readable");
});

test("classifyPage：可读的字符不到 50 个算读不出文字，正好 50 个算能读出", () => {
  const n49 = repeat("a", MIN_READABLE_CHARS - 1);
  const n50 = repeat("a", MIN_READABLE_CHARS);
  assert.equal(classifyPage(n49).kind, "unreadable");
  assert.equal(classifyPage(n49).why, "few-readable");
  assert.equal(classifyPage(n49).readable, 49);
  assert.equal(classifyPage(n50).kind, "text");
  assert.equal(classifyPage(n50).readable, 50);
  /* 标点不算可读字符：49 个字母加很多标点还是不到 50 */
  assert.equal(classifyPage(n49 + repeat("，。、", 100)).kind, "unreadable");
});

test("classifyPage：替换符占到一半以上算乱码", () => {
  const half = repeat("a", 60) + repeat(cp(0xFFFD), 60);
  assert.equal(classifyPage(half).kind, "garbled");
  assert.equal(classifyPage(half).repl, 60);
  assert.equal(classifyPage(half).bad, 60);
  /* 刚好一半也算（一半以上含一半） */
  assert.equal(classifyPage(repeat("a", 50) + repeat(cp(0xFFFD), 50)).kind, "garbled");
  /* 不到一半不算 */
  const less = repeat("a", 80) + repeat(cp(0xFFFD), 20);
  assert.equal(classifyPage(less).kind, "text");
  assert.equal(classifyPage(less).repl, 20);
  assert.equal(classifyPage(less).bad, 20);
});

test("classifyPage：私有区字符（基本平面和第 15 平面）算坏字符，占一半以上算乱码", () => {
  assert.equal(classifyPage(repeat("字", 60) + repeat(cp(0xE001), 60)).kind, "garbled");
  assert.equal(classifyPage(repeat("字", 60) + repeat(cp(0xE001), 60)).pua, 60);
  assert.equal(classifyPage(repeat("字", 60) + repeat(cp(0xF0001), 60)).kind, "garbled");
  assert.equal(classifyPage(repeat("字", 100) + repeat(cp(0xE001), 20)).kind, "text");
  /* 私有区范围之外的附近字符不算（U+E000 之前的 U+D7FF 属于代理区，不会单独出现；用 U+F900 汉字兼容区试） */
  assert.equal(classifyPage(repeat("字", 60) + repeat(cp(0xF900), 60)).kind, "text");
});

test("classifyPage：控制字符算坏字符（换行和制表符除外），占一半以上算乱码", () => {
  assert.equal(classifyPage(repeat("a", 60) + repeat("\x01\x02", 30)).kind, "garbled");
  assert.equal(classifyPage(repeat("a", 60) + repeat("\x01\x02", 30)).ctrl, 60);
  assert.equal(classifyPage(repeat("a", 60) + repeat("\x7f", 60)).kind, "garbled");
  /* 换行和制表符不算坏字符 */
  const tabs = repeat("a\n\t", 60);
  assert.equal(classifyPage(tabs).kind, "text");
  assert.equal(classifyPage(tabs).ctrl, 0);
  assert.equal(classifyPage(tabs).bad, 0);
});

test("classifyPage：正常中文、正常英文算能读出文字", () => {
  const zh = "本文利用工业企业层面数据，识别工业机器人应用对制造业就业的影响。研究发现，生成式人工智能应用显著降低了岗位平均薪资。";
  const r = classifyPage(zh);
  assert.equal(r.kind, "text");
  assert.equal(r.readable, zh.replace(/[，。]/g, "").length);
  assert.equal(r.other, 4);   /* 两个逗号、两个句号 */
  assert.equal(r.bad, 0);
  const e = classifyPage(EN);
  assert.equal(e.kind, "text");
  assert.equal(e.readable, EN.replace(/[ .]/g, "").length);
  assert.equal(classifyPage("数字 2024 和 50.5% 也算可读").kind, "unreadable");   /* 不到 50 个 */
});

test("classifyPage：坏字符不到一半、但可读字符也不到 50 个，算读不出文字（先看条数）", () => {
  const r = classifyPage(repeat("a", 30) + repeat(cp(0xFFFD), 200));
  assert.equal(r.kind, "unreadable");
  assert.equal(r.why, "few-readable");
});

/* ---------- classifyDocument ---------- */

test("classifyDocument：每一页都读不出文字，整篇需识别，原因「每一页都是图片」", () => {
  const r = classifyDocument([{ page: 1, text: "" }, { page: 2, text: null }, { page: 3, text: " \n " }]);
  assert.equal(r.status, READ_STATUS.NEED_OCR);
  assert.equal(r.status, "需识别");
  assert.equal(r.reason, OCR_REASON.IMAGE);
  assert.equal(r.reason, "每一页都是图片");
  assert.equal(r.pageCount, 3);
  assert.equal(r.ocrPageCount, 3);
  assert.deepEqual(r.ocrPages, [1, 2, 3]);
});

test("classifyDocument：每一页都乱码，原因「读出来的文字是乱码」", () => {
  const g = () => repeat("a", 60) + repeat(cp(0xFFFD), 60);
  const r = classifyDocument([{ page: 1, text: g() }, { page: 2, text: g() }]);
  assert.equal(r.status, "需识别");
  assert.equal(r.reason, "读出来的文字是乱码");
});

test("classifyDocument：每一页都坏，两种都有时按多的那种写，一样多写「每一页都是图片」", () => {
  const g = () => repeat("a", 60) + repeat(cp(0xFFFD), 60);
  const mixed = classifyDocument([{ page: 1, text: g() }, { page: 2, text: g() }, { page: 3, text: "" }]);
  assert.equal(mixed.reason, "读出来的文字是乱码");
  const tie = classifyDocument([{ page: 1, text: g() }, { page: 2, text: "" }]);
  assert.equal(tie.reason, "每一页都是图片");
  const mostlyImg = classifyDocument([{ page: 1, text: g() }, { page: 2, text: "" }, { page: 3, text: "" }]);
  assert.equal(mostlyImg.reason, "每一页都是图片");
});

test("classifyDocument：只有一部分页读不出，整篇仍能读出文字，返回要识别的页码和页数", () => {
  const r = classifyDocument([{ page: 1, text: EN }, { page: 2, text: "" }, { page: 3, text: EN }, { page: 4, text: repeat("b", 60) + repeat("\x01", 60) }]);
  assert.equal(r.status, "能读出文字");
  assert.equal(r.reason, null);
  assert.equal(r.pageCount, 4);
  assert.deepEqual(r.ocrPages, [2, 4]);
  assert.equal(r.ocrPageCount, 2);
  /* 「有 N 页需识别」的 N 就是 ocrPageCount */
  const all = classifyDocument([{ page: 1, text: EN }]);
  assert.equal(all.status, "能读出文字");
  assert.equal(all.ocrPageCount, 0);
  assert.deepEqual(all.ocrPages, []);
});

test("classifyDocument：每页的统计带在 pages 里", () => {
  const r = classifyDocument([{ page: 1, text: EN }]);
  assert.equal(r.pages[0].page, 1);
  assert.equal(r.pages[0].kind, "text");
  assert.equal(r.pages[0].readable, EN.replace(/[ .]/g, "").length);
});

/* ---------- classifyDocument：整篇合计的乱码判定（04 v0.5 给 P5 加的一条；按页的判定在前面，整篇的在后） ---------- */

test("classifyDocument：整篇合计，字母数字汉字以外的字符刚好三成也算乱码（需识别，原因「读出来的文字是乱码」）", () => {
  /* 按页看这一页正常：70 个字母、没有坏字符；但 30 个符号正好占非空白字符的三成 */
  const r = classifyDocument([{ page: 1, text: repeat("a", 70) + repeat("-", 30) }]);
  assert.equal(r.pages[0].kind, "text");
  assert.equal(r.status, "需识别");
  assert.equal(r.reason, "读出来的文字是乱码");
  assert.equal(r.by, "whole");
  assert.equal(r.symbolRatio, SYMBOL_RATIO);
  assert.deepEqual(r.ocrPages, [1]);
  assert.equal(r.ocrPageCount, 1);
  /* 标点和坏字符合起来算：15 个符号加 15 个替换符也是三成（替换符按页不到一半，这一页按页仍算正常） */
  const mixed = classifyDocument([{ page: 1, text: repeat("a", 70) + repeat("-", 15) + repeat(cp(0xFFFD), 15) }]);
  assert.equal(mixed.pages[0].kind, "text");
  assert.equal(mixed.pages[0].bad, 15);
  assert.equal(mixed.status, "需识别");
  assert.equal(mixed.reason, "读出来的文字是乱码");
  assert.equal(mixed.symbolRatio, SYMBOL_RATIO);
});

test("classifyDocument：整篇合计，不到三成不算乱码；超过三成算", () => {
  const under = classifyDocument([{ page: 1, text: repeat("a", 71) + repeat("-", 29) }]);
  assert.equal(under.status, "能读出文字");
  assert.equal(under.reason, null);
  assert.equal(under.by, null);
  assert.ok(under.symbolRatio < SYMBOL_RATIO);
  assert.deepEqual(under.ocrPages, []);
  const over = classifyDocument([{ page: 1, text: repeat("a", 69) + repeat("-", 31) }]);
  assert.equal(over.status, "需识别");
  assert.equal(over.reason, "读出来的文字是乱码");
  assert.equal(over.by, "whole");
  assert.ok(over.symbolRatio > SYMBOL_RATIO);
});

test("classifyDocument：按页每一页都不乱，但整篇合计超过三成，整篇算乱码，每一页都按要识别算", () => {
  /* 三页按页看都正常：符号分别占 20%、45%、45%，都没有坏字符，可读字符都够 50 个；合起来 110/300 ≈ 36.7% */
  const texts = [repeat("a", 80) + repeat("-", 20), repeat("b", 55) + repeat("-", 45), repeat("c", 55) + repeat("-", 45)];
  const r = classifyDocument(texts.map((text, i) => ({ page: i + 1, text })));
  assert.deepEqual(r.pages.map(p => p.kind), ["text", "text", "text"]);
  assert.equal(r.status, "需识别");
  assert.equal(r.reason, "读出来的文字是乱码");
  assert.equal(r.by, "whole");
  assert.ok(r.symbolRatio > SYMBOL_RATIO && r.symbolRatio < 0.5);
  assert.deepEqual(r.ocrPages, [1, 2, 3]);
  assert.equal(r.ocrPageCount, 3);
  /* pages 里每一页的 kind 仍是按页的结果，没有被改写成 garbled */
  assert.equal(r.pages[1].kind, "text");
});

test("classifyDocument：按页正常、整篇也正常，不算乱码；空清单、整篇一个字都没有也不算", () => {
  const zh = "本文利用工业企业层面数据，识别工业机器人应用对制造业就业的影响。研究发现，生成式人工智能应用显著降低了岗位平均薪资。";
  const r = classifyDocument([{ page: 1, text: EN }, { page: 2, text: zh }]);
  assert.equal(r.status, "能读出文字");
  assert.equal(r.reason, null);
  assert.equal(r.by, null);
  /* 符号只有 EN 的 3 个句号和中文的 4 个标点 */
  const readable = EN.replace(/[ .]/g, "").length + zh.replace(/[，。]/g, "").length;
  assert.equal(r.symbolRatio, 7 / (readable + 7));
  assert.ok(r.symbolRatio < SYMBOL_RATIO);
  assert.deepEqual(r.ocrPages, []);
  const empty = classifyDocument([]);
  assert.equal(empty.status, "能读出文字");
  assert.equal(empty.symbolRatio, 0);
  const noText = classifyDocument([{ page: 1, text: "" }, { page: 2, text: null }, { page: 3, text: " \n\t " }]);
  assert.equal(noText.status, "需识别");
  assert.equal(noText.reason, "每一页都是图片");
  assert.equal(noText.by, "page");
  assert.equal(noText.symbolRatio, 0);
});

test("classifyDocument：每一页都读不出文字、整篇符号又超过三成（比如每页只剩页码），按页的判定优先，原因写「每一页都是图片」", () => {
  /* 每页只有「- 1 -」这种页码：1 个数字、2 个符号。按页可读字符不到 50 算读不出；整篇符号占 2/3，但它是扫描件不是乱码 */
  const r = classifyDocument([{ page: 1, text: "- 1 -" }, { page: 2, text: "- 2 -" }, { page: 3, text: "- 3 -" }]);
  assert.ok(r.symbolRatio > SYMBOL_RATIO);
  assert.equal(r.status, "需识别");
  assert.equal(r.reason, "每一页都是图片");
  assert.equal(r.by, "page");
  assert.deepEqual(r.ocrPages, [1, 2, 3]);
});

test("classifyDocument：每一页按页都乱码、整篇也超过三成，写「读出来的文字是乱码」；一半读不出一半乱码一样多时写「每一页都是图片」；只有一部分页坏、整篇超过三成的按整篇算", () => {
  const g = () => repeat("a", 60) + repeat(cp(0xFFFD), 60);
  const allGarbled = classifyDocument([{ page: 1, text: g() }, { page: 2, text: g() }]);
  assert.equal(allGarbled.reason, "读出来的文字是乱码");
  assert.equal(allGarbled.by, "page");
  assert.equal(allGarbled.symbolRatio, 0.5);
  /* 一页乱码（符号占一半）、一页读不出：按页的规则一样多写「每一页都是图片」，整篇合计 50% 也不改这个原因 */
  const tie = classifyDocument([{ page: 1, text: g() }, { page: 2, text: "" }]);
  assert.equal(tie.symbolRatio, 0.5);
  assert.equal(tie.reason, "每一页都是图片");
  assert.equal(tie.by, "page");
  assert.deepEqual(tie.ocrPages, [1, 2]);
  /* 一页按页乱码、一页按页正常、一页读不出：不是每一页都坏，整篇合计 100/220 ≈ 45.5%，按整篇算乱码，正常的那页也要识别 */
  const partial = classifyDocument([{ page: 1, text: g() }, { page: 2, text: repeat("b", 60) + repeat("-", 40) }, { page: 3, text: "" }]);
  assert.deepEqual(partial.pages.map(p => p.kind), ["garbled", "text", "unreadable"]);
  assert.equal(partial.reason, "读出来的文字是乱码");
  assert.equal(partial.by, "whole");
  assert.deepEqual(partial.ocrPages, [1, 2, 3]);
  assert.equal(partial.ocrPageCount, 3);
});

test("itemsToText：项与项之间加空格，行末加换行", () => {
  assert.equal(itemsToText([{ str: "世界经济" }, { str: "" }, { str: "", hasEOL: true }, { str: "2026" }]), "世界经济  \n2026 ");
  assert.equal(itemsToText([]), "");
  assert.equal(itemsToText([{ str: "a", hasEOL: true }]), "a\n");
});

/* ---------- 用 pdf.js 读造出来的小文件 ---------- */

const FIX_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "out", "fixtures");
let manifest = null;
test.before(async () => { manifest = await makeFixtures(FIX_DIR); });

async function readFixture(name) {
  return new Uint8Array(await readFile(manifest[name].file));
}

test("造出来的文件：英文、中文两篇能读出文字，页数都是 1，读页没有报错", async () => {
  for (const name of ["text-en.pdf", "text-zh.pdf"]) {
    const r = await extractPdfText(await readFixture(name));
    assert.equal(r.ok, true, name + "：" + JSON.stringify(r.error));
    assert.equal(r.pageCount, 1);
    assert.equal(r.pages.length, 1);
    assert.equal(r.pages[0].page, 1);
    assert.deepEqual(r.pageErrors, []);
    const c = classifyDocument(r.pages);
    assert.equal(c.status, "能读出文字", name + " 的文字：" + JSON.stringify(r.pages[0].text.slice(0, 80)));
    assert.ok(c.pages[0].readable >= MIN_READABLE_CHARS);
  }
  const zh = await extractPdfText(await readFixture("text-zh.pdf"));
  assert.ok(zh.pages[0].text.startsWith("本文研究人工智能对就业的影响"));
});

test("内容完全相同的副本指纹相同，名字像但内容不同的指纹不同", async () => {
  const a = await readFixture("text-en.pdf"), b = await readFixture("text-en-copy.pdf"), c = await readFixture("text-en-other.pdf");
  assert.equal(await sha256Hex(a), await sha256Hex(b));
  assert.notEqual(await sha256Hex(a), await sha256Hex(c));
  assert.equal(manifest["text-en.pdf"].size, manifest["text-en-copy.pdf"].size);
});

test("截断的 PDF 和不是 PDF 的文件：kind 是 broken，不抛异常", async () => {
  for (const name of ["truncated.pdf", "garbage.pdf"]) {
    const r = await extractPdfText(await readFixture(name));
    assert.equal(r.ok, false, name);
    assert.equal(r.kind, "broken", name);
    assert.ok(r.error.name && r.error.message, name);
  }
});

test("带密码的 PDF：不给密码和给错密码都是 password；给对密码能读出文字", async () => {
  const bytes = await readFixture("encrypted.pdf");
  const no = await extractPdfText(bytes);
  assert.equal(no.ok, false);
  assert.equal(no.kind, "password");
  assert.equal(no.error.name, "PasswordException");
  const wrong = await extractPdfText(bytes, { password: "wrong-one" });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.kind, "password");
  const right = await extractPdfText(bytes, { password: manifest["encrypted.pdf"].password });
  assert.equal(right.ok, true, JSON.stringify(right.error));
  assert.ok(right.pages[0].text.includes("The quick brown fox"));
  assert.equal(classifyDocument(right.pages).status, "能读出文字");
  /* 同一份字节数据连着用了四次，调用方手里的数据没有被 pdf.js 拿走 */
  assert.equal(bytes.length, manifest["encrypted.pdf"].size);
});

test("extractPdfText 也接受 ArrayBuffer", async () => {
  const bytes = await readFixture("text-en.pdf");
  const r = await extractPdfText(bytes.buffer.slice(0));
  assert.equal(r.ok, true);
});
