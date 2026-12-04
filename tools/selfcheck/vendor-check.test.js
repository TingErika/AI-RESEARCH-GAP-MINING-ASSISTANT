/* 自测：验证脚本 tools/vendor-check（第 2 步）——花钱上限、「还没有放 Key」就退出、Key 不出现在输出里、dry-run 把流程走一遍。v0.2：固定明确北京时间，分别核对非高峰 0.11 与高峰 0.22。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readKeyText, readKeyFile, isPlaceholderKey, createBudget, createFakeFetch, scrub, NoKeyError, runCheck, summaryText, findSampleFile } from "../vendor-check/check.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const SAMPLES = path.join(ROOT, "AI就业文献PDF");
const KEY = "sk-real-key-abcdef123456";

test("读 Key：写法对的读出来；空的、占位文字、没有 deepseek 这一节、不是 JSON 都报「还没有放 Key」", () => {
  assert.equal(readKeyText('{"deepseek": {"apiKey": "' + KEY + '"}}'), KEY);
  assert.equal(readKeyText('{"deepseek": {"apiKey": "  ' + KEY + '  "}}'), KEY, "两头的空格去掉");
  for (const bad of ['{"deepseek": {"apiKey": ""}}', '{"deepseek": {"apiKey": "   "}}', '{"deepseek": {"apiKey": "你的Key"}}', '{"deepseek": {"apiKey": "sk-xxxx"}}', '{"deepseek": {"apiKey": "<在这里填>"}}', '{"deepseek": {"apiKey": "..."}}', '{"deepseek": {}}', '{"other": {"apiKey": "x"}}', '{}', '不是 JSON', '']) {
    assert.throws(() => readKeyText(bad), e => e instanceof NoKeyError && /还没有放 Key/.test(e.message), bad);
  }
  assert.equal(isPlaceholderKey("sk-xxxxxxxx"), true);
  assert.equal(isPlaceholderKey("sk-1234567890abcdef"), false);
  assert.throws(() => readKeyFile(path.join(os.tmpdir(), "没有这个文件-" + Date.now() + ".json")), e => e instanceof NoKeyError);
});

test("花钱上限：累计一到上限就停下，后面的请求不再发（抛不可重试的错）；记录停下的时间", () => {
  const b = createBudget(1);
  assert.equal(b.exhausted, false);
  b.check();
  b.charge(0.4); b.charge(0.3); b.charge(0.3);
  assert.equal(b.spent, 1);
  assert.equal(b.exhausted, true);
  assert.ok(b.stoppedAt);
  assert.throws(() => b.check(), e => e.name === "ModelError" && e.retryable === false && /上限/.test(e.message));
  assert.equal(b.requests, 3);
  const c = createBudget(10);
  c.charge(9.99);
  assert.equal(c.exhausted, false);
  c.charge(0.02);
  assert.equal(c.exhausted, true);
  const d = createBudget(10);
  d.charge(0.001234);
  assert.equal(d.spent, 0, "显示用的数四舍五入到分");
  assert.equal(d.requests, 1);
  const t = createBudget(0.001);
  t.charge(0.001234);
  assert.equal(t.exhausted, true, "判断到没到上限用没四舍五入的累计数");
});

test("scrub：输出文字里要是有 Key 就换成 ***", () => {
  assert.equal(scrub("a " + KEY + " b", KEY), "a *** b");
  assert.equal(scrub("没有 Key", KEY), "没有 Key");
  assert.equal(scrub("x" + KEY, ""), "x" + KEY, "没有 Key 时不处理");
});

test("假的接口：Authorization 对了才给返回；模型列表、看图、测试连接、要 JSON 的请求各给相应的返回", async () => {
  const f = createFakeFetch({ sleepMs: 1 });
  let r = await f("https://api.deepseek.com/models", { headers: { Authorization: "Bearer dry-run-fake-key" } });
  assert.deepEqual((JSON.parse(await r.text())).data.map(m => m.id), ["deepseek-flash", "deepseek-v4-pro"]);
  r = await f("https://api.deepseek.com/models", { headers: { Authorization: "Bearer wrong" } });
  assert.equal(r.status, 401);
  const post = body => f("https://api.deepseek.com/chat/completions", { headers: { Authorization: "Bearer dry-run-fake-key" }, body: JSON.stringify(body) });
  r = await post({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] });
  assert.equal(JSON.parse(await r.text()).choices[0].message.content, "收到");
  r = await post({ model: "deepseek-flash", messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }] });
  const v = JSON.parse(await r.text());
  assert.match(v.choices[0].message.content, /红色/);
  assert.equal(v.usage.prompt_tokens, 1100);
});

test("dry-run：固定周五 12:00 非高峰，不发真实请求把 ①②③④ 走一遍，结果里有每一步、每篇的用量和卡片全文，折算到 58 篇的结论，没有 Key", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T12:00:00+08:00").getTime() });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-test-"));
  const lines = [];
  const r = await runCheck({ dryRun: true, samplesDir: SAMPLES, outDir, render: false, log: s => lines.push(s) });
  assert.equal(r.dryRun, true);
  assert.equal(r.steps.models.ok, true);
  assert.equal(r.steps.connection.ok, true);
  assert.match(r.steps.connection.msg, /^连接成功：文字模型、看图模型都能连接。（文字模型 deepseek-flash，看图模型 deepseek-flash）$/);
  assert.equal(r.steps.cards.status, "finished");
  const text = r.samples.filter(s => s.kind !== "扫描件");
  assert.deepEqual(text.map(s => s.code), ["A1", "N12", "N06", "W07"]);
  for (const s of text) {
    assert.equal(s.done, true, s.code);
    assert.ok(s.pageCount > 0 && s.usage.requests > 0 && s.costYuan > 0);
    assert.equal(s.verified + s.unverified + s.notFound, 5);
    assert.ok(r.cards[s.code].items.length === 5);
  }
  assert.ok(text.some(s => s.pageCount >= 40) && text.some(s => s.pageCount <= 5), "页数有大有小");
  const scan = r.samples.find(s => s.kind === "扫描件");
  assert.equal(scan.code, "N17");
  assert.equal(scan.vision.ok, true);
  assert.equal(scan.vision.usage.inputTokens, 1100);
  assert.match(r.projection.total58.text, /^折算到 58 篇大约 [\d.]+ 至 [\d.]+ 元，不超过 20 元$/);
  assert.equal(r.projection.total58.withinCap, true);
  assert.equal(r.projection.ocr.isEstimate, true);
  assert.equal(r.budget.exhausted, false);
  assert.equal(r.periodAtStart, "空闲时段");
  assert.equal(r.projection.period, "空闲时段");
  assert.equal(r.budget.spent, 0.11);
  const s = JSON.stringify(r) + summaryText(r) + lines.join("\n");
  assert.equal(s.includes("dry-run-fake-key"), false);
  assert.equal(s.includes(KEY), false);
  assert.match(summaryText(r), /dry-run/);
  assert.equal(fs.existsSync(path.join(outDir, "N17-page1.png")), false, "没有画图就不存图");
});

test("dry-run：固定周五 11:10 高峰，同一完整模拟流程精确计费 0.22 元", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T11:10:00+08:00").getTime() });
  const r = await runCheck({ dryRun: true, samplesDir: SAMPLES, outDir: fs.mkdtempSync(path.join(os.tmpdir(), "vc-test-peak-")), render: false, log: () => {} });
  assert.equal(r.periodAtStart, "高峰时段");
  assert.equal(r.projection.period, "高峰时段");
  assert.equal(r.steps.cards.status, "finished");
  assert.equal(r.budget.exhausted, false);
  assert.equal(r.budget.spent, 0.22);
  assert.ok(r.requests.length > 0 && r.requests.every(x => x.ok));
});

test("花钱上限在流程里管用：上限设得很小，到了就不再发请求，结果里写明原因", async () => {
  const r = await runCheck({ dryRun: true, samplesDir: SAMPLES, budgetYuan: 0.0005, render: false, log: () => {} });
  assert.equal(r.budget.exhausted, true);
  assert.match(r.budget.stopReason, /累计费用已到上限 0.0005 元/);
  /* 到了上限以后（stoppedAt 以后）不再有发出去的请求：每个请求记的是开始时间 */
  const startedAfter = r.requests.filter(x => x.at >= r.budget.stoppedAt);
  assert.equal(startedAfter.length, 0);
  assert.ok(r.requests.length <= 3, "测试连接的两次加最多一次在途的请求就到了上限：" + r.requests.length);
  assert.equal(r.steps.cards.skipped !== undefined, true, "要点卡片那一步跳过并写明原因");
  assert.match(r.steps.cards.skipped, /上限/);
  assert.ok(r.samples.filter(s => s.kind !== "扫描件").every(s => !s.done), "没有哪一篇文字文献出了卡片");
  assert.match(r.projection.total58.text, /折算不出来|大约/);
  const scan = r.samples.find(s => s.kind === "扫描件");
  assert.equal(scan.vision.ok, false);
  assert.match(scan.vision.skipped, /上限/);
});

