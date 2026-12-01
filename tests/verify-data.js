/* 测试角色（Test）：独立核对造出来的测试数据确实是要的样子（不用网页、不用开发的判定）。
   带密码的 PDF：用 pdftotext（poppler，和网页里的 pdf.js 不是同一个程序）试——不给密码要失败，给密码 test 要能读出文字。
   用法：node 06-MVP/tests/verify-data.js <数据目录>   结果写到 tests/evidence/step1/data-verification.{txt,json} */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { makeData } from "./make-data.js";
import { PDFTOTEXT, EVIDENCE_DIR } from "./drive.js";
import { classifyDoc, pageStats } from "./p5.js";

function pdftotext(args) {
  const r = spawnSync(PDFTOTEXT, ["-enc", "UTF-8", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

const lines = [];
const say = s => { lines.push(s); console.log(s); };
const results = {};

const dir = process.argv[2] || path.join(process.env.TEMP || process.env.TMP, "fgm-step1-test");
const d = await makeData(dir);
say("数据目录：" + d.dir);
say("pdftotext：" + PDFTOTEXT + "  版：" + pdftotext(["-v"]).err.split("\n")[0]);

/* 1 带密码的 PDF */
const encBytes = fs.readFileSync(d.encrypted);
const hasEncrypt = /\/Encrypt/.test(encBytes.toString("latin1"));
const noPw = pdftotext([d.encrypted, "-"]);
const wrongPw = pdftotext(["-upw", "wrong-password", d.encrypted, "-"]);
const rightPw = pdftotext(["-upw", d.encryptedPassword, d.encrypted, "-"]);
results.encrypted = { file: d.encrypted, size: encBytes.length, hasEncrypt, noPw, wrongPw, rightPw };
say("");
say("【带密码的 PDF】" + path.basename(d.encrypted) + "（" + encBytes.length + " 字节）");
say("  文件里有 /Encrypt：" + hasEncrypt);
say("  pdftotext 不给密码：退出码 " + noPw.status + "，输出 " + JSON.stringify(noPw.out.slice(0, 80)) + "，错误信息 " + JSON.stringify(noPw.err.slice(0, 120)));
say("  pdftotext 给错密码：退出码 " + wrongPw.status + "，输出 " + JSON.stringify(wrongPw.out.slice(0, 80)) + "，错误信息 " + JSON.stringify(wrongPw.err.slice(0, 120)));
say("  pdftotext 给对密码 " + d.encryptedPassword + "：退出码 " + rightPw.status + "，输出 " + JSON.stringify(rightPw.out.slice(0, 120)));
const encOk = hasEncrypt && noPw.status !== 0 && noPw.out === "" && rightPw.status === 0 && rightPw.out.length > 10;
say("  结论：这个文件确实要密码，密码 " + d.encryptedPassword + " 能打开 → " + (encOk ? "是" : "否（数据有问题）"));

/* 2 61 个小 PDF：各自能读出 1 页文字，内容互不相同 */
results.small = { count: d.many.length, readable: 0, onePage: 0, distinct: new Set(), sample: "" };
for (const f of d.many) {
  const r = pdftotext([f, "-"]);
  const pages = r.out.split("\f").filter(x => x.trim());
  if (r.status === 0 && r.out.length > 20) results.small.readable++;
  if (pages.length === 1) results.small.onePage++;
  results.small.distinct.add(sha(f));
  if (!results.small.sample) results.small.sample = path.basename(f) + " → " + JSON.stringify(r.out.slice(0, 90));
}
say("");
say("【61 个小 PDF】能读出文字 " + results.small.readable + " 个；正好 1 页 " + results.small.onePage + " 个；内容互不相同 " + results.small.distinct.size + " 种；例：" + results.small.sample);
say("  doc-61-copy.pdf 和 doc-61.pdf 的 SHA-256 相同：" + (sha(d.dup61) === sha(d.many[60])));

/* 3 坏的 PDF */
say("");
say("【坏的 PDF】");
results.broken = {};
for (const [k, f] of Object.entries(d.broken)) {
  const r = pdftotext([f, "-"]);
  results.broken[k] = { file: path.basename(f), size: fs.statSync(f).size, status: r.status, outLen: r.out.length, err: r.err.slice(0, 160) };
  say("  " + path.basename(f).padEnd(14) + String(fs.statSync(f).size).padStart(6) + " 字节  pdftotext 退出码 " + r.status + "，读到 " + r.out.length + " 个字符" + (r.err ? "，信息 " + JSON.stringify(r.err.split("\n")[0].slice(0, 100)) : ""));
}

/* 4 大文件 */
say("");
say("【大文件】over-50mb.pdf = " + fs.statSync(d.big.over).size + " 字节（50 MB + 1 = " + (50 * 1048576 + 1) + "）；exactly-50mb.pdf = " + fs.statSync(d.big.exact).size + " 字节（50 MB = " + 50 * 1048576 + "）");
results.big = { over: fs.statSync(d.big.over).size, exact: fs.statSync(d.big.exact).size };

/* 5 副本 */
const a1 = d.samples.find(f => path.basename(f).startsWith("A1_"));
const sameHash = sha(a1) === sha(d.a1copy);
say("");
say("【副本】A1 原件 SHA-256 " + sha(a1).slice(0, 16) + "…，A1-copy-same-bytes.pdf " + sha(d.a1copy).slice(0, 16) + "…，相同：" + sameHash + "；same-content-one/two 相同：" + (sha(d.dupA) === sha(d.dupB)));
results.copies = { a1Same: sameHash, smallSame: sha(d.dupA) === sha(d.dupB) };

/* 6 非 PDF、文件夹 */
say("");
say("【非 PDF】" + Object.values(d.notPdf).map(f => path.basename(f) + "（" + fs.statSync(f).size + " 字节）").join("、"));
say("【文件夹】" + d.folder + " 里面有 " + fs.readdirSync(d.folder).join("、"));
results.nonPdf = Object.fromEntries(Object.entries(d.notPdf).map(([k, f]) => [k, { file: path.basename(f), size: fs.statSync(f).size }]));
results.folder = { dir: d.folder, entries: fs.readdirSync(d.folder) };
results.longName = { name: path.basename(d.longName), length: path.basename(d.longName).length };
say("【超长文件名】" + results.longName.length + " 个字符");

/* 7 给 04 v0.5 的 P5「整篇合计」乱码判定用的 7 个小 PDF：用 pdftotext 读出来、按 p5.js 判一次，看是不是设计的样子。
     预期和 scenarios.js 的 GARBLE_EXPECT 一样（来自 04 的 P5）。网页里用的是 pdf.js，读出的字符数可能略有不同，这里只核 pdftotext 这一边 */
say("");
say("【乱码判定用的 7 个小 PDF】（pdftotext 读出，按 p5.js 判）");
const GARBLE_EXPECT = {
  wholePagesFine: ["需识别", "读出来的文字是乱码", 2], wholeExactly30: ["需识别", "读出来的文字是乱码", 1], wholeUnder30: ["能读出文字", "", 0],
  scanPageNumbers: ["需识别", "每一页都是图片", 2], normalControl: ["能读出文字", "", 0], partialShort: ["能读出文字", "", 1], replacement40: ["需识别", "读出来的文字是乱码", 1],
};
results.garbled = {}; let garbledOk = 0;
for (const [k, f] of Object.entries(d.garbled)) {
  const r = pdftotext([f, "-"]);
  const pages = r.out.split("\f"); if (pages.length && pages[pages.length - 1].trim() === "") pages.pop();
  const c = classifyDoc(pages);
  const exp = GARBLE_EXPECT[k];
  const repl = pages.reduce((s, t) => s + pageStats(t).repl, 0);
  /* replacement-40-percent.pdf：poppler 会把连续的相同字符合并，pdftotext 读出的替换符不到 40 个，按 pdftotext 判不到乱码；
     所以这一条只核「/uniFFFD 的映射有效（读出至少 1 个替换符）、60 个字母都在」，判定的那一边由网页（pdf.js）和 scenarios.js 验 */
  const ok = k === "replacement40" ? (repl >= 1 && c.total.readable === 60 && r.status === 0) : (c.status === exp[0] && c.reason === exp[1] && c.ocrPages.length === exp[2]);
  if (ok) garbledOk++;
  results.garbled[k] = { file: path.basename(f), size: fs.statSync(f).size, pdftotextStatus: r.status, pages: pages.length, status: c.status, reason: c.reason, ocrPages: c.ocrPages, by: c.by, symbolRatio: Number(c.symbolRatio.toFixed(4)), total: c.total, repl, ok };
  say("  " + path.basename(f).padEnd(30) + pages.length + " 页  pdftotext 退出码 " + r.status + "，非空白 " + c.total.nonWS + "、可读 " + c.total.readable + "、坏字符 " + c.total.bad + "（替换符 " + repl + "），整篇符号占 " + c.symbolRatio.toFixed(3) + " → " + c.status + (c.reason ? "「" + c.reason + "」" : "") + " by=" + c.by + " → " + (ok ? "符合设计" : "不符合设计"));
}
say("  结论：" + garbledOk + "/7 符合设计（replacement-40-percent.pdf 只核 pdftotext 读出至少 1 个替换符、60 个字母都在：poppler 会把连续的相同字符合并，按 pdftotext 判不到乱码；网页里 pdf.js 读出多少、怎么判，由 scenarios.js 验）");

results.allOk = encOk && results.small.readable === 61 && results.small.distinct.size === 61 && sameHash && results.broken.garbage.status !== 0 && results.broken.fake.status !== 0 && garbledOk === 7;
say("");
say("总结论：" + (results.allOk ? "数据都符合要求" : "有数据不符合要求，看上面"));
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
fs.writeFileSync(path.join(EVIDENCE_DIR, "data-verification.txt"), lines.join("\n") + "\n", "utf8");
fs.writeFileSync(path.join(EVIDENCE_DIR, "data-verification.json"), JSON.stringify(results, null, 2), "utf8");
process.exitCode = results.allOk ? 0 : 1;
