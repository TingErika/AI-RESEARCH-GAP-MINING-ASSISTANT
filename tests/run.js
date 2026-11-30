/* 测试角色（Test）的入口：自己起本地服务器和无头浏览器，跑 tests/scenarios.js 里的用例，收尾，写结果。
   用法（路径里有中文要加引号）：
     node "D:/cc workspace/人工智能赋能论文写作/06-MVP/tests/run.js"                 两个浏览器都跑（Chrome、Edge）
     node "D:/cc workspace/人工智能赋能论文写作/06-MVP/tests/run.js" --browser=edge   只跑一个
     可选：--port=8137（默认 8137）、--data=<测试数据目录>（默认系统临时目录里的 fgm-step1-test）
   前置：先跑一次 tests/poppler-ref.js（58 篇样本的 pdftotext 参照，写在 tests/evidence/step1/）。
   结果：tests/evidence/step1/results-<浏览器>.json、run-<浏览器>.log、console-<浏览器>.txt、截图。
   跑完自己关掉服务器和浏览器。 */

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { startServer, launch, EVIDENCE_DIR } from "./drive.js";
import { makeData } from "./make-data.js";
import { runAll } from "./scenarios.js";

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v === undefined ? "1" : v]; }));
const which = args.browser || "both";
const browsers = which === "both" ? ["chrome", "edge"] : which.split(",");
const port = Number(args.port) || 8137;
const dataDir = args.data || path.join(os.tmpdir(), "fgm-step1-test");

fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
const refPath = path.join(EVIDENCE_DIR, "AC02-poppler-reference.json");
if (!fs.existsSync(refPath)) { console.error("先跑 tests/poppler-ref.js 生成 58 篇样本的参照：" + refPath); process.exit(2); }
const poppler = JSON.parse(fs.readFileSync(refPath, "utf8"));
const data = await makeData(dataDir);
const summary = { ranAt: new Date().toISOString(), dataDir: data.dir, browsers: {} };

for (const name of browsers) {
  const logLines = [];
  const log = s => { logLines.push(s); console.log(s); };
  const checks = [];
  const t0 = Date.now();
  log("==== " + name + "  " + new Date().toISOString() + "  ====");
  const server = await startServer(port);
  const profileDir = path.join(os.tmpdir(), "fgm-step1-profile-" + name + "-" + Date.now());
  const browser = await launch({ browser: name, profileDir });
  log("浏览器：" + browser.product + "  UA：" + browser.userAgent + "  配置目录：" + profileDir);
  const ctx = {
    name, url: server.url, data, samples: data.samples, poppler, profileDir, browser, page: null, allPages: [], checks, log,
    check(ac, title, ok, info) { checks.push({ ac, title, ok: !!ok, info: info == null ? "" : String(info) }); log((ok ? "PASS " : "FAIL ") + ac + " " + title + (info ? "  [" + String(info).slice(0, 400) + "]" : "")); },
    info(ac, title, text) { checks.push({ ac, title, ok: null, info: String(text == null ? "" : text) }); log("INFO " + ac + " " + title + (text ? "  [" + String(text).slice(0, 400) + "]" : "")); },
    pending(ac, title, text) { checks.push({ ac, title, ok: "pending", info: String(text) }); log("待裁定 " + ac + " " + title + "  [" + String(text).slice(0, 400) + "]"); },
  };
  ctx.page = await browser.page();
  ctx.allPages.push(ctx.page);
  let errs = [];
  try { await runAll(ctx); }
  catch (e) { ctx.check("RUN", "场景跑完没有中途出错", false, e && e.stack ? e.stack.split("\n").slice(0, 5).join(" | ") : String(e)); }
  finally {
    errs = ctx.allPages.flatMap(pg => pg.errors());
    fs.writeFileSync(path.join(EVIDENCE_DIR, "console-" + name + ".txt"), errs.join("\n") + "\n" + (errs.length ? "" : "（没有控制台错误和警告）\n"), "utf8");
    await ctx.browser.close();
    server.stop();
  }
  const pass = checks.filter(c => c.ok === true).length, fail = checks.filter(c => c.ok === false).length, pend = checks.filter(c => c.ok === "pending").length;
  const perAc = {};
  for (const c of checks) { const a = perAc[c.ac] ||= { pass: 0, fail: 0, pending: 0, info: 0 }; if (c.ok === true) a.pass++; else if (c.ok === false) a.fail++; else if (c.ok === "pending") a.pending++; else a.info++; }
  const result = { browser: name, product: browser.product, userAgent: browser.userAgent, ranAt: new Date().toISOString(), seconds: Number(((Date.now() - t0) / 1000).toFixed(1)), pass, fail, pending: pend, perAc, consoleErrors: errs.length, checks };
  fs.writeFileSync(path.join(EVIDENCE_DIR, "results-" + name + ".json"), JSON.stringify(result, null, 1), "utf8");
  fs.writeFileSync(path.join(EVIDENCE_DIR, "run-" + name + ".log"), logLines.join("\n") + "\n", "utf8");
  summary.browsers[name] = { product: browser.product, pass, fail, pending: pend, perAc, seconds: result.seconds, consoleErrors: errs.length };
  log("==== " + name + " 汇总：PASS " + pass + "，FAIL " + fail + "，待裁定 " + pend + "，控制台错误和警告 " + errs.length + " 条，用时 " + result.seconds + " 秒 ====");
  for (const c of checks.filter(c => c.ok === false)) log("  FAIL " + c.ac + " " + c.title + "  [" + c.info.slice(0, 200) + "]");
}
fs.writeFileSync(path.join(EVIDENCE_DIR, "results-summary.json"), JSON.stringify(summary, null, 1), "utf8");
console.log("\n==== 两个浏览器汇总 ====");
console.log(JSON.stringify(summary.browsers, null, 1));
process.exitCode = Object.values(summary.browsers).some(s => s.fail > 0) ? 1 : 0;
