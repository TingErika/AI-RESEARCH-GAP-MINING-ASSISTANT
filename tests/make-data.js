/* 测试角色（Test）的测试数据：全部造在系统临时目录的一个文件夹里，不放进 06-MVP。
   用法：node 06-MVP/tests/make-data.js [目录]   （默认 %TEMP%/fgm-step1-test）
   造的东西：
     not-a-pdf.docx / notes.txt / picture.png     非 PDF 文件（AC01 要 .docx）
     fixtures/encrypted.pdf                        带密码的 PDF（用开发角色的 make-fixtures.js 造，只用来造输入；
                                                    要不要密码由 verify-data.js 用 pdftotext 另行确认）
     broken/garbage.pdf、truncated.pdf、fake.pdf   坏的 PDF（随机字节、截掉 40%、文本改名）
     big/over-50mb.pdf（50 MB + 1 字节）、exactly-50mb.pdf（正好 50 MB）
     folder-with-pdf/inner.pdf                     文件夹
     dup/A1-copy-same-bytes.pdf                    样本 A1 的字节完全相同的副本（名字不同）
     many/doc-01.pdf … doc-61.pdf（内容各不相同）+ doc-61-copy.pdf（和 doc-61 字节相同）+ 一个超长文件名
     garbled/*.pdf                                   给 04 v0.5 的 P5「整篇合计」乱码判定用的 7 个小 PDF（v0.2 加）：
         whole-garbled-pages-fine.pdf     2 页，每页按页看都正常（可读 ≥ 50、坏字符 0），整篇符号占 31.6% → 整篇乱码
         whole-exactly-30.pdf             1 页，70 个字母 + 30 个符号，整篇符号刚好三成 → 「三成以上」含三成，整篇乱码
         whole-under-30.pdf               1 页，72 个字母 + 28 个符号，整篇 28% → 不到三成，能读出文字
         scan-page-numbers-only.pdf       2 页，文字层只有页码「- 1 -」「- 2 -」（扫描件常见）→ 每页读不出，原因是「每一页都是图片」
         normal-text-control.pdf          1 页，100 个字母 + 10 个符号，整篇 9% → 能读出文字（对照组）
         partial-one-short-page.pdf       2 页，第 1 页正常、第 2 页只有 10 个字母 → 能读出文字，有 1 页需识别
         replacement-40-percent.pdf       1 页，60 个字母 + 40 个替换符 U+FFFD（用 Differences 把字符 A 映射到 /uniFFFD）→ 每页坏字符 40% 不到一半，
                                         整篇符号 40% → 整篇乱码（看替换符算不算「字母、数字、汉字以外的字符」）
   小 PDF 是这里手写的（Helvetica，不依赖任何库）。 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { makeFixtures } from "../tools/fixtures/make-fixtures.js";
import { SAMPLE_DIR } from "./drive.js";

export function simplePdf(text) {
  const esc = s => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const content = "BT /F1 18 Tf 60 720 Td (" + esc(text) + ") Tj ET\n";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
  const xref = out.length;
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n";
  for (const off of offsets) out += String(off).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return Buffer.from(out, "latin1");
}

/* 多页的小 PDF：pages 是每页的文字（"\n" 分行），10 号 Helvetica、WinAnsiEncoding（ASCII 的标点符号按原样读出）。
   differences 给了就写进字体的 /Encoding /Differences（给替换符 U+FFFD 用）。 */
