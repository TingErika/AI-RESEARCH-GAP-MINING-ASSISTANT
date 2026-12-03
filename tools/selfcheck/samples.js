/* 拿 58 篇样本在 Node 里跑一遍 pdf-text.js，统计读取状态。v0.2（2026-12-04）：页数采用当前 pdf.js 实测口径 1947。
   样本只读，不复制、不改动。结果写到 tools/selfcheck/out/samples.json，并在屏幕上打一张表。
   用法：node tools/selfcheck/samples.js
   当前口径：49 篇能读出文字、9 篇需识别（N01「读出来的文字是乱码」，N17、N19 至 N25「每一页都是图片」），pdf.js 页数合计 1947。
   和预期不一样的地方如实记，不迁就预期。 */

import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractPdfText, classifyDocument, READ_STATUS } from "../../web/app/core/pdf-text.js";
import { sha256Hex } from "../../web/app/core/fingerprint.js";
import { formatSize, formatDuration } from "../../web/app/core/util.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_DIR = path.resolve(HERE, "..", "..", "..", "AI就业文献PDF");
const OUT_DIR = path.resolve(HERE, "out");
const OUT_FILE = path.join(OUT_DIR, "samples.json");

const EXPECTED_OCR = {
  N01: "读出来的文字是乱码",
  N17: "每一页都是图片", N19: "每一页都是图片", N20: "每一页都是图片", N21: "每一页都是图片", N22: "每一页都是图片",
  N23: "每一页都是图片", N24: "每一页都是图片", N25: "每一页都是图片",
};
const EXPECTED_PAGES = 1947;

const codeOf = name => (name.match(/^([A-Z]+\d+)/) || [])[1] || name;
const pad = (s, n) => { s = String(s); return s.length >= n ? s : s + " ".repeat(n - s.length); };

/* 抽某一篇的时候，把 pdf.js 打到控制台的警告和错误记下来 */
async function withConsoleCaptured(fn) {
  const methods = ["log", "warn", "error"];
  const orig = Object.fromEntries(methods.map(m => [m, console[m]]));
  const lines = [];
  for (const m of methods) console[m] = (...args) => { lines.push(m + ": " + args.map(String).join(" ")); };
  try { return { value: await fn(), lines }; }
  finally { for (const m of methods) console[m] = orig[m]; }
}

