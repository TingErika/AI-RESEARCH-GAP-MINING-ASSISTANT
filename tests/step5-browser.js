/* v0.1（2026-12-04）：独立 Test 的第 5 步 Chrome/Edge 浏览器用例。
   真实渲染本仓库样本 PDF；模型/识别响应全部为模拟，普通模式的 DeepSeek 测试连接也用假 fetch。
   不证明真实 OCR 错字率、真实费用或 30/60 分钟时限。服务器与浏览器自动关闭。 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, launch, PROJECT_DIR, SAMPLE_DIR } from "./drive.js";

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"]; }));
const browsers = (args.browser || "both") === "both" ? ["chrome", "edge"] : String(args.browser).split(",");
const port = Number(args.port) || 8152;
const OUT = path.join(PROJECT_DIR, "tests", "evidence", "step5-v0.1");
fs.mkdirSync(OUT, { recursive: true });
const FAKE_KEY = "sk-TEST-STEP5-NOT-REAL";
const QUERY = "?mock=1&mockRetryDelay=0.002&mockTimeout=0.5&mockConcurrency=2";
const sample = prefix => {
  const f = fs.readdirSync(SAMPLE_DIR).find(n => n.startsWith(prefix + "_"));
  if (!f) throw new Error("找不到样本 " + prefix);
  return path.join(SAMPLE_DIR, f);
};
const SAMPLES = { N17: sample("N17"), N06: sample("N06"), A9: sample("A9"), W08: sample("W08") };
const ALL58 = fs.readdirSync(SAMPLE_DIR).filter(x => /\.pdf$/i.test(x)).sort().map(x => path.join(SAMPLE_DIR, x));

async function runBrowser(name) {
  const server = await startServer(port);
  const browser = await launch({ browser: name, profileDir: path.join(os.tmpdir(), `fgm-step5-${name}-${Date.now()}`) });
  const pages = [], results = [], logLines = [];
  const log = s => { logLines.push(s); console.log(`[${name}] ${s}`); };
  let current = null;
  const check = (ok, label, info = "") => {
    const row = { ok: !!ok, label, info: typeof info === "string" ? info : JSON.stringify(info) };
    current.checks.push(row); log(`${row.ok ? "PASS" : "FAIL"} ${current.id} ${label}${row.info ? ` [${row.info.slice(0, 260)}]` : ""}`);
  };
  const scenario = async (id, ac, title, fn) => {
    current = { id, ac, title, checks: [], started: Date.now() };
    log(`CASE ${id} ${title}`);
    try { await fn(); } catch (e) { check(false, "用例执行没有异常中断", e?.stack?.split("\n").slice(0, 3).join(" | ") || String(e)); }
    current.ok = current.checks.every(x => x.ok); current.seconds = Number(((Date.now() - current.started) / 1000).toFixed(1));
    results.push(current); log(`END ${id} ${current.ok ? "PASS" : "FAIL"} (${current.checks.length} 检查)`);
  };
  const newPage = async url => { const p = await browser.newPage(url); p.shotsDir = OUT; pages.push(p); return p; };
  const closePage = async p => { if (p) await browser.closePage(p); };
  const state = p => p.state();
  const run = p => p.eval("window.fgm.getRun()");
  const analysis = p => p.eval("window.fgm.getAnalysis()");
  const nav = async (p, n) => {
    for (let i = 0; i < 8; i++) {
      const s = await state(p); if (s.step === n) return true;
      if (n <= s.maxStep) await p.eval(`document.querySelector('#stepper [data-n="${n}"]')?.click()`);
      else if (n === s.step + 1) await p.jsClick("#btnNext");
      else return false;
      await p.wait(150);
    }
    return (await state(p)).step === n;
  };
  const wait = (p, expr, ms = 30000) => p.waitFor(expr, ms, 100);
  const mockTest = async p => {
    await p.setSelect('[data-bind="vendor"]', "mock"); await p.type("#keyIn", FAKE_KEY);
    await p.setSelect("#mockTest", ""); await p.jsClick('[data-act="test"]');
    check(await wait(p, "window.fgm.getState().tested === true", 10000), "模拟文字/看图连接成功");
  };
  const upload = async (p, files) => {
    check(await nav(p, 2), "进入上传屏");
    await p.files("#fileIn", files);
    check(await wait(p, `window.fgm.getState().files.length === ${files.length} && window.fgm.getState().checking === 0`, 90000), `本机读取 ${files.length} 篇完成`);
  };
  const start = async p => {
    check(await wait(p, "!!document.querySelector('[data-act=\\\"start\\\"]') && !document.querySelector('[data-act=\\\"start\\\"]').disabled", 10000), "开始分析可用");
    await p.jsClick('[data-act="start"]');
    check(await wait(p, "window.fgm.getState().step === 3", 10000), "进入处理屏");
  };
  const finish = async p => check(await wait(p, "window.fgm.getRun().status === 'finished'", 90000), "处理到达结束状态");
  const reset = async p => {
    await p.jsClick("#mockReset"); await p.wait(80); await p.clickText("#modalBox button", "清空");
    await wait(p, "window.fgm.getState().files.length === 0 && window.fgm.getState().step === 1", 15000);
    await p.setSelect('[data-bind="vendor"]', "mock"); await p.setSelect("#mockScenario", "");
    await p.setSelect("#mockPhaseKind", "gap"); await p.setSelect("#mockPhase", "");
    await p.type("#mockFile", ""); await p.type("#mockDelay", "0");
    await p.check("#mockStorage", false);
  };
  const installFakeFetch = async p => {
    await p.eval(`(() => {
      window.__step5FakeCalls = 0;
      window.fetch = async (url, init) => {
        window.__step5FakeCalls++;
        const body = init && init.body ? JSON.parse(init.body) : {};
        return new Response(JSON.stringify({ choices: [{message:{content:'收到'}}], usage:{prompt_tokens:1,completion_tokens:1}, model:body.model || 'deepseek-flash' }), {status:200,headers:{'Content-Type':'application/json'}});
      };
    })()`);
  };
  const normalTested = async p => {
    await installFakeFetch(p); await p.type("#keyIn", FAKE_KEY); await p.jsClick('[data-act="test"]');
    check(await wait(p, "window.fgm.getState().tested === true", 10000), "DeepSeek 设置连接由假 fetch 完成");
  };

  try {
    let p = await newPage(server.url); await p.waitForReady();
    await scenario("S05-B01", "AC23/AC31/AC52", "58 篇估算、不可估、取消识别件、仅三篇、超 20 建议与高峰提示", async () => {
      await normalTested(p); await nav(p, 2);
      await p.files("#fileIn", ALL58);
      const unknown = await wait(p, "window.fgm.getState().files.length === 58 && window.fgm.getState().checking > 0", 10000);
      check(unknown && /暂时估不出来/.test(await p.text("#estimateBox")), "文件检查中缺实际页数时明确不可估");
      check(await wait(p, "window.fgm.getState().checking === 0", 90000), "58 篇本机读取完成（未开始模型分析）");
      let est = await p.eval("window.fgm.getEstimate()");
      check(est.ok && est.counts.docs === 58 && est.counts.pages === 1947 && est.counts.ocrPages === 169, "按实际勾选页数：58 篇、1947 页、169 识别页（含 W08 一页）", est.counts);
      check(est.cost.low < est.cost.high && est.minutes.low < est.minutes.high, "费用和时间都显示低至高范围", { cost: est.cost, minutes: est.minutes });
      check(est.parts.some(x => /归类、合并、找缺口、出选题/.test(x.name)) && est.parts.some(x => /图片识别后的文字输出/.test(x.name)), "估算包含识别后文字和后续分析，不含初稿");
      await p.jsClick("#estimateBox details summary");
      const estimateText = await p.text("#estimateBox");
      check(["识别与文字处理并行", "较大值", "归类、缺口和选题", "速度尚未实测"].every(x => estimateText.includes(x)), "页面展示并行取较大值、后续步骤和未实测假定");
      const full = { cost: est.cost, minutes: est.minutes };
      const scans = (await state(p)).files.filter(f => f.status === "需识别");
      for (const f of scans) { await p.check(`[data-bind="chk"][data-id="${f.id}"]`, false); await p.wait(80); }
      est = await p.eval("window.fgm.getEstimate()");
      check(est.counts.ocrDocs === 0 && est.counts.ocrPages === 1 && est.counts.docs === 49, "取消全部 9 篇整篇识别文献", est.counts);
      check(est.cost.low < full.cost.low && est.cost.high < full.cost.high && est.minutes.low < full.minutes.low && est.minutes.high < full.minutes.high, "取消 9 篇后费用和时间的上下限都变小", { before: full, after: { cost: est.cost, minutes: est.minutes } });
      await p.shot(`${name}-B01-without-scans.png`);
      for (const f of scans) { await p.check(`[data-bind="chk"][data-id="${f.id}"]`, true); await p.wait(80); }
      await p.eval(`(() => {
        window.__realDateForStep5 = Date;
        const fixed = window.__realDateForStep5.UTC(2026, 0, 7, 2, 0, 0);
        window.Date = class extends window.__realDateForStep5 {
          constructor(...args) { super(...(args.length ? args : [fixed])); }
          static now() { return fixed; }
        };
      })()`);
      await nav(p, 1);
      await p.setSelect('[data-bind="model"]', "deepseek-v4-pro"); await p.wait(200);
      await p.jsClick('[data-act="test"]');
      check(await wait(p, "window.fgm.getState().tested === true", 10000), "换高价文字模型后再次用假 fetch 完成连接");
      await nav(p, 2);
      est = await p.eval("window.fgm.getEstimate()");
      check(est.peak === true && await p.visible("#peakNote"), "高价时段在上传预计区提示且不拦截");
      check(est.cost.high > 20 && await p.visible("#costAdvice"), "高价 + 高价文字模型使上限超过 20 元并显示建议", est.cost);
      check(/取消勾选这 9 篇需识别文献后，预计约/.test(await p.text("#costAdvice")) && /价格较低.*低价时段.*不会拦着/.test(await p.text("#costAdvice")), "建议含取消 9 篇后的实际估算和低价选择");
      check(await p.eval("!document.querySelector('[data-act=\\\"start\\\"]').disabled"), "超 20 提醒不阻止开始");
      await p.shot(`${name}-B01-peak-over20.png`);
      await closePage(p); p = null;
      p = await newPage(server.url); await p.waitForReady(); await normalTested(p); await upload(p, [SAMPLES.N17, SAMPLES.N06, SAMPLES.A9]);
      const three = await p.eval("window.fgm.getEstimate()");
      check(three.counts.docs === 3 && three.cost.low < full.cost.low && three.cost.high < full.cost.high && three.minutes.low < full.minutes.low && three.minutes.high < full.minutes.high, "仅三篇时费用与时间范围均小于 58 篇", { full, three: { cost: three.cost, minutes: three.minutes } });
      check(p.requests.every(r => r.url.startsWith("data:") || new URL(r.url).origin === new URL(server.url).origin), "普通模式没有真实外部网络请求");
    });

    await closePage(p); p = null;
    p = await newPage(server.url + QUERY); await p.waitForReady();
    await scenario("S05-B02", "AC09/AC40/AC54/AC56/AC60/AC69/AC74", "整篇/部分页 OCR、并行、停续刷新、证据原图、主题筛选和对比表", async () => {
      await mockTest(p); await upload(p, [SAMPLES.N17, SAMPLES.N06, SAMPLES.A9, SAMPLES.W08]);
      check((await state(p)).files.find(f => f.name.startsWith("N17_")).status === "需识别", "N17 整篇 24 页需识别");
      check((await state(p)).files.find(f => f.name.startsWith("W08_")).ocrPageCount === 1, "W08 只有第 52 页需识别");
      await p.type("#mockDelay", "80"); await start(p);
      check(await wait(p, "window.fgm.getRun().ocr.active.includes(window.fgm.getState().files.find(f => f.name.startsWith('N17_')).id)", 20000), "N17 进入识别中并显示页级进度");
      const parallel = await wait(p, "!!window.fgm.card(window.fgm.getState().files.find(f => f.name.startsWith('N06_')).id) && window.fgm.getRun().items.find(x => x.name.startsWith('N17_')).ocrProgress.remaining > 0", 30000);
      check(parallel, "N06 文字卡在 N17 整篇识别尚未完成时已出现，证明并行");
      await p.jsClick('[data-act="stop"]');
      check(await wait(p, "window.fgm.getRun().status === 'stopped' && window.fgm.getRun().inflight === 0", 15000), "OCR 过程中停止且在途返回");
      await p.wait(200);
      const stoppedRequests = (await run(p)).requests;
      await p.wait(350);
      check((await run(p)).requests === stoppedRequests, "停止后没有新模型请求");
      await p.jsClick('[data-act="resume"]');
      check(await wait(p, "window.fgm.getRun().status === 'running'", 10000), "继续处理恢复");
      check(await wait(p, "window.fgm.getRun().ocr.settled > 0 && window.fgm.getRun().ocr.remaining !== 0", 10000), "刷新前已有成功识别页");
      const beforeReload = await run(p);
      const beforeRenderStats = await p.eval("window.fgm.ocrStats()");
      await p.reload(1000); await p.waitForReady();
      check((await state(p)).step === 3 && /页面被重新加载过/.test((await p.toasts()).map(x => x.text).join("\n")), "识别中刷新保留结果并提示恢复");
      await finish(p);
      let r = await run(p);
      check(r.done === 4 && r.ocr.recognized === 25 && r.ocr.failed === 0, "N17 24 页加 W08 1 页全部识别，四篇都出卡", r.ocr);
      const beforePages = Object.fromEntries(beforeReload.items.flatMap(x => Object.values(x.ocr?.pages || {}).filter(q => q.status === "done").map(q => [`${x.id}:${q.page}`, q.attempts])));
      const afterPages = Object.fromEntries(r.items.flatMap(x => Object.values(x.ocr?.pages || {}).filter(q => q.status === "done").map(q => [`${x.id}:${q.page}`, q.attempts])));
      check(Object.entries(beforePages).every(([k, n]) => afterPages[k] === n), "刷新前已成功页没有增加请求次数");
      const n17 = r.items.find(x => x.name.startsWith("N17_")), w08 = r.items.find(x => x.name.startsWith("W08_"));
      check(Object.keys(n17.ocr.pages).length === 24 && Object.values(n17.ocr.pages).every(x => x.status === "done" && x.text.includes("模拟 OCR") && x.simulated), "N17 每页保存页码、明确模拟文字和成功状态");
      check(w08.ocr.pages[52]?.status === "done" && Object.keys(w08.ocr.pages).length === 1, "W08 只保存/请求第 52 页");
      const renderStats = [...beforeRenderStats, ...await p.eval("window.fgm.ocrStats()")];
      check(new Set(renderStats.map(x => `${x.docId}:${x.page}`)).size === 25 && renderStats.every(x => x.width > 0 && x.height > 0 && x.bytes > 100), "真实 pdf.js 渲染 25 个页面且图片非空");
      check((await p.eval(`window.fgm.card(${JSON.stringify(n17.id)})`)).items.every(x => x.notFound || x.verifyBy === "ocr"), "N17 卡片识别摘录标已核实（识别文字）");
      await wait(p, `(document.querySelector('#card-${n17.id}')?.textContent || '').includes('已核实（识别文字）') && !!document.querySelector('[data-act=\\\"seeQuote\\\"][data-id=\\\"${n17.id}\\\"]')`, 10000);
      const n17text = await p.text(`#card-${n17.id}`);
      check(/已核实（识别文字）/.test(n17text), "卡片实际显示识别文字核实状态");
      const first = await p.eval(`window.fgm.card(${JSON.stringify(n17.id)}).items.find(x => !x.notFound)`);
      await p.jsClick(`[data-act="seeQuote"][data-id="${n17.id}"][data-i="0"]`);
      check(await wait(p, `window.fgm.getState().reader.fileId === ${JSON.stringify(n17.id)} && window.fgm.getState().reader.page === ${first.page} && window.fgm.getState().reader.highlights === 0`, 15000), "识别证据只跳到所标页，不标亮");
      await wait(p, "/对照原图/.test(document.querySelector('#readerNote')?.textContent || '')", 15000);
      check(/识别可能有错，请对照原图/.test(await p.text("#readerNote")), "原文栏提示对照原图");
      await p.shot(`${name}-B02-ocr-reader.png`);
      await nav(p, 4); await wait(p, "window.fgm.getAnalysis().grouping.status === 'done'", 30000);
      await p.jsClick('[data-act="analysisConfirm"]'); await wait(p, "window.fgm.getAnalysis().phase === 'done'", 30000);
      await nav(p, 5);
      let a = await analysis(p);
      check(a.topics.length >= 2 && a.topics.every((t, i, all) => !i || all[i - 1].count >= t.count), "主题按篇数从多到少排列", a.topics.map(t => [t.name, t.count]));
      check(a.topics.every(t => t.reps.length <= 3 && t.conclusions <= 3), "代表文献和主要结论均不超过 3");
      const text5 = await p.text("#step5");
      check(/已核实（识别文字）/.test(text5) && /第 \d+ 页/.test(text5), "主题/结论保留识别来源、文献编号和页码");
      const fileRows = (await state(p)).files;
      for (const [index, t] of a.topics.slice(0, 2).entries()) {
        await p.setSelect("#themeFilter", t.id); await p.wait(150);
        const actualIds = await p.eval("[...document.querySelectorAll('#drawerBody tbody tr')].map(x => x.dataset.file)");
        const expectedIds = fileRows.filter(f => t.docs.includes(f.name)).map(f => f.id);
        check(actualIds.length === expectedIds.length && actualIds.every(id => expectedIds.includes(id)), `第 ${index + 1} 个主题筛选后只列自己的文献`);
        await p.jsClick("#drawerClose");
      }
      const cmp = await p.eval("[...document.querySelectorAll('#step5 .theme')].map(t => ({ rows: t.querySelectorAll('tbody tr').length, headers: [...t.querySelectorAll('thead th')].map(x => x.textContent), open: t.querySelector('details.tb').open }))");
      check(cmp.every(t => t.rows === 2 && JSON.stringify(t.headers) === JSON.stringify(["文献","研究问题","数据或材料","方法","主要结论"]) && t.open), "每主题对比表每篇一行、四个内容列、10 篇以内展开", cmp);
      const cellButtons = await p.eval("[...document.querySelectorAll('#step5 .theme td:nth-child(n+2)')].map(td => ({ text: td.textContent, hasPage: /第 \\d+ 页/.test(td.textContent), hasButton: !!td.querySelector('[data-act=\\\"seeAnalysis\\\"]') }))");
      check(cellButtons.every(x => /文中未找到/.test(x.text) || (x.hasPage && x.hasButton)), "对比表有内容的格子都带页码和查看原文");
      await p.shot(`${name}-B02-overview.png`);
    });

    await scenario("S05-B03", "AC69/ER15/ER44", "空白页与单页失败保留其它页，只重试失败页", async () => {
      await reset(p); await mockTest(p); await p.setSelect("#mockScenario", "ocr-mixed"); await upload(p, [SAMPLES.N17, SAMPLES.N06]); await start(p); await finish(p);
      let r = await run(p), it = r.items.find(x => x.name.startsWith("N17_"));
      check(it.proc === "done" && it.ocrProgress.recognized === 22 && it.ocrProgress.blank === 1 && it.ocrProgress.failed === 1, "N17 22 页成功、1 页空白、1 页失败，整篇仍出卡", it.ocrProgress);
      check(it.ocr.pages[2].status === "blank" && it.ocr.pages[3].status === "failed", "第 2 页空白、第 3 页失败，状态不混淆");
      const cardText = await p.text(`#card-${it.id}`);
      check(/本页无文字/.test(cardText) && /识别失败/.test(cardText) && /重试这一页/.test(cardText), "清单分别显示空白、失败和单页重试");
      await p.shot(`${name}-B03-blank-one-failed.png`);
      const before = Object.fromEntries(Object.values(it.ocr.pages).map(x => [x.page, x.attempts]));
      await p.setSelect("#mockScenario", "");
      await p.jsClick(`[data-act="retryOcrPage"][data-id="${it.id}"][data-page="3"]`);
      await finish(p); r = await run(p); it = r.items.find(x => x.name.startsWith("N17_"));
      check(it.ocr.pages[3].status === "done" && it.ocr.pages[3].attempts === before[3] + 1, "失败页只增加一次请求并恢复");
      check(Object.entries(before).every(([page, n]) => Number(page) === 3 || it.ocr.pages[page].attempts === n), "其它成功页和空白页均未重发");
    });

    await scenario("S05-B04", "AC69/ER15", "超过 20% 整篇失败，重试不重复成功页", async () => {
      await reset(p); await mockTest(p); await p.setSelect("#mockScenario", "ocr-whole-fail"); await upload(p, [SAMPLES.N17, SAMPLES.N06]); await start(p); await finish(p);
      let r = await run(p), it = r.items.find(x => x.name.startsWith("N17_"));
      check(it.proc === "fail" && it.ocrProgress.failed === 5 && it.ocrProgress.recognized === 19, "24 页失败 5 页，超过 20%，整篇失败", it.ocrProgress);
      check(/超过 20%/.test(it.fail?.message || "") && /重试/.test(await p.text(`#card-${it.id}`)), "失败原因和处理办法可见");
      await p.shot(`${name}-B04-whole-failed.png`);
      const before = Object.fromEntries(Object.values(it.ocr.pages).filter(x => x.status === "done").map(x => [x.page, x.attempts]));
      await p.setSelect("#mockScenario", ""); await p.jsClick(`[data-act="retry"][data-id="${it.id}"]`); await finish(p);
      r = await run(p); it = r.items.find(x => x.name.startsWith("N17_"));
      check(it.proc === "done" && it.ocrProgress.recognized === 24, "整篇恢复成功");
      check(Object.entries(before).every(([page, n]) => it.ocr.pages[page].attempts === n), "19 个已成功页都没有重复识别");
    });

    await scenario("S05-B05", "AC57/AC69", "OCR 单页超时四次与限流自动恢复", async () => {
      await reset(p); await mockTest(p); await p.setSelect("#mockScenario", "ocr-timeout"); await upload(p, [SAMPLES.N17, SAMPLES.N06]); await start(p); await finish(p);
      let r = await run(p), it = r.items.find(x => x.name.startsWith("N17_"));
      check(it.ocr.pages[2].status === "failed" && it.ocr.pages[2].attempts === 4, "第 2 页超时按 4 次尝试记失败，其它页保留");
      check(/超时|180 秒/.test(it.ocr.pages[2].fail?.message || ""), "单页超时有中文原因");
      await p.shot(`${name}-B05-page-timeout.png`);
      await reset(p); await mockTest(p); await p.setSelect("#mockScenario", "rate_limit"); await upload(p, [SAMPLES.N17, SAMPLES.N06]); await start(p); await finish(p);
      r = await run(p);
      check(r.done === 2 && r.events["runner:rate-limit"] >= 1 && r.concurrency === 1, "OCR 遇限流自动降并发并重试，最终两篇完成", { events: r.events, concurrency: r.concurrency });
    });

    await scenario("S05-B06", "AC76/ER26", "识别中存储不足：停止后续派发、保留已识别页并显示提示", async () => {
      await reset(p); await mockTest(p); await upload(p, [SAMPLES.N17, SAMPLES.N06]); await p.type("#mockDelay", "80"); await start(p);
      check(await wait(p, "window.fgm.getRun().ocr.recognized > 0", 15000), "存储故障前已有成功识别页");
      await p.check("#mockStorage", true);
      check(await wait(p, "window.fgm.getState().storageFull === true", 15000), "识别中触发存储不足");
      check(/浏览器存储空间不够，已停止保存新的结果/.test(await p.text("#topMsg")), "顶部显示 PRD 存储不足原句");
      await p.wait(400);
      const r = await run(p), calls = r.requests;
      await p.wait(400);
      check((await run(p)).requests === calls && r.ocr.recognized > 0, "已保存识别结果保留，后续请求不继续增加", r.ocr);
      await p.shot(`${name}-B06-storage-full.png`);
    });

    await scenario("S05-B07", "AC40/P24", "对比表 10 篇展开、11 篇收起及题录排除（真实界面渲染）", async () => {
      const result = await p.eval(`(async () => {
        const { createGapsScreen } = await import('./app/ui/gaps-screen.js');
        const makeDocs = (start, count) => Array.from({length:count},(_,i)=>({ id:'x'+(start+i), name:'X'+(start+i)+'_测试_2024.pdf', card:{items:Array.from({length:5},(_,k)=>({item:'项'+k,text:'有效概括',quote:'原文'+k,page:k+1,verified:true}))} }));
        const all = [...makeDocs(0,10), ...makeDocs(10,11)];
        all.push({id:'title',name:'只有题录.pdf',titleOnly:true,card:null});
        const topics = [
          {id:'ten',name:'十篇主题',docs:all.slice(0,10).map(x=>x.id),count:10,reps:[],conclusions:[]},
          {id:'eleven',name:'十一篇主题',docs:[...all.slice(10,21).map(x=>x.id),'title'],count:12,reps:[],conclusions:[]}
        ];
        const byId = Object.fromEntries(all.map(x=>[x.id,x]));
        const a = {
          state: () => ({confirmed:true,phase:'done',gaps:[],topics:[],N:21,fail:null}),
          effectiveTopics: () => topics, isIncluded: () => true, doc: id => byId[id], docName: id => byId[id]?.name || '',
          usageReport: () => ({inputTokens:0,outputTokens:0,requests:0,retries:0,costYuan:null}), on() {},
        };
        const frame = {act(){},bind(){},renderStep(){},renderFoot(){},renderTop(){},toast(){}};
        const html = createGapsScreen({S:{started:true,step:5},frame},{a}).render();
        const host = document.createElement('div'); host.id='step5-isolated'; host.innerHTML=html; document.body.appendChild(host);
        const themes = [...host.querySelectorAll('.theme')];
        return themes.map(t => ({open:t.querySelector('details.tb').open,rows:t.querySelectorAll('tbody tr').length,headers:[...t.querySelectorAll('thead th')].map(x=>x.textContent),hasTitle:t.textContent.includes('只有题录.pdf')}));
      })()`);
      check(result.length === 2 && result[0].open === true && result[0].rows === 10, "10 篇主题默认展开", result[0]);
      check(result[1].open === false && result[1].rows === 11 && !result[1].hasTitle, "11 篇默认收起，题录不进表", result[1]);
      check(result.every(t => JSON.stringify(t.headers) === JSON.stringify(["文献","研究问题","数据或材料","方法","主要结论"])), "两个边界的四个内容列保持正确");
    });
  } catch (e) {
    log("RUNNER-ERROR " + (e?.stack || e));
  } finally {
    const consoleErrors = pages.flatMap(p => p.errors());
    const summary = { browser: name, product: browser.product, ranAt: new Date().toISOString(), pass: results.filter(x => x.ok).length, fail: results.filter(x => !x.ok).length,
      checksPass: results.flatMap(x => x.checks).filter(x => x.ok).length, checksFail: results.flatMap(x => x.checks).filter(x => !x.ok).length,
      consoleErrors: consoleErrors.length, cases: results };
    fs.writeFileSync(path.join(OUT, `${name}-browser-results.json`), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n", "utf8");
    fs.writeFileSync(path.join(OUT, `${name}-console.txt`), consoleErrors.join("\n") + (consoleErrors.length ? "\n" : "（没有控制台错误和警告）\n"), "utf8");
    fs.writeFileSync(path.join(OUT, `${name}-network.txt`), [...new Set(pages.flatMap(p => p.requests.map(r => r.url)))].join("\n") + "\n", "utf8");
    for (const p of pages) { try { await browser.closePage(p); } catch {} }
    await browser.close(); server.stop();
    log(`SUMMARY cases PASS=${summary.pass} FAIL=${summary.fail}; checks PASS=${summary.checksPass} FAIL=${summary.checksFail}; console=${summary.consoleErrors}`);
    fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n", "utf8");
  }
  return JSON.parse(fs.readFileSync(path.join(OUT, `${name}-browser-results.json`), "utf8"));
}

const all = [];
for (const name of browsers) all.push(await runBrowser(name));
fs.writeFileSync(path.join(OUT, "browser-summary.json"), JSON.stringify({ ranAt: new Date().toISOString(), browsers: all.map(x => ({ browser: x.browser, product: x.product, pass: x.pass, fail: x.fail, checksPass: x.checksPass, checksFail: x.checksFail, consoleErrors: x.consoleErrors })) }, null, 2));
process.exitCode = all.some(x => x.fail || x.consoleErrors) ? 1 : 0;
