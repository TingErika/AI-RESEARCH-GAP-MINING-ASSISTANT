/* DeepSeek 官方接口验证脚本的入口（v0.1，第 2 步「接真厂商」）。核心逻辑和说明在 check.js。

   用法（路径里有中文要加引号；在任意目录都能运行）：
     node "D:/cc workspace/人工智能赋能论文写作/06-MVP/tools/vendor-check/run.js"
       用项目根的 密钥.local.json 里的 Key 发真实请求（花 Key 的钱，上限 10 元）。
     node "D:/cc workspace/人工智能赋能论文写作/06-MVP/tools/vendor-check/run.js" --dry-run
       不发真实请求，用假接口把整个流程走一遍（自测用）。
   可选参数：
     --keys <文件>      密钥文件的位置（默认 项目根/密钥.local.json，写法 {"deepseek": {"apiKey": "..."}}）
     --out <目录>       结果写到哪里（默认 tools/vendor-check/out/）
     --samples <目录>   样本目录（默认 项目根/AI就业文献PDF/）
     --text A1,N12,...  文字文献的编号（默认 A1,N12,N06,W07：3 篇中文、1 篇英文）
     --scanned N17      扫描件的编号（默认 N17）
     --model <模型>     文字模型（默认 deepseek-flash；另一个是 deepseek-v4-pro）
     --budget <元>      花钱上限（默认 10）
     --timeout <秒>     单次请求超时（默认 180）
     --count-pages      现数 58 篇里文字文献的页数（约 1 分钟，不花钱）；默认按 01 的 9.1 的 1792 页
     --no-render        扫描件那一页不画图（真实模式下这一步会跳过）
   结果：out/ 下一份 JSON（每一步的结果、每次请求的用量、卡片的全文）和一份文字总结（.txt）。两份里都没有 Key。
   退出码：0 全部做完；2 还没有放 Key；1 中途出错。 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCheck, readKeyFile, summaryText, scrub, NoKeyError } from "./check.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");

function parseArgs(argv) {
  const a = { keys: path.join(ROOT, "密钥.local.json"), out: path.join(HERE, "out"), samples: path.join(ROOT, "AI就业文献PDF"), dryRun: false, countPages: false, render: true };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === "--dry-run") a.dryRun = true;
    else if (k === "--count-pages") a.countPages = true;
    else if (k === "--no-render") a.render = false;
    else if (k === "--keys") a.keys = path.resolve(v());
    else if (k === "--out") a.out = path.resolve(v());
    else if (k === "--samples") a.samples = path.resolve(v());
    else if (k === "--text") a.text = String(v()).split(",").map(s => s.trim()).filter(Boolean);
    else if (k === "--scanned") a.scanned = String(v()).trim();
    else if (k === "--model") a.model = String(v()).trim();
    else if (k === "--budget") a.budget = Number(v());
    else if (k === "--timeout") a.timeout = Number(v()) * 1000;
    else if (k === "-h" || k === "--help") { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]); process.exit(0); }
    else { console.log("不认识的参数：" + k + "（--help 看用法）"); process.exit(1); }
  }
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  let key = null;
  if (!a.dryRun) {
    try { key = readKeyFile(a.keys); }
    catch (e) {
      if (e instanceof NoKeyError) { console.log("还没有放 Key：" + e.message + "。把 Key 写进 " + a.keys + "，写法 {\"deepseek\": {\"apiKey\": \"...\"}}"); process.exit(2); }
      throw e;
    }
  }
  console.log(a.dryRun ? "dry-run：不发真实请求，用假接口走一遍流程。" : "用 " + a.keys + " 里的 Key 发真实请求（上限 " + (a.budget || 10) + " 元）。");
  const t0 = Date.now();
  const log = s => console.log(s);
  let result;
  try {
    result = await runCheck({ key, dryRun: a.dryRun, samplesDir: a.samples, outDir: a.out, text: a.text, scanned: a.scanned, textModel: a.model, budgetYuan: a.budget, timeoutMs: a.timeout, countPages: a.countPages, render: a.render, log });
  } catch (e) {
    if (e instanceof NoKeyError) { console.log("还没有放 Key：" + e.message); process.exit(2); }
    throw e;
  }
  fs.mkdirSync(a.out, { recursive: true });
  /* 写盘以前再查一遍：输出里不能有 Key */
  const json = scrub(JSON.stringify(result, null, 2), key || "");
  const text = scrub(summaryText(result), key || "");
  const base = path.join(a.out, (a.dryRun ? "dry-run-" : "result-") + stamp);
  fs.writeFileSync(base + ".json", json, "utf8");
  fs.writeFileSync(base + ".txt", text, "utf8");
  console.log("");
  console.log(text.split("\n").slice(0, 6).join("\n"));
  console.log("…（完整总结见下面的文件）");
  console.log("结果：" + base + ".json");
  console.log("总结：" + base + ".txt");
  console.log("用时 " + Math.round((Date.now() - t0) / 1000) + " 秒；实际花费 " + result.budget.spent + " 元（上限 " + result.budget.limitYuan + " 元）" + (result.budget.exhausted ? "；" + result.budget.stopReason : ""));
  process.exit(0);
}

main().catch(e => { console.error("验证脚本出错：", e && e.message ? e.message : e); process.exit(1); });