test("命令行：密钥文件里没有 Key（占位文字）时退出码 2、提示「还没有放 Key」，不写结果文件；真 Key 不会出现在屏幕输出里", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-cli-"));
  const keys = path.join(dir, "密钥.local.json");
  fs.writeFileSync(keys, JSON.stringify({ deepseek: { apiKey: "你的Key" } }), "utf8");
  const out = path.join(dir, "out");
  const run = spawnSync(process.execPath, [path.join(HERE, "..", "vendor-check", "run.js"), "--keys", keys, "--out", out], { encoding: "utf8" });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /还没有放 Key/);
  assert.equal(fs.existsSync(out), false);
  /* 占位文字本身不能被当成 Key 用：这里写一个像 Key 的占位，确认脚本没有拿它去发请求（没有网络也能退出码 2） */
  fs.writeFileSync(keys, JSON.stringify({ deepseek: { apiKey: "sk-xxxx" } }), "utf8");
  const run2 = spawnSync(process.execPath, [path.join(HERE, "..", "vendor-check", "run.js"), "--keys", keys, "--out", out], { encoding: "utf8" });
  assert.equal(run2.status, 2);
  assert.equal((run2.stdout + run2.stderr).includes("sk-xxxx"), false, "占位文字也不打印");
});

test("命令行：--dry-run 不读密钥文件，退出码 0，结果和总结写到 --out 目录，文件里没有 Key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-cli2-"));
  const out = path.join(dir, "out");
  const run = spawnSync(process.execPath, [path.join(HERE, "..", "vendor-check", "run.js"), "--dry-run", "--out", out, "--no-render", "--keys", path.join(dir, "没有这个文件.json")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const files = fs.readdirSync(out).filter(f => /^dry-run-/.test(f));
  assert.equal(files.length, 2);
  assert.ok(files.some(f => f.endsWith(".json")) && files.some(f => f.endsWith(".txt")));
  for (const f of files) assert.equal(fs.readFileSync(path.join(out, f), "utf8").includes("dry-run-fake-key"), false, f);
});

test("样本：5 篇的编号在样本目录里都找得到，页数各不相同", () => {
  for (const code of ["A1", "N12", "N06", "W07", "N17"]) assert.ok(fs.existsSync(findSampleFile(SAMPLES, code)), code);
  assert.match(path.basename(findSampleFile(SAMPLES, "N06")), /^N06_/);
  assert.throws(() => findSampleFile(SAMPLES, "ZZ99"), /找不到 ZZ99/);
});