async function main() {
  const names = (await readdir(SAMPLE_DIR)).filter(f => /\.pdf$/i.test(f)).sort();
  const started = performance.now();
  const rows = [];
  for (const name of names) {
    const file = path.join(SAMPLE_DIR, name);
    const bytes = new Uint8Array(await readFile(file));
    const sha256 = await sha256Hex(bytes);
    const t0 = performance.now();
    const { value: r, lines } = await withConsoleCaptured(() => extractPdfText(bytes));
    const ms = Math.round(performance.now() - t0);
    const row = { code: codeOf(name), name, size: bytes.length, sha256, ms, consoleLines: lines.length, consoleFirst: lines[0] || "" };
    if (!r.ok) {
      Object.assign(row, { ok: false, kind: r.kind, error: r.error, pageCount: 0, status: r.kind === "password" ? READ_STATUS.LOCKED : READ_STATUS.BROKEN, reason: null });
    } else {
      const c = classifyDocument(r.pages);
      const sum = k => c.pages.reduce((s, p) => s + p[k], 0);
      let han = 0;
      for (const p of r.pages) for (const ch of p.text || "") if (/\p{Script=Han}/u.test(ch)) han++;
      const nonws = sum("readable") + sum("bad") + sum("other");
      Object.assign(row, {
        ok: true, kind: null, error: null, pageCount: r.pageCount, status: c.status, reason: c.reason,
        ocrPageCount: c.ocrPageCount, ocrPages: c.ocrPages.slice(0, 20),
        chars: r.pages.reduce((s, p) => s + (p.text || "").length, 0),
        readable: sum("readable"), bad: sum("bad"), repl: sum("repl"), pua: sum("pua"), ctrl: sum("ctrl"), other: sum("other"),
        han,
        badRatio: nonws ? +(sum("bad") / nonws).toFixed(4) : null,
        ctrlRatio: nonws ? +(sum("ctrl") / nonws).toFixed(4) : null,
        otherRatio: nonws ? +(sum("other") / nonws).toFixed(4) : null,
        pageErrors: r.pageErrors.length, pageErrorSamples: r.pageErrors.slice(0, 3),
        pageKinds: c.pages.map(p => p.kind),
      });
    }
    const exp = EXPECTED_OCR[row.code];
    row.expected = exp ? { status: READ_STATUS.NEED_OCR, reason: exp } : { status: READ_STATUS.TEXT, reason: null };
    row.match = row.status === row.expected.status && (row.reason || null) === row.expected.reason;
    rows.push(row);
    process.stdout.write(pad(row.code, 5) + pad(row.status, 6) + (row.reason ? pad(row.reason, 10) : pad("", 10)) + String(row.pageCount).padStart(4) + " 页  " + String(ms).padStart(6) + " ms  " + (row.match ? "" : "  <-- 和预期不一样") + "\n");
  }
  const totalMs = Math.round(performance.now() - started);
  await mkdir(OUT_DIR, { recursive: true });

  const byStatus = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const textRows = rows.filter(r => r.status === READ_STATUS.TEXT);
  const ocrRows = rows.filter(r => r.status === READ_STATUS.NEED_OCR);
  const partial = textRows.filter(r => r.ocrPageCount > 0);
  const mismatch = rows.filter(r => !r.match);
  const totalPages = rows.reduce((s, r) => s + r.pageCount, 0);
  const summary = {
    ranAt: new Date().toISOString(),
    node: process.version,
    pdfjs: "6.5.438",
    sampleDir: SAMPLE_DIR,
    files: rows.length,
    byStatus,
    totalMs,
    totalPages,
    expectedPages: EXPECTED_PAGES,
    pagesMatch: totalPages === EXPECTED_PAGES,
    textCount: textRows.length,
    ocrCount: ocrRows.length,
    ocrByReason: ocrRows.reduce((m, r) => ((m[r.reason] = (m[r.reason] || 0) + 1), m), {}),
    ocrPagesTotal: ocrRows.reduce((s, r) => s + r.pageCount, 0),
    partialCount: partial.length,
    partialPagesTotal: partial.reduce((s, r) => s + r.ocrPageCount, 0),
    mismatches: mismatch.map(r => ({ code: r.code, actual: { status: r.status, reason: r.reason }, expected: r.expected, readable: r.readable, han: r.han, ctrl: r.ctrl, repl: r.repl, pua: r.pua, other: r.other, badRatio: r.badRatio, ctrlRatio: r.ctrlRatio, otherRatio: r.otherRatio })),
    withConsoleOutput: rows.filter(r => r.consoleLines > 0).map(r => ({ code: r.code, lines: r.consoleLines, first: r.consoleFirst.slice(0, 160) })),
    withPageErrors: rows.filter(r => r.pageErrors > 0).map(r => ({ code: r.code, pageErrors: r.pageErrors, samples: r.pageErrorSamples })),
    failedToOpen: rows.filter(r => !r.ok).map(r => ({ code: r.code, kind: r.kind, error: r.error })),
    slowest: [...rows].sort((a, b) => b.ms - a.ms).slice(0, 5).map(r => ({ code: r.code, ms: r.ms, pages: r.pageCount, size: r.size })),
  };
  await writeFile(OUT_FILE, JSON.stringify({ summary, rows }, null, 2), "utf8");

  console.log("\n==== 汇总 ====");
  console.log("文件数：" + rows.length + "；页数合计：" + totalPages + "（预期 " + EXPECTED_PAGES + (summary.pagesMatch ? "，一致" : "，不一致") + "）");
  console.log("读取状态：" + JSON.stringify(byStatus, null, 0) + "；需识别的原因：" + JSON.stringify(summary.ocrByReason));
  console.log("需识别的篇目：" + ocrRows.map(r => r.code).join("、") + "（共 " + ocrRows.length + " 篇，" + summary.ocrPagesTotal + " 页）");
  console.log("只有一部分页要识别的篇目：" + (partial.length ? partial.map(r => r.code + "（" + r.ocrPageCount + " 页：" + r.ocrPages.slice(0, 8).join(",") + (r.ocrPageCount > 8 ? "…" : "") + "）").join("、") : "无"));
  console.log("总用时：" + formatDuration(totalMs / 1000) + "（" + totalMs + " ms）");
  console.log("打不开的：" + (summary.failedToOpen.length ? JSON.stringify(summary.failedToOpen) : "无"));
  console.log("读页时报错的：" + (summary.withPageErrors.length ? JSON.stringify(summary.withPageErrors) : "无"));
  console.log("有控制台输出的：" + (summary.withConsoleOutput.length ? summary.withConsoleOutput.map(x => x.code + "(" + x.lines + ")").join(" ") : "无"));
  console.log("最慢的几篇：" + summary.slowest.map(r => r.code + " " + r.ms + " ms " + r.pages + " 页 " + formatSize(r.size)).join("；"));
  console.log("和预期不一样的：" + (mismatch.length ? "" : "无"));
  for (const m of summary.mismatches) {
    console.log("  " + m.code + "：实际「" + m.actual.status + (m.actual.reason ? "：" + m.actual.reason : "") + "」，预期「" + m.expected.status + (m.expected.reason ? "：" + m.expected.reason : "") + "」；" +
      "汉字 " + m.han + "，可读 " + m.readable + "，坏字符 " + (m.repl + m.pua + m.ctrl) + "（替换符 " + m.repl + "、私有区 " + m.pua + "、控制符 " + m.ctrl + "，占非空白 " + (m.badRatio * 100).toFixed(1) + "%），标点符号 " + m.other + "（占 " + (m.otherRatio * 100).toFixed(1) + "%）");
  }
  console.log("明细写到：" + OUT_FILE);
}

main().catch(e => { console.error("跑样本时出错：", e); process.exit(1); });