export function textPdf(pages, { differences = null } = {}) {
  const esc = s => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    null, /* Pages，下面填 */
  ];
  const kids = [];
  for (const text of pages) {
    const lines = String(text).split("\n");
    let content = "BT /F1 10 Tf 50 750 Td\n";
    lines.forEach((ln, i) => { if (i) content += "0 -14 Td\n"; content += "(" + esc(ln) + ") Tj\n"; });
    content += "ET\n";
    const pageRef = objs.length + 1, contentRef = objs.length + 2, fontRef = 0;
    kids.push(pageRef + " 0 R");
    objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 FONTREF >> >> /Contents " + contentRef + " 0 R >>");
    objs.push("<< /Length " + Buffer.byteLength(content, "latin1") + " >>\nstream\n" + content + "endstream");
  }
  const fontRef = objs.length + 1;
  const enc = differences ? "<< /BaseEncoding /WinAnsiEncoding /Differences [" + differences + "] >>" : "/WinAnsiEncoding";
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding " + enc + " >>");
  objs[1] = "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + pages.length + " >>";
  for (let i = 0; i < objs.length; i++) if (typeof objs[i] === "string") objs[i] = objs[i].replace(/FONTREF/g, fontRef + " 0 R");
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
  const xref = out.length;
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n";
  for (const off of offsets) out += String(off).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return Buffer.from(out, "latin1");
}

function makeZeros(file, size) {
  const fd = fs.openSync(file, "w");
  fs.ftruncateSync(fd, size);
  fs.closeSync(fd);
}

export function listSamples() {
  return fs.readdirSync(SAMPLE_DIR).filter(f => /\.pdf$/i.test(f)).sort().map(f => path.join(SAMPLE_DIR, f));
}

