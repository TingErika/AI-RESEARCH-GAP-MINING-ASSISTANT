/* v0.3（2026-12-04）：独立 Test 第 6 步 Chrome/Edge；AC64 双编号，并兼容第四组已启用的提纲/初稿。真实 PDF、下载与原生 CDP；模型全部模拟。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { startServer, launch, PROJECT_DIR, SAMPLE_DIR } from "./drive.js";
import { inspectDocx } from "./step6-docx-check.js";

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"]; }));
const browsers = (args.browser || "both") === "both" ? ["chrome", "edge"] : String(args.browser).split(",");
const port = Number(args.port) || 8162;
const ROOT_OUT = path.join(PROJECT_DIR, "tests", "evidence", "step6-v0.3");
const OUT = path.join(ROOT_OUT, args.label || "");
fs.mkdirSync(OUT, { recursive: true });
const FAKE_KEY = "sk-TESTSTEP6BROWSER-NOT-REAL";
const QUERY = "?mock=1&mockRetryDelay=0.002&mockTimeout=0.5&mockConcurrency=2";
const sample = prefix => {
  const f = fs.readdirSync(SAMPLE_DIR).find(n => n.startsWith(prefix + "_"));
  if (!f) throw new Error("找不到样本 " + prefix);
  return path.join(SAMPLE_DIR, f);
};
const SAMPLES = [sample("N17"), sample("N06"), sample("W07")];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function rawPageCdp(port, targetId) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = list.find(x => x.id === targetId && x.type === "page");
  if (!target) throw new Error("CDP 找不到页面目标");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP WebSocket 连接失败")); });
  let seq = 0; const pending = new Map(), listeners = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); }
    else for (const fn of listeners) fn(m);
  };
  return {
    send: (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }),
    on: fn => listeners.push(fn), close: () => ws.close(),
  };
}

async function runBrowser(name) {
  const server = await startServer(port);
  const browser = await launch({ browser: name, profileDir: path.join(os.tmpdir(), `fgm-independent-step6-${name}-${Date.now()}`) });
  const downloadDir = path.join(OUT, "downloads", `${name}-${Date.now()}`); fs.mkdirSync(downloadDir, { recursive: true });
  const pages = [], results = [], logLines = [], downloads = [], dialogEvents = [], downloadEvents = [];
  let current = null;
  const log = s => { logLines.push(s); console.log(`[${name}] ${s}`); };
  const check = (ok, label, info = "") => {
    const row = { ok: !!ok, label, info: typeof info === "string" ? info : JSON.stringify(info) };
    current.checks.push(row); log(`${row.ok ? "PASS" : "FAIL"} ${current.id} ${label}${row.info ? ` [${row.info.slice(0, 300)}]` : ""}`);
  };
  const scenario = async (id, ac, title, fn) => {
    current = { id, ac, title, checks: [], started: Date.now() }; log(`CASE ${id} ${title}`);
    try { await fn(); } catch (e) { check(false, "用例执行没有异常中断", e?.stack?.split("\n").slice(0, 4).join(" | ") || String(e)); }
    current.ok = current.checks.every(x => x.ok); current.seconds = Number(((Date.now() - current.started) / 1000).toFixed(1));
    results.push(current); log(`END ${id} ${current.ok ? "PASS" : "FAIL"} (${current.checks.length} 检查)`);
  };
  const p = await browser.newPage(server.url + QUERY); p.shotsDir = OUT; pages.push(p);
  const cdp = await rawPageCdp(browser.port, p.targetId); await cdp.send("Page.enable");
  cdp.on(m => { if (m.method === "Page.javascriptDialogOpening") dialogEvents.push(m.params); if (m.method.startsWith("Browser.download")) downloadEvents.push(m); });
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir, eventsEnabled: true });
  const state = () => p.state(), analysis = () => p.eval("window.fgm.getAnalysis()");
  const wait = (expr, ms = 30000) => p.waitFor(expr, ms, 100);
  const nav = async n => {
    for (let i = 0; i < 8; i++) {
      const s = await state(); if (s.step === n) return true;
      if (n <= s.maxStep) await p.eval(`document.querySelector('#stepper [data-n="${n}"]')?.click()`);
      else if (n === s.step + 1) await p.jsClick("#btnNext"); else return false;
      await p.wait(180);
    }
    return (await state()).step === n;
  };
  const idbValue = key => p.eval(`new Promise((res,rej)=>{const q=indexedDB.open('fgm.v1');q.onerror=()=>rej(q.error);q.onsuccess=()=>{const db=q.result,tx=db.transaction('state','readonly'),g=tx.objectStore('state').get(${JSON.stringify(key)});g.onerror=()=>rej(g.error);g.onsuccess=()=>res(g.result?.v??null);tx.oncomplete=()=>db.close();};})`);
  const waitPersisted = async exported => {
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const [session, storedAnalysis] = await Promise.all([idbValue("session"), idbValue("analysis")]);
      if (session?.exported === exported && storedAnalysis?.phase === "done" && storedAnalysis?.gaps?.length >= 1) return true;
      await sleep(100);
    }
    return false;
  };
  const nativeCancel = async label => {
    const before = dialogEvents.length;
    const navigation = cdp.send("Page.navigate", { url: "about:blank" });
    const t0 = Date.now(); let dialog = null;
    while (Date.now() - t0 < 10000) { dialog = dialogEvents[before]; if (dialog) break; await sleep(100); }
    check(dialog?.type === "beforeunload", label + "：浏览器原生 beforeunload 出现", dialog || "没有对话框事件");
    if (dialog) await cdp.send("Page.handleJavaScriptDialog", { accept: false });
    await Promise.race([navigation, sleep(5000)]);
    await p.wait(300);
    check(!(await p.eval("document.querySelector('#modal').classList.contains('on')").catch(() => false)), label + "：没有拿自定义弹窗冒充");
    check(await p.waitForReady(10000) && (await state()).files.length === 3, label + "：取消离开后仍留在原页面且结果在");
  };
  const termCheck = async termName => {
    const sel = `.term[data-term="${termName}"]`;
    const ok = await p.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return !!e && !!e.title && !!e.nextElementSibling?.classList.contains('texp') && e.nextElementSibling.textContent.includes(e.title.replace(/。$/,''));})()`);
    check(ok, `术语「${termName}」首现有旁注解释`);
    if (ok) { await p.jsClick(sel); const ts = await p.toasts(); check(ts.at(-1)?.text.includes(termName + "："), `点击「${termName}」显示完整解释`); }
  };
  const completedDownloads = async (before, expected = 2) => {
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const seen = new Set(), files = [];
      for (const event of downloadEvents.slice(before)) {
        const d = event.params;
        if (event.method !== "Browser.downloadProgress" || d.state !== "completed" || !d.filePath || seen.has(d.guid)) continue;
        seen.add(d.guid);
        if (fs.existsSync(d.filePath) && fs.statSync(d.filePath).size === d.totalBytes && d.totalBytes > 100) files.push(d.filePath);
      }
      if (files.length >= expected) return files.slice(0, expected);
      await sleep(100);
    }
    return [];
  };
  const downloadPair = async (action, stem, requiredText) => {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir, eventsEnabled: true });
    const before = downloadEvents.length, previousExportedAt = (await state()).exportedAt;
    await action();
    check(await wait(`!window.fgm.getExport().busy && !window.fgm.getExport().error && window.fgm.getState().exportedAt > ${previousExportedAt}`, 15000), stem + "：导出中心成功结束");
    const files = await completedDownloads(before, 2);
    check(files.length === 2 && new Set(files.map(x => path.extname(x))).size === 2, stem + "：浏览器实际保存 DOCX 和 MD 两个新文件", files.map(x => path.basename(x)));
    const record = { stem, files: [] };
    for (const file of files) {
      const ext = path.extname(file).slice(1).toLowerCase(), data = fs.readFileSync(file), target = path.join(OUT, `${name}-${stem}.${ext}`);
      fs.copyFileSync(file, target);
      const item = { source: file, saved: target, bytes: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex"), keyPrefixFound: data.includes(Buffer.from(FAKE_KEY.slice(0, 6))) };
      if (ext === "docx") {
        try {
          const structural = inspectDocx(data, { requiredText, forbiddenText: [FAKE_KEY] }); item.docx = { ...structural, text: undefined };
          item.textMatched = requiredText.every(x => structural.text.includes(x));
        } catch (e) { item.error = String(e?.stack || e); }
      } else {
        const text = data.toString("utf8"); item.utf8RoundTrip = Buffer.from(text, "utf8").equals(data); item.textMatched = requiredText.every(x => text.includes(x)); item.fullKeyFound = text.includes(FAKE_KEY);
      }
      record.files.push(item);
    }
    downloads.push(record);
    check(record.files.length === 2 && record.files.every(x => !x.error && x.textMatched && !x.keyPrefixFound && !x.fullKeyFound && x.bytes > 100 && (x.docx || x.utf8RoundTrip)), stem + "：文件非空、内容匹配、Key 前缀不存在", record.files.map(x => ({ ext: path.extname(x.saved), bytes: x.bytes, error: x.error || "", matched: x.textMatched })));
    check(record.files.length === 2 && record.files.filter(x => x.docx).length === 1 && record.files.filter(x => x.docx).every(x => x.docx.entries.length === 5 && x.docx.xmlParts.length === 5 && x.docx.tables.every(t => t.columns > 0)), stem + "：下载 DOCX 独立 ZIP/CRC/XML/表格结构通过");
    return record;
  };
  const legalCitationExpectations = snapshot => (snapshot.topicList || []).flatMap((t, topicIndex) => (t.ideas || []).flatMap((idea, ideaIndex) => {
    if (!idea.quoteId) return [];
    const q = (t.quotes || []).find(x => x.id === idea.quoteId);
    return [{ topicIndex, ideaIndex, ideaName: idea.name, quoteId: idea.quoteId, valid: !!q && q.verified !== false, docCode: q ? q.key.split("_")[0] : "", page: q?.page ?? null, docId: q?.docId || null }];
  }));
  const checkDownloadedCitations = (record, snapshot) => {
    const citations = legalCitationExpectations(snapshot), mdItem = record.files.find(x => x.saved.endsWith(".md")), docItem = record.files.find(x => x.saved.endsWith(".docx"));
    check(citations.length > 0 && !!mdItem && !!docItem, record.stem + "：AC64 有合法来源且实际 MD/DOCX 均存在");
    if (!mdItem || !docItem) return;
    const md = fs.readFileSync(mdItem.saved, "utf8"), doc = inspectDocx(fs.readFileSync(docItem.saved)), evidence = [];
    for (const c of citations) {
      const raw = `[${c.quoteId}] [${c.docCode}]`, mdNeedle = `\\[${c.quoteId}\\] \\[${c.docCode}\\]`;
      const mdOk = md.includes(mdNeedle), docOk = doc.text.includes(raw + ` 第 ${c.page} 页`);
      check(c.valid && mdOk && docOk, `${record.stem}：${c.ideaName} 的实际 Markdown+DOCX 同时含 ${c.quoteId}/${c.docCode}`, { ...c, raw, mdNeedle, mdOk, docOk });
      evidence.push({ ...c, raw, mdNeedle, mdOk, docOk, mdFile: mdItem.saved, docxFile: docItem.saved });
    }
    fs.writeFileSync(path.join(OUT, `${name}-${record.stem}-ac64-citations.json`), JSON.stringify(evidence, null, 2));
  };

  try {
    await p.waitForReady();
    await scenario("S06-B01", "AC11/12/27/38/44/61/70/73", "三篇含扫描件和英文文献的真实页面主线、评分、思路、八术语与导出入口", async () => {
      const appVersion = await p.eval("window.fgm.version");
      check(["step6-v0.2", "step7-v0.1"].includes(appVersion), "被测页面版本为 step6-v0.2 或第四组 step7-v0.1", appVersion);
      check(await p.eval("document.documentElement.lang") === "zh-CN", "页面声明简体中文");
      await termCheck("API Key");
      check(await p.eval("document.querySelector('#keyIn').type") === "password", "Key 默认掩码");
      await p.setSelect('[data-bind="vendor"]', "mock"); await p.type("#keyIn", FAKE_KEY); await p.setSelect("#mockTest", ""); await p.jsClick('[data-act="test"]');
      check(await wait("window.fgm.getState().tested === true", 10000), "模拟文字/看图连接成功");
      await nav(2); await termCheck("扫描版 PDF"); await termCheck("需识别");
      await p.files("#fileIn", SAMPLES);
      check(await wait("window.fgm.getState().files.length === 3 && window.fgm.getState().checking === 0", 90000), "N17、N06、W07 本机读取完成");
      check((await state()).files.some(f => f.name.startsWith("N17_") && f.status === "需识别"), "样本含一篇整篇需识别文献");
      check(await wait("!!document.querySelector('[data-act=\"start\"]') && !document.querySelector('[data-act=\"start\"]').disabled", 10000), "开始分析按钮在真实 DOM 中可用");
      await p.jsClick('[data-act="start"]'); check(await wait("window.fgm.getState().step === 3", 10000), "进入处理屏");
      check(await wait("window.fgm.getRun().status === 'finished'", 90000), "三篇模拟处理到结束，含真实 N17 页面渲染");
      await termCheck("已核实与未核实");
      const w07 = (await state()).files.find(f => f.name.startsWith("W07_"));
      const enCard = await p.eval(`window.fgm.card(${JSON.stringify(w07.id)})`);
      check(enCard.items.some(x => x.translationAI && /[A-Za-z]/.test(x.quote) && /[一-龥]/.test(x.translation)), "英文卡片保留原文并附中文 AI 翻译");
      check(await wait("window.fgm.getAnalysis().grouping.status === 'done'", 30000), "自动归类完成");
      await nav(4); await termCheck("主题");
      check(!(await p.visible("#recalcEstimate")), "首次生成前不冒充重算预估");
      await p.jsClick('[data-act="analysisConfirm"]'); check(await wait("window.fgm.getAnalysis().phase === 'done'", 30000), "缺口和候选选题连续完成");
      check((await state()).export.shouldWarn === true, "新结果尚未导出，需要离开提醒");
      check(await nav(5), "进入第 5 屏"); await termCheck("研究缺口"); await termCheck("证据");
      check(await p.visible("#gapsExport [data-act=exportOnly]") && await p.visible("#btnExportTop") && await p.visible("#noticeBar"), "第 5 屏与顶部都有导出入口");
      check((await p.text("#noticeBar")).includes("结果在关闭页面后清除，请先导出"), "顶部固定提示原句正确");
      const gaps = (await analysis()).gaps;
      check(gaps.every(g => g.supportCount >= 2 && g.N === 3) && gaps.every((g, i, a) => !i || a[i - 1].supportCount >= g.supportCount), "缺口依据篇数、N 和排序符合规则");
      await p.shot(`${name}-B01-step5.png`);
      await p.jsClick('#gapsExport [data-act="exportOnly"]'); check(await wait("window.fgm.getState().step === 7", 5000), "第 5 屏导出按钮到第 7 屏");
      const exportCenterCorrect = appVersion === "step7-v0.1"
        ? await p.visible("#draftWork") && (await p.text("#step7")).includes("还没有选择候选选题")
        : await p.visible("#reportPreview") && (await p.text("#step7")).includes("本步只提供导出，不生成提纲或初稿");
      check(exportCenterCorrect, appVersion === "step7-v0.1" ? "第 7 屏为真实提纲/导出中心，未选题时不伪造初稿" : "第 7 屏是真实导出中心且未编造初稿");
      await nav(6); await termCheck("候选选题");
      const analysisSnapshot = await analysis(), topics = analysisSnapshot.topicList;
      const rows = await p.eval("[...document.querySelectorAll('#topicTable tbody tr')].map(r=>[...r.cells].map(c=>c.textContent.trim()))");
      const expected = topics.map(t => [String(t.rank), t.title, String(t.novelty), String(t.value), String(t.support), t.total.toFixed(1), t.rankReason]);
      check(JSON.stringify(rows) === JSON.stringify(expected), "选题对比表与程序计算的三项分数/总分/理由逐项一致", { rows, expected });
      check(topics.every((t, i, a) => !i || a[i - 1].total >= t.total), "选题按总分降序");
      check((await p.text("#step6")).includes("AI 评分") && await p.visible("#scoringRules"), "AI 评分标识和评分规则可见");
      const ideaInfo = await p.eval("[...document.querySelectorAll('#step6 details.topic')].map(d=>({open:d.open,ideas:[...d.querySelectorAll(':scope > .it')].map(x=>({text:x.textContent,source:!!x.querySelector('.ai-tag.src'),button:!!x.querySelector('[data-act=seeAnalysis]')}))}))");
      check(ideaInfo.length === topics.length && ideaInfo.every(t => t.ideas.length === 3 && t.ideas.every(x => /来自某篇文献的做法|AI 的推测/.test(x.text))), "每个选题三部分研究思路及来源标识齐全", ideaInfo);
      check(ideaInfo.every(t => t.ideas.every(x => !x.source || x.button)), "每处文献思路都有可点击的已核实出处");
      const legalCitations = legalCitationExpectations(analysisSnapshot), pageCitationEvidence = legalCitations.map(c => ({ ...c, pageText: ideaInfo[c.topicIndex]?.ideas[c.ideaIndex]?.text || "" }));
      check(legalCitations.length > 0 && legalCitations.length === ideaInfo.flatMap(t => t.ideas).filter(x => x.source).length, "AC64 页面合法来源不是空集合，且与分析中的文献思路逐一对应");
      for (const c of pageCitationEvidence) {
        const expected = `[${c.quoteId}] [${c.docCode}]`;
        check(c.valid && c.pageText.includes(expected) && c.pageText.includes(`第 ${c.page} 页`), `页面 ${c.ideaName} 同时含对应 Q 编号和文献编号`, { ...c, expected });
      }
      fs.writeFileSync(path.join(OUT, `${name}-page-ac64-citations.json`), JSON.stringify(pageCitationEvidence, null, 2));
      const pickRule = appVersion === "step7-v0.1"
        ? await p.eval("[...document.querySelectorAll('[data-act=pickTopic]')].every(x=>!x.disabled)") && (await p.text("#step6")).includes("先出提纲，确认后才写全文")
        : await p.eval("[...document.querySelectorAll('[data-act=pickTopic]')].every(x=>x.disabled)");
      check(pickRule, appVersion === "step7-v0.1" ? "第四组选题按钮可用且明确先出提纲" : "生成初稿按钮仍禁用并如实留待后续");
      await p.shot(`${name}-B01-step6.png`); await p.shotRect("#step6 details.topic", `${name}-B01-ac64-citations.png`);
      await p.jsClick('#step6 [data-act="exportOnly"]'); check(await wait("window.fgm.getState().step === 7", 5000), "不选题从第 6 屏直接导出");
      await nav(5); await p.jsClick("#btnExportTop"); check(await wait("window.fgm.getState().step === 7", 5000), "顶部导出入口可用");
      check(await p.visible('#step7 [data-act="exportReport"]') && await p.visible('#step7 [data-act="referencePreview"]'), "第 7 屏报告和参考文献入口都可用");
      await p.shot(`${name}-B01-export-center.png`);
    });

    await scenario("S06-B02", "AC17/18/28/33/66/75", "原生离开取消、真实下载失败重试、导出成功刷新不再提醒", async () => {
      await nativeCancel("未导出关闭");
      await p.check("#mockDownloadFail", true); await p.jsClick('[data-act="exportReport"]');
      check(await wait("window.fgm.getExport().error.includes('模拟：浏览器拦住了这次下载')", 10000), "人为制造第一次下载失败");
      check((await p.text("#topMsg")).includes("导出没有成功") && await p.visible('#topMsg [data-act="exportRetry"]'), "顶部显示导出失败和重试");
      check((await state()).exported === false && (await state()).export.shouldWarn === true, "失败不能标已导出，分析结果仍在");
      await p.shot(`${name}-B02-download-failed.png`);
      const reportRecord = await downloadPair(() => p.click('#topMsg [data-act="exportRetry"]'), "report", ["含 AI 生成内容", "一、主题概览", "二、研究缺口清单", "三、候选选题", "四、研究思路提示", "五、文献清单", "六、证据表", "英文翻译（AI 翻译）"]);
      check((await state()).exported === true && !(await state()).export.shouldWarn, "两个文件成功后才标已导出");
      const reportMdFile = reportRecord.files.find(x => x.saved.endsWith(".md"))?.saved;
      const reportMd = reportMdFile ? fs.readFileSync(reportMdFile, "utf8") : "";
      const w07 = (await state()).files.find(f => f.name.startsWith("W07_")), en = (await p.eval(`window.fgm.card(${JSON.stringify(w07.id)})`)).items.find(x => x.translationAI);
      check(!!en && reportMd.includes(en.quote) && reportMd.includes(en.translation), "实际报告证据表含相同英文原文和 AI 中文翻译");
      const currentAnalysis = await analysis(), previewText = await p.text("#reportPreview");
      const threeSpots = [currentAnalysis.gaps[0].text, currentAnalysis.topicList[0].title, currentAnalysis.topicList[0].rankReason];
      check(threeSpots.every(x => x && previewText.includes(x) && reportMd.includes(x)), "抽缺口、题目、排序理由三处：页面预览与实际 Markdown 一致", threeSpots);
      checkDownloadedCitations(reportRecord, currentAnalysis);
      check(await waitPersisted(true), "导出状态和分析结果已实际写入 IndexedDB");
      const beforeDialogs = dialogEvents.length;
      const reloading = cdp.send("Page.reload", { ignoreCache: true });
      await p.wait(1000);
      check(dialogEvents.length === beforeDialogs, "已导出后刷新没有原生离开提醒");
      if (dialogEvents.length !== beforeDialogs) await cdp.send("Page.handleJavaScriptDialog", { accept: false });
      await Promise.race([reloading, sleep(10000)]); await p.waitForReady();
      check(await wait("window.fgm.getAnalysis().phase === 'done' && window.fgm.getRun().status === 'finished'", 30000), "导出后刷新完整恢复分析和处理结果");
      check((await state()).exported === true, "刷新后已导出状态保留");
      check(p.requests.every(r => r.url.startsWith("data:") || r.url.startsWith("blob:") || new URL(r.url).origin === new URL(server.url).origin), "没有真实模型或第三方网络请求");
    });

    await scenario("S06-B03", "AC11/13/35/74", "卡片/缺口/选题/对比表同清单导航，连续 10 条、首尾、标亮、未核实和 OCR", async () => {
      await nav(3);
      const cardButton = '#step3 [data-act="seeQuote"]';
      check(await p.visible(cardButton), "卡片有原文入口");
      await p.jsClick(cardButton); check(await wait("window.fgm.getState().reader.evidenceList.startsWith('card:') && window.fgm.getState().reader.evidenceCount >= 3", 15000), "卡片进入自己的证据清单");
      await nav(5);
      const gapButton = '#step5 .gap [data-act="seeAnalysis"]';
      await p.jsClick(gapButton); check(await wait("window.fgm.getState().reader.evidenceList.startsWith('gap:') && window.fgm.getState().reader.evidenceIndex === 0", 15000), "缺口进入同一缺口清单");
      await nav(6); await p.jsClick('#step6 details.topic [data-act="seeAnalysis"]');
      check(await wait("window.fgm.getState().reader.evidenceList.startsWith('topic:') && window.fgm.getState().reader.evidenceCount >= 3", 15000), "选题进入同一选题清单");
      const ideaButtons = await p.eval("[...document.querySelectorAll('#step6 details.topic > .it [data-act=seeAnalysis]')].map(x=>({id:x.dataset.id,page:Number(x.dataset.page),quote:x.dataset.quote}))");
      let ideaOk = true;
      for (const b of ideaButtons) {
        await p.jsClick(`#step6 details.topic [data-act="seeAnalysis"][data-id="${b.id}"][data-page="${b.page}"]`);
        ideaOk = ideaOk && await wait(`window.fgm.getState().reader.fileId === ${JSON.stringify(b.id)} && window.fgm.getState().reader.page === ${b.page} && window.fgm.getState().reader.quote === ${JSON.stringify(b.quote)}`, 15000);
      }
      check(ideaOk, "逐条点击文献研究思路均回到自己的文献、页码和原句", ideaButtons.length);
      await nav(5);
      const compare = '#step5 .theme [data-list^="compare:"][data-i="0"]';
      check(await p.visible(compare), "主题对比表提供带清单序号的入口");
      await p.jsClick(compare);
      check(await wait("window.fgm.getState().reader.evidenceList.startsWith('compare:') && window.fgm.getState().reader.evidenceIndex === 0 && window.fgm.getState().reader.evidenceCount >= 10", 20000), "对比表打开至少 10 条的同一证据清单");
      const list = await p.eval("window.fgm.evidenceList(window.fgm.getState().reader.evidenceList)");
      const files = (await state()).files;
      check(await p.eval("document.querySelector('#evPrev').disabled && !document.querySelector('#evNext').disabled"), "首条上一条禁用、下一条可用");
      let allCorrect = true; const visited = [];
      for (let i = 0; i < list.length; i++) {
        const q = list[i], f = files.find(x => x.id === q.docId), ocr = q.verifyBy === "ocr" || f.status === "需识别" || (f.ocrPages || []).includes(q.page);
        const condition = `(()=>{const r=window.fgm.getState().reader;return r.evidenceIndex===${i}&&r.fileId===${JSON.stringify(q.docId)}&&r.page===${q.page}&&r.quote===${JSON.stringify(q.quote)}&&!r.lastError&&${q.verified === false || ocr ? "r.highlights===0" : "r.highlights>0"};})()`;
        const ok = await wait(condition, 20000); allCorrect = allCorrect && ok;
        visited.push({ i, id: q.docId, page: q.page, verified: q.verified !== false, ocr, ok, state: (await state()).reader, note: await p.text("#readerNote") });
        if (i === 9) await p.shot(`${name}-B03-evidence-10.png`);
        if (i < list.length - 1) { await p.click("#evNext"); await p.wait(80); }
      }
      check(list.length >= 10 && allCorrect, `同清单连续核对 ${list.length} 条（至少 10）均到正确文件/页码/原句，文字标亮而 OCR 不标亮`, visited);
      check(visited.some(x => x.ocr) && visited.filter(x => x.ocr).every(x => /识别可能有错，请对照原图/.test(x.note)), "OCR 证据逐条提示对照原图");
      check(await p.eval("!document.querySelector('#evPrev').disabled && document.querySelector('#evNext').disabled"), "末条下一条禁用、上一条可用");
      await p.eval(`(()=>{const q=window.fgm.evidenceList('compare:'+window.fgm.getAnalysis().topics[0].id)[0];const b=document.createElement('button');b.id='step6-unverified-probe';b.dataset.act='seeAnalysis';b.dataset.id=q.docId;b.dataset.page=q.page;b.dataset.quote=q.quote;b.dataset.unverified='1';document.querySelector('#step5').appendChild(b);})()`);
      await p.jsClick("#step6-unverified-probe");
      check(await wait("window.fgm.getState().reader.verified === false && window.fgm.getState().reader.highlights === 0 && document.querySelector('#readerNote').textContent.includes('未核实')", 15000), "未核实摘录只跳页、不标亮并明确提示");
    });

    await scenario("S06-B04", "AC36/66", "重算前预估、后实际、卡片不重发、新结果重新提醒并重下载", async () => {
      await p.jsClick("#readerClose"); await p.wait(350); await nav(4);
      const beforeAnalysis = await p.eval("window.fgm.analysisState()");
      await p.type("#directionIn", "独立测试重算后的研究方向");
      check(await wait("window.fgm.getAnalysis().dirty === true", 5000), "修改研究方向后进入待重算");
      check(await p.visible("#recalcEstimate") && /重算预计（估算）.*费用约.*用时约/s.test(await p.text("#recalcEstimate")), "重算前显示预计费用和预计时间");
      check(await p.visible("#recalcActual") && /最近一次生成的实际结果.*输入.*输出.*费用.*用时/s.test(await p.text("#recalcActual")), "重算前同时能看到上一轮实际结果作对照");
      const beforeCalls = await p.eval("window.fgm.modelCalls()"), beforeCards = await p.eval("Object.fromEntries(window.fgm.getState().files.map(f=>[f.id,window.fgm.card(f.id)]))");
      await p.jsClick('[data-act="analysisConfirm"]');
      check(await wait(`window.fgm.getAnalysis().phase === 'done' && window.fgm.analysisState().confirmedCount === ${beforeAnalysis.confirmedCount + 1}`, 30000), "第二次确认完成缺口和选题重算");
      const afterCalls = await p.eval("window.fgm.modelCalls()"), added = afterCalls.slice(beforeCalls.length);
      check(added.length === 2 && added[0].phase === "gap" && added[1].phase === "topic", "重算只新增 gap/topic 两次模拟请求", added);
      const afterCards = await p.eval("Object.fromEntries(window.fgm.getState().files.map(f=>[f.id,window.fgm.card(f.id)]))");
      check(JSON.stringify(beforeCards) === JSON.stringify(afterCards), "所有既有要点卡片字节级 JSON 不变且未重发");
      await nav(4); check(await wait("!!document.querySelector('#recalcActual') && document.querySelector('#recalcActual').textContent.includes('最近一次生成的实际结果')", 5000) && await p.visible("#recalcActual"), "重算后回第 4 屏显示本轮实际用量/费用/用时");
      check((await state()).export.shouldWarn === true && (await state()).exported === false, "重算的新结果重新标未导出");
      await p.shot(`${name}-B04-recalc.png`); await p.shotRect("#recalcActual", `${name}-B04-recalc-actual.png`);
      await nativeCancel("重算后未导出关闭");
      await nav(7); const recalculatedRecord = await downloadPair(() => p.click('[data-act="exportReport"]'), "report-recalculated", ["含 AI 生成内容", "六、证据表", "研究思路提示"]);
      checkDownloadedCitations(recalculatedRecord, await analysis());
    });

    await scenario("S06-B05", "AC16/18/28/75", "参考文献首页一次读取、四项编辑、失败重试保留与真实双格式导出", async () => {
      await nav(7); const beforeCalls = await p.eval("window.fgm.modelCalls()");
      await p.click('[data-act="referencePreview"]');
      check(await wait("window.fgm.getExport().referenceStatus === 'done' && window.fgm.getExport().references.length === 3", 15000), "生成三篇纳入文献的参考文献预览");
      const refsCalls = (await p.eval("window.fgm.modelCalls()")).slice(beforeCalls.length);
      check(refsCalls.length === 1 && refsCalls[0].phase === "references", "一次合并题录请求，不逐篇重复调用", refsCalls);
      check((await p.text("#referencesPreview")).includes("模拟题录") && (await p.text("#referencesPreview")).includes("不是真实出版信息核验"), "模拟题录明确标识，不冒充真实出版信息");
      const first = (await p.eval("window.fgm.getExport()")).references[0], id = first.id;
      const edits = { title: "独立人工题名", authors: "独立作者", year: "2033", source: "独立来源" };
      const analysisBefore = await p.eval("JSON.stringify(window.fgm.analysisState())");
      for (const [field, value] of Object.entries(edits)) {
        const actual = await p.type(`[data-live="refField"][data-id="${id}"][data-field="${field}"]`, value);
        check(actual === value, `参考文献${field}通过真实输入事件编辑`);
      }
      check(await p.eval("JSON.stringify(window.fgm.analysisState())") === analysisBefore, "四项题录编辑完全不改变分析状态");
      check((await state()).export.shouldWarn === true, "题录编辑使导出状态重新变脏");
      await p.shot(`${name}-B05-reference-edited.png`);
      await p.setSelect("#mockPhaseKind", "references"); await p.setSelect("#mockPhase", "error");
      await p.click('[data-act="referencePreview"]');
      check(await wait("window.fgm.getExport().referenceError.length > 0 && window.fgm.getExport().referenceStatus === 'done'", 15000), "人为制造题录接口失败并保留已有条目");
      check((await p.text("#referencesPreview")).includes("读取题录失败"), "题录失败有中文说明");
      let refs = (await p.eval("window.fgm.getExport()")).references;
      check(Object.entries(edits).every(([k, v]) => refs.find(x => x.id === id)[k] === v), "失败后四项编辑均保留");
      await p.shot(`${name}-B05-reference-failed.png`);
      await p.setSelect("#mockPhase", ""); await p.click('[data-act="referencePreview"]');
      check(await wait("window.fgm.getExport().referenceStatus === 'done' && !window.fgm.getExport().referenceError", 15000), "题录手动重试成功");
      refs = (await p.eval("window.fgm.getExport()")).references;
      check(Object.entries(edits).every(([k, v]) => refs.find(x => x.id === id)[k] === v), "成功重试仍保留四项编辑");
      const referenceRecord = await downloadPair(() => p.click('[data-act="exportReferences"]'), "references", ["参考文献表（GB/T 7714—2015）", ...Object.values(edits)]);
      const referenceMdFile = referenceRecord.files.find(x => x.saved.endsWith(".md"))?.saved;
      const md = referenceMdFile ? fs.readFileSync(referenceMdFile, "utf8") : "";
      check(md.split("\n").filter(x => /^\\\[\d+\\\]/.test(x)).length === 3 && md.includes("\\[1\\] 独立作者. 独立人工题名\\[J\\]. 独立来源, 2033."), "Markdown 三条参考文献及首条编号、作者、题名、类型、来源、年份正确", md.slice(-600));
      check(!md.includes("只有题录") && (await p.eval("window.fgm.getExport()")).references.length === 3, "题录只含三篇纳入出卡文献，未混入其它条目");
    });

    await scenario("S06-B06", "AC64/67", "浏览器内非法研究思路出处和 XSS 不执行", async () => {
      const isolated = await p.eval(`(async()=>{
        const {createTopicsScreen}=await import('./app/ui/topics-screen.js');
        const {blocksToHtml}=await import('./app/core/report.js');
        const actual=window.fgm.analysisState(); const t=structuredClone(actual.topics[0]);
        t.ideas=[{name:'可能的数据或材料来源',text:'合法来源',quoteId:t.quotes[0].id},{name:'技术路线或研究设计',text:'模型推测',quoteId:null},{name:'主要难点',text:'非法来源',quoteId:'Q999'}];
        const a={state:()=>({...actual,topics:[t]}),hasKey:()=>true,on(){},docName:id=>id};
        const frame={act(){},bind(){},live(){},renderStep(){},renderFoot(){},renderTop(){}};
        const host=document.createElement('div');host.id='step6-isolated-invalid';host.innerHTML=createTopicsScreen({S:{started:true,step:6},frame},{a}).render();document.body.appendChild(host);
        const ideas=[...host.querySelectorAll('details.topic > .it')];
        window.__step6Xss=0;
        const x=document.createElement('div');x.id='step6-xss';x.innerHTML=blocksToHtml([{type:'p',text:'<img src=x onerror=window.__step6Xss=1>'},{type:'table',rows:[['<svg onload=window.__step6Xss=2>']]}]);document.body.appendChild(x);
        return {labels:ideas.map(x=>x.querySelector('.ai-tag')?.textContent),invalidText:ideas[2].textContent,invalidButtons:ideas[2].querySelectorAll('button').length,xssText:x.textContent,xssImages:x.querySelectorAll('img,svg,script').length};
      })()`);
      await p.wait(200);
      check(JSON.stringify(isolated.labels) === JSON.stringify(["来自某篇文献的做法", "AI 的推测", "未核实"]) && isolated.invalidButtons === 0, "非法 Q999 明确标未核实，不冒充 AI 推测也不给假出处", isolated);
      check(isolated.xssImages === 0 && isolated.xssText.includes("<img") && isolated.xssText.includes("<svg") && await p.eval("window.__step6Xss") === 0, "浏览器 DOM 中 HTML 与表格 payload 仅显示为文字，没有 img/svg/script 节点或执行", isolated);
      check(!(await p.eval("document.documentElement.outerHTML")).includes(FAKE_KEY.slice(0, 6)), "页面 DOM 源码不含假 Key 前六位");
      check((await state()).exported === true && !(await state()).export.shouldWarn, "全部导出成功后处于无需离开提醒状态");
      const beforeCloseDialogs = dialogEvents.length, closing = cdp.send("Page.close", {}).catch(() => null);
      await Promise.race([closing, sleep(5000)]); await p.wait(300);
      const remainingPages = await browser.listPages();
      check(dialogEvents.length === beforeCloseDialogs && !remainingPages.some(x => x.id === p.targetId), "导出成功后实际 Page.close 无原生提醒且标签页关闭");
    });

    fs.writeFileSync(path.join(OUT, `${name}-docx-independent.json`), JSON.stringify(downloads, null, 2));
    fs.writeFileSync(path.join(OUT, `${name}-dialogs.json`), JSON.stringify(dialogEvents, null, 2));
    fs.writeFileSync(path.join(OUT, `${name}-download-events.json`), JSON.stringify(downloadEvents, null, 2));
  } catch (e) {
    log("RUNNER-ERROR " + (e?.stack || e));
    if (current && !results.includes(current)) check(false, "浏览器驱动完成", String(e));
  } finally {
    const consoleErrors = pages.flatMap(x => x.errors());
    const summary = { browser: name, product: browser.product, userAgent: browser.userAgent, ranAt: new Date().toISOString(), pass: results.filter(x => x.ok).length, fail: results.filter(x => !x.ok).length,
      checksPass: results.flatMap(x => x.checks).filter(x => x.ok).length, checksFail: results.flatMap(x => x.checks).filter(x => !x.ok).length,
      consoleErrors: consoleErrors.length, downloads, dialogs: dialogEvents.map(x => ({ type: x.type, message: x.message })), cases: results };
    fs.writeFileSync(path.join(OUT, `${name}-browser-results.json`), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n", "utf8");
    fs.writeFileSync(path.join(OUT, `${name}-console.txt`), consoleErrors.join("\n") + (consoleErrors.length ? "\n" : "（没有控制台错误和警告）\n"), "utf8");
    fs.writeFileSync(path.join(OUT, `${name}-network.txt`), [...new Set(pages.flatMap(x => x.requests.map(r => r.url)))].join("\n") + "\n", "utf8");
    cdp.close(); for (const page of pages) { try { await browser.closePage(page); } catch {} }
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
