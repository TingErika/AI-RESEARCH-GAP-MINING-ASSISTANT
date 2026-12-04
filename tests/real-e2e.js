/* v0.4（2026-12-04）：独立 Test 的真实 DeepSeek 小样本驱动；按 maxStep 从第5步进入选题，检查点击结果，逐轮留存证据并计量累计费用和模型请求工作区间。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, launch, PROJECT_DIR, SAMPLE_DIR } from "./drive.js";
import { findSampleFile, readKeyFile, scrub } from "../tools/vendor-check/check.js";
import { inspectDocx } from "./step6-docx-check.js";

const EVIDENCE = path.join(PROJECT_DIR, "tests", "evidence"), BASE_OUT = path.join(EVIDENCE, "real-e2e-v0.2");
const TOTAL_LIMIT = 0.8, SAMPLE_CODES = ["N06", "B3", "W07"], port = 8182;
const priorFiles = [path.join(EVIDENCE, "real-e2e-v0.1", "summary.json")];
if (fs.existsSync(BASE_OUT)) for (const name of fs.readdirSync(BASE_OUT).filter(x => /^run-\d+$/.test(x)).sort()) priorFiles.push(path.join(BASE_OUT, name, "summary.json"));
const priorUsage = priorFiles.filter(file => fs.existsSync(file)).map(file => {
  const data = JSON.parse(fs.readFileSync(file, "utf8")); return { run: data.runId || "real-e2e-v0.1", spentYuan: Number(data.actualUsage?.spentYuan || 0), requests: Number(data.actualUsage?.requests || 0) };
});
const PRIOR_SPENT = priorUsage.reduce((sum, x) => sum + x.spentYuan, 0), LIMIT = Math.max(0, TOTAL_LIMIT - PRIOR_SPENT);
let runNumber = 1, OUT;
do { OUT = path.join(BASE_OUT, `run-${String(runNumber++).padStart(2, "0")}`); } while (fs.existsSync(OUT));
fs.mkdirSync(OUT, { recursive: true });
const RUN_ID = path.basename(OUT);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function requestTiming(requests) {
  const merge = rows => {
    const ranges = rows.map(r => ({ start: Date.parse(r.at), end: Date.parse(r.at) + Number(r.elapsedMs || 0), stage: r.stage })).filter(x => Number.isFinite(x.start) && x.end >= x.start).sort((a, b) => a.start - b.start);
    let activeMs = 0, start = null, end = null;
    for (const x of ranges) {
      if (start === null) { start = x.start; end = x.end; continue; }
      if (x.start <= end) { end = Math.max(end, x.end); continue; }
      activeMs += end - start; start = x.start; end = x.end;
    }
    if (start !== null) activeMs += end - start;
    return { activeMs, requestElapsedSumMs: rows.reduce((sum, x) => sum + Number(x.elapsedMs || 0), 0) };
  };
  const stages = {};
  for (const stage of [...new Set(requests.map(x => x.stage))]) stages[stage] = merge(requests.filter(x => x.stage === stage));
  return { ...merge(requests), stages, note: "按每请求 at 至 at+elapsedMs 的墙钟区间求并集；并行请求不重复计时，不含驱动空闲/600秒等待；elapsedMs 在响应体克隆读取前记录，只作请求到响应区间，不替代产品阶段耗时" };
}
async function rawCdp(port, targetId) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(), target = list.find(x => x.id === targetId);
  if (!target) throw new Error("找不到 CDP 页面");
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map(), listeners = [];
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); } else for (const fn of listeners) fn(m); };
  return { send: (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }), on: fn => listeners.push(fn), close: () => ws.close() };
}

const METER_SOURCE = `(() => {
  const nativeFetch = window.fetch.bind(window);
  const meter = window.__realE2EMeter = { limitYuan: ${LIMIT}, spentRaw: 0, exhausted: false, blockedAttempts: 0, stage: 'connection', requests: [], totalInputTokens: 0, totalOutputTokens: 0 };
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (new URL(url).origin !== 'https://api.deepseek.com') return nativeFetch(input, init);
    if (meter.exhausted) {
      meter.blockedAttempts++;
      const e = new Error('本轮费用已到剩余上限 ${LIMIT.toFixed(8)} 元（累计总上限 ${TOTAL_LIMIT} 元），不再发请求'); e.retryable = false; throw e;
    }
    const body = init.body ? JSON.parse(init.body) : {}, rec = { index: meter.requests.length + 1, stage: meter.stage, at: new Date().toISOString(), model: body.model || '', startedMs: performance.now(), ok: null };
    meter.requests.push(rec);
    try {
      const response = await nativeFetch(input, init);
      rec.status = response.status; rec.elapsedMs = Math.round(performance.now() - rec.startedMs);
      let data = null; try { data = await response.clone().json(); } catch (e) { rec.responseReadError = String(e?.message || e); }
      const usage = data?.usage || null, content = data?.choices?.[0]?.message?.content;
      rec.usage = usage;
      if (typeof content === 'string') rec.contentSummary = { chars: content.length, head: content.slice(0, 300) };
      if (data?.error) rec.responseError = { message: String(data.error.message || data.error).slice(0, 300), code: data.error.code || null };
      rec.ok = response.ok;
      if (usage) {
        const { costOf } = await import('./app/core/pricing.js');
        const { priceTableFor, isPeakTime } = await import('./app/core/vendors.js');
        const prices = priceTableFor('deepseek', rec.model || 'deepseek-flash', { peak: isPeakTime('deepseek') });
        rec.priceLabel = prices?.label || '';
        rec.costYuan = costOf(usage.prompt_tokens, usage.completion_tokens, prices, usage.prompt_cache_hit_tokens) || 0;
        meter.spentRaw += rec.costYuan;
        meter.totalInputTokens += Number(usage.prompt_tokens) || 0; meter.totalOutputTokens += Number(usage.completion_tokens) || 0;
        if (meter.spentRaw >= meter.limitYuan) meter.exhausted = true;
      }
      return response;
    } catch (e) {
      rec.ok = false; rec.elapsedMs = Math.round(performance.now() - rec.startedMs); rec.error = String(e?.message || e).slice(0, 300); throw e;
    }
  };
})();`;

async function main() {
  const key = readKeyFile(path.join(PROJECT_DIR, "密钥.local.json"));
  const safeText = value => scrub(typeof value === "string" ? value : JSON.stringify(value, null, 2), key);
  const writeSafe = (file, value) => { const text = safeText(value); if (key && text.includes(key)) throw new Error("脱敏自检失败"); fs.writeFileSync(file, text, "utf8"); };
  const startedAt = Date.now(), result = { version: "real-e2e-test-v0.4", runId: RUN_ID, startedAt: new Date().toISOString(), implementation: "2413e81a2e434bebb2b64317c19ae38faad2e448", budgetLimitYuan: TOTAL_LIMIT, priorSpentYuan: PRIOR_SPENT, runBudgetLimitYuan: LIMIT, priorUsage, sampleCodes: SAMPLE_CODES, stages: {}, outcome: "not-run" };
  let server = null, browser = null, p = null, cdp = null, downloadEvents = [];
  const logLines = [];
  const log = s => { logLines.push(s); console.log(s); };
  const writeDownloads = [];
  try {
    server = await startServer(port);
    const profileDir = path.join(os.tmpdir(), `fgm-real-e2e-${Date.now()}`);
    browser = await launch({ browser: "chrome", profileDir }); p = await browser.newPage(); p.shotsDir = OUT; cdp = await rawCdp(browser.port, p.targetId);
    await cdp.send("Page.enable"); await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: METER_SOURCE });
    cdp.on(m => { if (m.method.startsWith("Browser.download")) downloadEvents.push(m); });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path.join(OUT, "downloads"), eventsEnabled: true });
    await p.goto(server.url); checkReady: { if (!(await p.waitForReady(20000))) throw new Error("正常模式页面未就绪"); }
    log(`真实 DeepSeek 小样本 ${RUN_ID} 开始：N06、B3、W07；累计硬上限 ${TOTAL_LIMIT} 元，此前 ${PRIOR_SPENT.toFixed(8)} 元，本轮剩余 ${LIMIT.toFixed(8)} 元`);
    await p.type("#keyIn", key); await p.jsClick('[data-act="test"]');
    const connected = await p.waitFor("window.fgm.getState().tested === true", 90000);
    result.stages.connection = { ok: connected, state: await p.eval("window.fgm.getState().testRes") }; log("设置连接：" + (connected ? "成功" : "失败"));
    if (!connected) throw new Error("真实设置连接失败，未继续上传或分析");

    await p.jsClick("#btnNext"); await p.waitFor("window.fgm.getState().step === 2", 10000);
    const sampleFiles = SAMPLE_CODES.map(code => findSampleFile(SAMPLE_DIR, code)); await p.files("#fileIn", sampleFiles);
    const uploaded = await p.waitFor("window.fgm.getState().files.length === 3 && window.fgm.getState().checking === 0", 120000);
    if (!uploaded) throw new Error("三篇 PDF 本机读取未完成");
    result.stages.upload = { files: (await p.state()).files.map(f => ({ name: f.name, pageCount: f.pageCount, status: f.status })) };
    await p.eval("window.__realE2EMeter.stage = 'cards-and-analysis'");
    await p.waitFor("!!document.querySelector('[data-act=\"start\"]') && !document.querySelector('[data-act=\"start\"]').disabled", 10000);
    await p.jsClick('[data-act="start"]');
    const processed = await p.waitFor("['finished','stopped'].includes(window.fgm.getRun().status)", 900000);
    const run = await p.eval("window.fgm.getRun()"), cards = await p.eval("Object.fromEntries(window.fgm.getState().files.map(f=>[f.id,window.fgm.card(f.id)]))");
    result.stages.cards = { waited: processed, run, cards };
    const cardCount = Object.values(cards).filter(Boolean).length;
    const w07id = (await p.state()).files.find(f => f.name.startsWith("W07_"))?.id;
    log("卡片阶段结束：" + run.status + "；出卡 " + cardCount + "/3；W07 " + (w07id && cards[w07id] ? "已出卡" : "未出卡"));
    if (run.status === "stopped") throw new Error("处理自动停止：" + safeText(run.stopReason || "见运行记录"));

    const grouped = await p.waitFor("['done','failed'].includes(window.fgm.getAnalysis().grouping.status)", 300000);
    result.stages.grouping = { waited: grouped, analysis: await p.eval("window.fgm.getAnalysis()") };
    if (!grouped || (await p.eval("window.fgm.getAnalysis().grouping.status")) !== "done") throw new Error("真实归类没有完成，未继续生成");
    if ((await p.state()).step === 3) await p.jsClick("#btnNext");
    else await p.eval("document.querySelector('#stepper [data-n=\"4\"]')?.click()");
    const enteredConfirm = await p.waitFor("window.fgm.getState().step === 4", 10000);
    result.stages.confirmNavigation = { entered: enteredConfirm, state: await p.state() };
    if (!enteredConfirm) throw new Error("测试驱动未能从处理进入步骤4，未点击确认或启动缺口生成");
    const can = await p.eval("window.fgm.getAnalysis().canConfirm");
    if (!can.ok) {
      result.stages.generation = { skipped: true, reason: can.reason }; log("按页面规则不能继续：" + can.reason);
    } else {
      await p.eval("window.__realE2EMeter.stage = 'gap-and-topics'");
      await p.jsClick('[data-act="analysisConfirm"]');
      const generated = await p.waitFor("['done','gap-failed','topic-failed'].includes(window.fgm.getAnalysis().phase)", 600000);
      result.stages.generation = { waited: generated, analysis: await p.eval("window.fgm.getAnalysis()") };
      log("缺口/选题阶段：" + (await p.eval("window.fgm.getAnalysis().phase")) + "；缺口 " + ((await p.eval("window.fgm.getAnalysis().gaps"))?.length || 0) + "；候选 " + ((await p.eval("window.fgm.getAnalysis().topicList"))?.length || 0));
    }

    const afterAnalysis = await p.eval("window.fgm.getAnalysis()");
    if (["gap-failed", "topic-failed"].includes(afterAnalysis.phase)) {
      result.productFailure = { stage: "gap-and-topics", phase: afterAnalysis.phase, fail: afterAnalysis.fail };
      throw new Error("真实缺口/选题失败：" + safeText(afterAnalysis.fail?.message || afterAnalysis.phase));
    }
    if (afterAnalysis.phase === "done" && (afterAnalysis.topicList || []).length) {
      const beforeTopics = await p.state();
      if (beforeTopics.step !== 6) {
        if (beforeTopics.maxStep >= 6) await p.eval("document.querySelector('#stepper [data-n=\"6\"]')?.click()");
        else if (beforeTopics.step === 5) await p.jsClick("#btnNext");
        else throw new Error(`测试驱动无法从步骤 ${beforeTopics.step}/maxStep ${beforeTopics.maxStep} 进入选题`);
      }
      const enteredTopics = await p.waitFor("window.fgm.getState().step === 6", 10000);
      const pickButton = await p.eval("(()=>{const b=document.querySelector('#step6 [data-act=\"pickTopic\"]');return b?{id:b.dataset.id,disabled:b.disabled}:null})()");
      result.stages.topicNavigation = { entered: enteredTopics, before: { step: beforeTopics.step, maxStep: beforeTopics.maxStep }, after: await p.state(), button: pickButton };
      if (!enteredTopics || !pickButton) throw new Error("步骤6没有渲染候选选题按钮，未启动提纲或长时间空等");
      if (pickButton.disabled) throw new Error("真实候选选题按钮在已连接有 Key 时仍禁用，未启动提纲");
      await p.eval("window.__realE2EMeter.stage = 'outline'");
      const picked = await p.jsClick('#step6 [data-act="pickTopic"]');
      const selectionStarted = await p.waitFor("window.fgm.getDraft().topicId !== null && ['outline-running','outline-ready','outline-failed'].includes(window.fgm.getDraft().phase)", 10000);
      result.stages.topicPick = { clicked: picked, selectionStarted, draft: await p.eval("window.fgm.getDraft()") };
      if (!picked || !selectionStarted) throw new Error("点击候选后未进入提纲生成，未做长时间空等");
      const outlined = await p.waitFor("['outline-ready','outline-failed'].includes(window.fgm.getDraft().phase)", 600000);
      result.stages.outline = { waited: outlined, draft: await p.eval("window.fgm.getDraft()") };
      log("提纲阶段：" + (await p.eval("window.fgm.getDraft().phase")));
      const outlineState = await p.eval("window.fgm.getDraft()");
      if (outlineState.phase === "outline-failed") {
        result.productFailure = { stage: "outline", phase: outlineState.phase, fail: outlineState.fail };
        throw new Error("真实提纲失败：" + safeText(outlineState.fail?.message || "见原始状态"));
      }
      if (outlineState.phase === "outline-ready") {
        const writeButton = await p.eval("(()=>{const b=document.querySelector('[data-act=\"draftWrite\"]');return b?{disabled:b.disabled}:null})()");
        result.stages.draftStart = { button: writeButton, state: await p.state() };
        if (!writeButton || writeButton.disabled) throw new Error("提纲完成后写全文按钮不存在或禁用，未启动初稿");
        await p.eval("window.__realE2EMeter.stage = 'draft'");
        const writeClicked = await p.jsClick('[data-act="draftWrite"]');
        const draftStarted = await p.waitFor("['draft-running','done','draft-failed'].includes(window.fgm.getDraft().phase)", 10000);
        result.stages.draftStart.clicked = writeClicked; result.stages.draftStart.started = draftStarted;
        if (!writeClicked || !draftStarted) throw new Error("点击写全文后未进入初稿生成，未做长时间空等");
        const written = await p.waitFor("['done','draft-failed'].includes(window.fgm.getDraft().phase)", 900000);
        result.stages.draft = { waited: written, draft: await p.eval("window.fgm.getDraft()") };
        log("初稿阶段：" + (await p.eval("window.fgm.getDraft().phase")));
        const writtenState = await p.eval("window.fgm.getDraft()");
        if (writtenState.phase === "draft-failed") {
          result.productFailure = { stage: "draft", phase: writtenState.phase, fail: writtenState.fail };
          throw new Error("真实初稿失败：" + safeText(writtenState.fail?.message || "见原始状态"));
        }
        if (written) await p.shot("real-draft.png");
      }
    } else result.stages.draft = { skipped: "当前真实分析没有可写的候选选题，未伪造提纲或初稿" };

    async function download(stem, selector) {
      const before = downloadEvents.length; await p.jsClick(selector);
      await p.waitFor("!window.fgm.getExport().busy", 30000);
      const t0 = Date.now(), found = [], seen = new Set();
      while (Date.now() - t0 < 30000) {
        for (const m of downloadEvents.slice(before)) {
          const d = m.params; if (m.method !== "Browser.downloadProgress" || d.state !== "completed" || !d.filePath || seen.has(d.guid)) continue;
          seen.add(d.guid); if (fs.existsSync(d.filePath) && fs.statSync(d.filePath).size === d.totalBytes) found.push(d);
        }
        if (["docx", "md"].every(ext => found.some(x => x.filePath.endsWith("." + ext)))) break; await sleep(100);
      }
      const record = { stem, files: [] };
      for (const ext of ["docx", "md"]) {
        const event = found.find(x => x.filePath.endsWith("." + ext)); if (!event) continue;
        const bytes = fs.readFileSync(event.filePath);
        if (key && bytes.includes(Buffer.from(key))) { fs.rmSync(event.filePath, { force: true }); throw new Error("真实导出发现 Key，已删除不安全文件"); }
        const saved = path.join(OUT, stem + "." + ext); fs.writeFileSync(saved, bytes);
        const item = { file: path.basename(saved), bytes: bytes.length, utf8: ext === "md" ? Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes) : undefined };
        if (ext === "docx") { const structural = inspectDocx(bytes); item.structure = { entries: structural.entries.length, xmlParts: structural.xmlParts.length, tables: structural.tables.length, textLength: structural.textLength }; }
        record.files.push(item);
      }
      writeDownloads.push(record); return record;
    }
    if (afterAnalysis.gaps !== null && afterAnalysis.phase === "done") {
      await p.eval("document.querySelector('#btnExportTop')?.click()");
      const report = await download("real-report", '[data-act="exportReport"]'); result.stages.reportDownload = report;
      const reportMd = fs.readFileSync(path.join(OUT, "real-report.md"), "utf8"), reportDoc = inspectDocx(fs.readFileSync(path.join(OUT, "real-report.docx")));
      result.stages.reportCheck = { hasRealContent: !reportMd.includes("（模拟"), hasAiNote: reportMd.includes("AI 生成") && reportDoc.text.includes("AI 生成"), hasCitations: /\\\[Q\d+\\\]/.test(reportMd) && /\[Q\d+\]/.test(reportDoc.text) };
      if ((await p.eval("window.fgm.getDraft().phase")) === "done") {
        const only = await download("real-draft", '[data-act="exportDraft"]'); result.stages.draftDownload = only;
        const md = fs.readFileSync(path.join(OUT, "real-draft.md"), "utf8"), doc = inspectDocx(fs.readFileSync(path.join(OUT, "real-draft.docx")));
        result.stages.draftCheck = { onlyDraft: !doc.text.includes("主题概览") && !doc.text.includes("研究缺口清单"), hasAiNote: md.includes("AI 生成草稿，仅供参考，须经作者核实与改写"), hasSchoolNote: doc.text.includes("初稿能否用于提交，以所在学校的规定为准") };
      }
      await p.shot("real-export.png");
    } else result.stages.reportDownload = { skipped: "没有完整分析结果或页面不允许导出，未伪造下载" };
    const draftState = await p.eval("window.fgm.getDraft()");
    result.outcome = result.stages.draft?.draft?.phase === "done" && result.stages.draftDownload?.files?.length === 2 && result.stages.reportDownload?.files?.length === 2 ? "complete" : "partial";
    result.completedStages = Object.keys(result.stages);
    result.actualResults = {
      files: 3, cards: Object.values(result.stages.cards?.cards || {}).filter(Boolean).length,
      gaps: afterAnalysis.gaps?.length || 0, candidates: afterAnalysis.topicList?.length || 0,
      outlineParagraphs: result.stages.outline?.draft?.outline?.sections?.reduce((n, s) => n + s.paragraphs.length, 0) || 0,
      draftSections: draftState.draft?.sections?.length || 0,
      citations: draftState.draft?.sections?.flatMap(s => s.paragraphs).flatMap(x => x.sentences).filter(x => x.citation).length || 0,
      unverified: draftState.draft?.unverifiedCount || 0,
    };
  } catch (e) {
    result.outcome = result.outcome === "not-run" ? "failed" : result.outcome;
    result.error = String(e?.message || e); log("真实流程停止：" + scrub(result.error, key));
    if (p) {
      try { result.failureState = await p.eval("({state:window.fgm.getState(),run:window.fgm.getRun(),analysis:window.fgm.getAnalysis(),draft:window.fgm.getDraft(),export:window.fgm.getExport()})"); } catch {}
      try { await p.shot("real-failure.png"); } catch {}
    }
  } finally {
    try {
      const meter = p ? await p.eval("window.__realE2EMeter") : null;
      if (meter) {
        result.meter = meter;
        const timing = requestTiming(meter.requests), cumulativeSpentYuan = PRIOR_SPENT + meter.spentRaw;
        result.actualUsage = { requests: meter.requests.length, blockedAttempts: meter.blockedAttempts, inputTokens: meter.totalInputTokens, outputTokens: meter.totalOutputTokens, spentYuan: meter.spentRaw, spentRounded: Number(meter.spentRaw.toFixed(6)), limitYuan: LIMIT, exhausted: meter.exhausted, priorSpentYuan: PRIOR_SPENT, cumulativeSpentYuan, cumulativeLimitYuan: TOTAL_LIMIT, modelWorkMs: timing.activeMs, modelWorkSeconds: Number((timing.activeMs / 1000).toFixed(3)), requestElapsedSumMs: timing.requestElapsedSumMs, modelWorkByStage: timing.stages, modelWorkNote: timing.note, note: "按接口实际返回 usage 和请求时单价计算，不等同于厂商次日账单" };
        log(`实际请求 ${meter.requests.length} 次；本轮按用量计费 ${meter.spentRaw.toFixed(8)} 元；累计 ${cumulativeSpentYuan.toFixed(8)} / ${TOTAL_LIMIT} 元；模型请求工作区间 ${(timing.activeMs / 1000).toFixed(3)} 秒`);
      }
    } catch (e) { result.meterError = String(e?.message || e); }
    if (p) {
      try {
        result.cleanup = await p.eval(`(async()=>{
          localStorage.clear();sessionStorage.clear();
          const db=await new Promise((res,rej)=>{const q=indexedDB.open('fgm.v1');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
          const names=[...db.objectStoreNames];const before={};
          for(const n of names){before[n]=await new Promise((res,rej)=>{const q=db.transaction(n,'readonly').objectStore(n).count();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});}
          if(names.length)await new Promise((res,rej)=>{const tx=db.transaction(names,'readwrite');for(const n of names)tx.objectStore(n).clear();tx.oncomplete=()=>res(true);tx.onerror=()=>rej(tx.error)});
          db.close();return {localStorageKeys:localStorage.length,sessionStorageKeys:sessionStorage.length,storesBefore:before,storesCleared:names};
        })()`);
      } catch (e) { result.cleanup = { ok: false, error: String(e?.message || e) }; }
    }
    try { if (p && browser) await browser.closePage(p); } catch {} try { cdp?.close(); } catch {} try { await browser?.close(); } catch {} try { server?.stop(); } catch {}
    result.finishedAt = new Date().toISOString(); result.elapsedMs = Date.now() - startedAt;
    result.downloads = writeDownloads;
    writeSafe(path.join(OUT, "summary.json"), result);
    writeSafe(path.join(OUT, "run.log"), logLines.join("\n") + "\n");
    const unsafe = [];
    const walk = dir => { for (const name of fs.readdirSync(dir)) { const file = path.join(dir, name), st = fs.statSync(file); if (st.isDirectory()) walk(file); else if (key && fs.readFileSync(file).includes(Buffer.from(key))) unsafe.push(file); } };
    walk(OUT); if (unsafe.length) { for (const file of unsafe) fs.rmSync(file, { force: true }); throw new Error("证据安全扫描发现 Key，已删除相关文件"); }
  }
  console.log("真实流程结论：" + result.outcome + "；结果数见 summary.json；总用时 " + Math.round(result.elapsedMs / 1000) + " 秒");
  if (result.outcome !== "complete" || result.actualUsage?.cumulativeSpentYuan >= TOTAL_LIMIT || !result.cleanup || result.cleanup.localStorageKeys !== 0) process.exitCode = 1;
}

main().catch(e => { console.error("真实验证驱动失败：" + String(e?.message || e).replace(/sk-[A-Za-z0-9_-]+/g, "***")); process.exitCode = 1; });