export async function makeData(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const p = (...a) => path.join(dir, ...a);
  const mk = d => { fs.mkdirSync(d, { recursive: true }); return d; };

  /* 非 PDF */
  mk(p("nonpdf"));
  const notPdf = {
    docx: p("nonpdf", "not-a-pdf.docx"), txt: p("nonpdf", "notes.txt"), png: p("nonpdf", "picture.png"),
  };
  fs.writeFileSync(notPdf.docx, "这不是 Word 文件，只是改了名字的文本，用来试「只支持 PDF」。");
  fs.writeFileSync(notPdf.txt, "plain text, not a pdf");
  fs.writeFileSync(notPdf.png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));

  /* 带密码的 PDF：开发角色的造文件工具 */
  const fx = await makeFixtures(mk(p("fixtures")));
  const encrypted = fx["encrypted.pdf"].file;

  /* 坏的 PDF */
  mk(p("broken"));
  const good = simplePdf("Good document used to make a truncated copy for the broken file test.");
  const broken = {
    garbage: p("broken", "garbage.pdf"), truncated: p("broken", "truncated.pdf"), fake: p("broken", "fake.pdf"),
  };
  fs.writeFileSync(broken.garbage, crypto.randomBytes(4096));
  fs.writeFileSync(broken.truncated, good.subarray(0, Math.floor(good.length * 0.6)));
  fs.writeFileSync(broken.fake, "this file is called .pdf but it is plain text\n");

  /* 大文件 */
  mk(p("big"));
  const big = { over: p("big", "over-50mb.pdf"), exact: p("big", "exactly-50mb.pdf") };
  makeZeros(big.over, 50 * 1048576 + 1);
  makeZeros(big.exact, 50 * 1048576);

  /* 文件夹 */
  const folder = mk(p("folder-with-pdf"));
  fs.writeFileSync(path.join(folder, "inner.pdf"), simplePdf("A PDF inside a folder. It should not be read when the folder is dropped."));

  /* 副本：样本 A1 的字节完全相同的副本 */
  const samples = listSamples();
  const a1 = samples.find(f => path.basename(f).startsWith("A1_"));
  mk(p("dup"));
  const a1copy = p("dup", "A1-copy-same-bytes.pdf");
  fs.copyFileSync(a1, a1copy);
  /* 两个内容相同、名字不同的小 PDF（给「内容相同的两个文件只算一份」用） */
  const dupA = p("dup", "same-content-one.pdf"), dupB = p("dup", "same-content-two.pdf");
  const sameBytes = simplePdf("Two files with identical bytes but different names. Only one should count.");
  fs.writeFileSync(dupA, sameBytes);
  fs.writeFileSync(dupB, sameBytes);

  /* 61 个内容各不相同的小 PDF、1 个重复、1 个超长文件名 */
  const manyDir = mk(p("many"));
  const many = [];
  for (let i = 1; i <= 61; i++) {
    const f = path.join(manyDir, "doc-" + String(i).padStart(2, "0") + ".pdf");
    fs.writeFileSync(f, simplePdf("Test document number " + i + " for the step one acceptance test of the research gap tool. " + "x".repeat(i)));
    many.push(f);
  }
  const dup61 = path.join(manyDir, "doc-61-copy.pdf");
  fs.copyFileSync(many[60], dup61);
  const longName = path.join(manyDir, "L".repeat(48) + "-" + "very-long-file-name-".repeat(5) + ".pdf");
  fs.writeFileSync(longName, simplePdf("A document with a very long file name for the truncation check."));

  /* 给 04 v0.5 的 P5「整篇合计」乱码判定用的 7 个小 PDF（v0.2 加）。符号用 ! @ # $ % & * + = ?（WinAnsi 里就在 ASCII 位置）。
     期望的判定写在 scenarios.js（测试的预期来自 04 的 P5，不写在这里） */
  const garbledDir = mk(p("garbled"));
  const L = n => "abcdefghij".repeat(Math.ceil(n / 10)).slice(0, n);           /* n 个字母 */
  const S = n => "!@#$%&*+=?".repeat(Math.ceil(n / 10)).slice(0, n);            /* n 个符号 */
  const garbled = {
    wholePagesFine: p("garbled", "whole-garbled-pages-fine.pdf"),
    wholeExactly30: p("garbled", "whole-exactly-30.pdf"),
    wholeUnder30: p("garbled", "whole-under-30.pdf"),
    scanPageNumbers: p("garbled", "scan-page-numbers-only.pdf"),
    normalControl: p("garbled", "normal-text-control.pdf"),
    partialShort: p("garbled", "partial-one-short-page.pdf"),
    replacement40: p("garbled", "replacement-40-percent.pdf"),
  };
  fs.writeFileSync(garbled.wholePagesFine, textPdf([L(80) + " " + S(10), L(50) + " " + S(50)]));
  fs.writeFileSync(garbled.wholeExactly30, textPdf([L(70) + " " + S(30)]));
  fs.writeFileSync(garbled.wholeUnder30, textPdf([L(72) + " " + S(28)]));
  fs.writeFileSync(garbled.scanPageNumbers, textPdf(["- 1 -", "- 2 -"]));
  fs.writeFileSync(garbled.normalControl, textPdf([L(100) + " " + S(10)]));
  fs.writeFileSync(garbled.partialShort, textPdf([L(100), L(10)]));
  /* 字符 A（编码 65）映射到字形 uniFFFD，读出来是替换符 U+FFFD；60 个 b + 40 个 A */
  fs.writeFileSync(garbled.replacement40, textPdf(["b".repeat(60) + "A".repeat(40)], { differences: "65 /uniFFFD" }));

  return {
    dir, notPdf, encrypted, encryptedPassword: fx["encrypted.pdf"].password, fixtures: fx, broken, big, folder,
    a1copy, dupA, dupB, many, dup61, longName, samples, garbled,
    sizes: Object.fromEntries(Object.entries({ ...notPdf, encrypted, ...broken, ...big, a1copy, dupA, dupB, longName, ...garbled }).map(([k, f]) => [k, fs.statSync(f).size])),
  };
}

/* 当命令行脚本运行 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || path.join(process.env.TEMP || process.env.TMP, "fgm-step1-test");
  const d = await makeData(dir);
  console.log("测试数据目录：" + d.dir);
  for (const [k, v] of Object.entries(d.sizes)) console.log("  " + k.padEnd(10) + String(v).padStart(12) + "  " + v);
  console.log("  61 个小 PDF 在 many/，7 个乱码判定用的小 PDF 在 garbled/，带密码的 PDF 密码：" + d.encryptedPassword);
}
