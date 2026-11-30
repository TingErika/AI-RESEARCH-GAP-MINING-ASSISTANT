/* 浏览器自测的入口：自己启动本地服务器和无头 Chrome，跑场景，收尾，写报告。
   用法：node tools/selfcheck/browser/run.js
   截图在 tools/selfcheck/out/shots/，报告在 tools/selfcheck/out/browser-report.json */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, launch, TOOLS_DIR } from "./drive.js";
import { run } from "./scenario.js";
import { makeFixtures } from "../../fixtures/make-fixtures.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "..", "out");
const SHOTS = path.join(OUT, "shots");
/* 浏览器配置每次用一个新的临时目录（在系统临时目录里，不放进项目），不复用上一次的 localStorage 和 IndexedDB */
const PROFILE = path.join(os.tmpdir(), "fgm-chrome-profile-" + Date.now());
const SAMPLE_DIR = path.resolve(TOOLS_DIR, "..", "..", "AI就业文献PDF");
const PORT = 8137;

const checks = [];
function check(name, ok, info) {
  checks.push({ name, ok: !!ok, info: info == null ? "" : String(info) });
  console.log((ok ? "PASS " : "FAIL ") + name + (info ? "  [" + String(info).slice(0, 200) + "]" : ""));
}

async function prepare() {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const f of fs.readdirSync(SHOTS)) fs.unlinkSync(path.join(SHOTS, f));
  const fx = await makeFixtures(path.join(OUT, "fixtures"));
  const notPdf = path.join(OUT, "fixtures", "not-a-pdf.txt");
  fs.writeFileSync(notPdf, "这不是 PDF，只是改了名字的文本。");
  const tooBig = path.join(OUT, "fixtures", "too-big.pdf");
  if (!fs.existsSync(tooBig) || fs.statSync(tooBig).size !== 51 * 1048576) {
    const fd = fs.openSync(tooBig, "w");
    fs.ftruncateSync(fd, 51 * 1048576);
    fs.closeSync(fd);
  }
  const samples = fs.readdirSync(SAMPLE_DIR).filter(f => /\.pdf$/i.test(f)).sort().map(f => path.join(SAMPLE_DIR, f));
  const f = name => path.join(OUT, "fixtures", name);
  return { samples, fixtures: { textEn: f("text-en.pdf"), textEnCopy: f("text-en-copy.pdf"), textZh: f("text-zh.pdf"), encrypted: f("encrypted.pdf"), garbage: f("garbage.pdf"), truncated: f("truncated.pdf"), notPdf, tooBig } };
}

async function main() {
  const { samples, fixtures } = await prepare();
  const server = await startServer(PORT);
  const browser = await launch({ port: 9500 + Math.floor(Math.random() * 400), profileDir: PROFILE, shotsDir: SHOTS });
  const t0 = Date.now();
  let result = { errors: [], sweep: { dead: [] } };
  try {
    const page = await browser.page();
    result = await run(page, { url: server.url, samples, fixtures, check, browser });
  } catch (e) {
    check("场景跑完没有中途出错", false, e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e));
  } finally {
    await browser.close();
    server.stop();
  }
  const pass = checks.filter(c => c.ok).length, fail = checks.length - pass;
  const report = { ranAt: new Date().toISOString(), seconds: ((Date.now() - t0) / 1000).toFixed(1), pass, fail, checks, errors: result.errors, sweep: result.sweep, shots: fs.readdirSync(SHOTS) };
  fs.writeFileSync(path.join(OUT, "browser-report.json"), JSON.stringify(report, null, 2), "utf8");
  console.log("\n==== 浏览器自测汇总 ====");
  console.log("共 " + checks.length + " 项，通过 " + pass + "，失败 " + fail + "；用时 " + report.seconds + " 秒；截图 " + report.shots.length + " 张（" + SHOTS + "）");
  for (const c of checks.filter(c => !c.ok)) console.log("  FAIL " + c.name + (c.info ? "  [" + c.info.slice(0, 160) + "]" : ""));
  process.exitCode = fail ? 1 : 0;
}

main().catch(e => { console.error("浏览器自测出错：", e); process.exit(1); });
