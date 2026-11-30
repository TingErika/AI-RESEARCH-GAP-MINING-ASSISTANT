/* 测试角色（Test）：58 篇样本的独立参照——用 pdftotext（poppler）逐篇抽文字、数页数，再按自己写的 P5 规则（p5.js）判一次。
   01 的 9.1 当初也是用 pdftotext 查的；网页里用的是 pdf.js。两边数出来的页数、判出来的状态都记下来，给 AC02 对照。
   用法：node 06-MVP/tests/poppler-ref.js   结果写到 tests/evidence/step1/AC02-poppler-reference.{json,txt} */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PDFTOTEXT, EVIDENCE_DIR, SAMPLE_DIR } from "./drive.js";
import { classifyDoc } from "./p5.js";

const files = fs.readdirSync(SAMPLE_DIR).filter(f => /\.pdf$/i.test(f)).sort();
const out = [];
const t0 = Date.now();
for (const name of files) {
  const file = path.join(SAMPLE_DIR, name);
  const r = spawnSync(PDFTOTEXT, ["-enc", "UTF-8", file, "-"], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  const text = r.stdout || "";
  const pages = text.split("\f");
  if (pages.length && pages[pages.length - 1].trim() === "") pages.pop();
  const c = classifyDoc(pages);
  out.push({
    name, size: fs.statSync(file).size, pageCount: pages.length, status: c.status, reason: c.reason, ocrPages: c.ocrPages,
    nNoText: c.nNoText, nFew: c.nFew, nGarbled: c.nGarbled, total: c.total,
    pdftotextStatus: r.status, stderr: (r.stderr || "").trim().slice(0, 120),
  });
  const note = c.reason ? "（" + c.reason + "）" : (c.ocrPages.length ? "（有 " + c.ocrPages.length + " 页需识别：" + c.ocrPages.join(",") + "）" : "");
  console.log(name.slice(0, 4) + "  " + String(pages.length).padStart(4) + " 页  " + c.status + note + "  非空白 " + c.total.nonWS + "，可读 " + c.total.readable + "，坏字符 " + c.total.bad);
}
const readable = out.filter(x => x.status === "能读出文字"), ocr = out.filter(x => x.status === "需识别");
const scan8 = out.filter(x => /^(N17|N19|N2[0-5])_/.test(x.name));
const summary = {
  files: out.length, readable: readable.length, needOcr: ocr.length, needOcrNames: ocr.map(x => x.name.slice(0, 3)),
  totalPages: out.reduce((s, x) => s + x.pageCount, 0), scan8Pages: scan8.reduce((s, x) => s + x.pageCount, 0),
  longest: [...out].sort((a, b) => b.pageCount - a.pageCount).slice(0, 3).map(x => x.name.slice(0, 3) + "=" + x.pageCount),
  seconds: ((Date.now() - t0) / 1000).toFixed(1), pdftotext: PDFTOTEXT,
};
console.log("\n汇总：" + JSON.stringify(summary));
const n01 = out.find(x => x.name.startsWith("N01_"));
console.log("N01 按 P5（分母取非空白字符）：" + JSON.stringify({ pageCount: n01.pageCount, status: n01.status, reason: n01.reason, nGarbled: n01.nGarbled, total: n01.total, badRatioNonWS: (n01.total.bad / n01.total.nonWS).toFixed(4) }));
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
fs.writeFileSync(path.join(EVIDENCE_DIR, "AC02-poppler-reference.json"), JSON.stringify({ summary, files: out, n01PerPage: n01.per ? undefined : undefined }, null, 1), "utf8");
const txt = ["pdftotext：" + PDFTOTEXT, "汇总：" + JSON.stringify(summary), ""].concat(out.map(x => x.name.slice(0, 4) + "\t" + x.pageCount + " 页\t" + x.status + (x.reason ? "（" + x.reason + "）" : "") + (x.ocrPages.length ? " 需识别页：" + x.ocrPages.join(",") : "") + "\t非空白 " + x.total.nonWS + " 可读 " + x.total.readable + " 坏 " + x.total.bad + " 汉字 " + x.total.cjk + " 标点 " + x.total.punct));
fs.writeFileSync(path.join(EVIDENCE_DIR, "AC02-poppler-reference.txt"), txt.join("\n") + "\n", "utf8");
