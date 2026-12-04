/* v0.2（2026-12-04）：独立 Test 第四组 Chrome/Edge；补 ER42 两个清 Key 真实界面场景。A 全程模拟，不发真实模型请求。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { startServer, launch, PROJECT_DIR } from "./drive.js";
import { textPdf } from "./make-data.js";
import { inspectDocx } from "./step6-docx-check.js";

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"]; }));
const browsers = (args.browser || "both") === "both" ? ["chrome", "edge"] : String(args.browser).split(",");
const port = Number(args.port) || 8172, OUT = path.join(PROJECT_DIR, "tests", "evidence", "step7-v0.2", args.label || "");
fs.mkdirSync(OUT, { recursive: true });
const MOCK_URL = "?mock=1&mockRetryDelay=0.002&mockTimeout=0.5&mockConcurrency=2";
const FAKE_KEY = "sk-TESTSTEP7BROWSER-NOT-REAL";
const sleep = ms => new Promise(r => setTimeout(r, ms));
function makePdfs(browser) {
  const dir = path.join(os.tmpdir(), `fgm-independent-step7-${browser}-${process.pid}-${Date.now()}`); fs.mkdirSync(dir, { recursive: true });
  const files = Array.from({ length: 5 }, (_, i) => {
    const name = `A${i + 1}_独立作者_Employment_study_${2021 + i}.pdf`, file = path.join(dir, name);
    const lines = [
      `Independent study ${i + 1} examines artificial intelligence and employment outcomes.`,
      `The research question investigates task changes and labor demand in sample ${i + 1}.`,
      `The data contain regional observations and worker interviews for study ${i + 1}.`,
      `The method compares exposed workers with an appropriate comparison group.`,
      `The main conclusion reports heterogeneous employment effects in study ${i + 1}.`,
      `The limitations identify measurement risks and propose follow-up research ${i + 1}.`,
    ];
    fs.writeFileSync(file, textPdf([lines.join("\n")])); return file;
  });
  const changed = path.join(dir, "changed", path.basename(files[0])); fs.mkdirSync(path.dirname(changed), { recursive: true });
  fs.writeFileSync(changed, textPdf(["This same filename contains different bytes and must not inherit any marks."]));
  return { files, changed, dir };
}
async function rawCdp(port, targetId) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(), target = list.find(x => x.id === targetId && x.type === "page");
  if (!target) throw new Error("找不到 CDP 页面");
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map(), listeners = [];
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); } else for (const fn of listeners) fn(m); };
  return { send: (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }), on: fn => listeners.push(fn), close: () => ws.close() };
}

async function runBrowser(name) {
  const server = await startServer(port), data = makePdfs(name), browser = await launch({ browser: name, profileDir: path.join(os.tmpdir(), `fgm-independent-step7-profile-${name}-${Date.now()}`) });
  const pages = [], results = [], logLines = [], downloads = [], consoleErrors = [];
  let current = null, p = null, cdp = null, downloadEvents = [], dialogEvents = [];
  const log = s => { logLines.push(s); console.log(`[${name}] ${s}`); };
  const check = (ok, label, info = "") => { const row = { ok: !!ok, label, info: typeof info === "string" ? info : JSON.stringify(info) }; current.checks.push(row); log(`${row.ok ? "PASS" : "FAIL"} ${current.id} ${label}${row.info ? ` [${row.info.slice(0, 400)}]` : ""}`); return row.ok; };
  const scenario = async (id, ac, title, fn) => {
    current = { id, ac, title, checks: [], started: Date.now() }; log(`CASE ${id} ${title}`);
    try { await fn(); } catch (e) { check(false, "用例执行没有异常中断", e?.stack?.split("\n").slice(0, 4).join(" | ") || String(e)); }
    current.ok = current.checks.every(x => x.ok); current.seconds = Number(((Date.now() - current.started) / 1000).toFixed(1)); results.push(current); log(`END ${id} ${current.ok ? "PASS" : "FAIL"} (${current.checks.length} 检查)`);
  };
  const wait = (expr, ms = 30000) => p.waitFor(expr, ms, 100), state = () => p.state(), analysis = () => p.eval("window.fgm.getAnalysis()"), draft = () => p.eval("window.fgm.getDraft()");
  const open = async url => {
    p = await browser.newPage(url); p.shotsDir = OUT; pages.push(p); cdp = await rawCdp(browser.port, p.targetId); await cdp.send("Page.enable");
    downloadEvents = []; dialogEvents = [];
    cdp.on(m => { if (m.method.startsWith("Browser.download")) downloadEvents.push(m); if (m.method === "Page.javascriptDialogOpening") dialogEvents.push(m.params); });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path.join(OUT, "downloads", name), eventsEnabled: true });
    await p.waitForReady(); return p;
  };
  const nav = async n => {
    for (let i = 0; i < 8; i++) { const s = await state(); if (s.step === n) return true; if (n <= s.maxStep) await p.eval(`document.querySelector('#stepper [data-n="${n}"]')?.click()`); else if (n === s.step + 1) await p.jsClick("#btnNext"); else return false; await p.wait(180); }
    return (await state()).step === n;
  };
  const mockTest = async () => { await p.setSelect('[data-bind="vendor"]', "mock"); await p.type("#keyIn", FAKE_KEY); await p.jsClick('[data-act="test"]'); check(await wait("window.fgm.getState().tested === true", 10000), "模拟文字/看图连接成功"); };
  const upload = async files => { await p.files("#fileIn", files); check(await wait(`window.fgm.getState().files.length === ${files.length} && window.fgm.getState().checking === 0`, 60000), `本机读取 ${files.length} 篇独立 PDF`); return (await state()).files; };
  const openMark = async id => { await wait("document.getElementById('drawer').classList.contains('on') && getComputedStyle(document.getElementById('drawer')).transform === 'none'", 5000); const sel = `tr[data-file="${id}"] .mark-editor summary`; await p.click(sel); await wait(`document.querySelector(${JSON.stringify(sel)})?.parentElement.open === true`, 5000); };
  const setPhase = async (kind, scenario) => { await p.setSelect("#mockPhaseKind", kind); await p.setSelect("#mockPhase", scenario); };
  const search = async (scenario, expected) => {
    await p.setSelect("#mockSearch", scenario); await p.type("#searchQuery", "artificial intelligence employment"); await p.click('[data-act="searchOpenAlex"]');
    check(await wait(`window.fgm.getSearch().status === ${JSON.stringify(expected)}`, 10000), `模拟检索 ${scenario} 到达 ${expected}`);
  };
  const actualDownloads = async (action, stem, extensions = ["docx", "md"]) => {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path.join(OUT, "downloads", name), eventsEnabled: true });
    const before = downloadEvents.length; await action(); const found = [], seen = new Set(), t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      for (const m of downloadEvents.slice(before)) {
        const d = m.params; if (m.method !== "Browser.downloadProgress" || d.state !== "completed" || !d.filePath || seen.has(d.guid)) continue;
        seen.add(d.guid); if (fs.existsSync(d.filePath) && fs.statSync(d.filePath).size === d.totalBytes) found.push(d);
      }
      if (extensions.every(ext => found.some(x => x.filePath.endsWith("." + ext)))) break; await sleep(100);
    }
    const record = { stem, files: [] };
    for (const ext of extensions) {
      const event = found.find(x => x.filePath.endsWith("." + ext));
      if (!event) { check(false, `${stem}：实际下载 ${ext}`); continue; }
      const bytes = fs.readFileSync(event.filePath), saved = path.join(OUT, `${name}-${stem}.${ext}`); fs.copyFileSync(event.filePath, saved);
      const item = { source: event.filePath, saved, bytes: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), keyPrefixFound: bytes.includes(Buffer.from(FAKE_KEY.slice(0, 6))) };
      if (ext === "docx") { try { item.structure = inspectDocx(bytes); } catch (e) { item.error = String(e); } }
      record.files.push(item);
    }
    downloads.push(record); check(record.files.length === extensions.length && record.files.every(x => !x.error && !x.keyPrefixFound), `${stem}：实际文件落盘、无 Key 前缀${extensions.includes("docx") ? "、DOCX 独立结构通过" : ""}`, record.files.map(x => ({ file: path.basename(x.saved), bytes: x.bytes, error: x.error || "" })));
    return record;
  };
  const mdOf = record => { const f = record.files.find(x => x.saved.endsWith(".md")); return f ? fs.readFileSync(f.saved, "utf8") : ""; };
  const docOf = record => { const f = record.files.find(x => x.saved.endsWith(".docx")); return f ? inspectDocx(fs.readFileSync(f.saved)) : { text: "" }; };
  const idbDraftDone = () => wait(`new Promise((res,rej)=>{const q=indexedDB.open('fgm.v1');q.onerror=()=>rej(q.error);q.onsuccess=()=>{const db=q.result,r=db.transaction('state').objectStore('state').get('draft');r.onerror=()=>rej(r.error);r.onsuccess=()=>{res(r.result?.v?.phase==='done');db.close();};};})`, 15000);

  try {
    if (!args["only-real"]) {
    await scenario("S07-B01", "AC15/20/48/71/72", "五篇标签笔记、筛选、JSON 备份导入、刷新、关闭重开、指纹与不相关", async () => {
      await open(server.url + MOCK_URL); check(await p.eval("window.fgm.version") === "step7-v0.2", "被测版本为 step7-v0.2"); await mockTest(); await nav(2);
      let files = await upload(data.files); await p.click("#btnLib");
      for (const [i, f] of files.entries()) {
        await openMark(f.id); await p.type(`input[data-live="markTags"][data-id="${f.id}"]`, i === 0 ? "重点, 单独" : "重点, 就业");
        check(await wait(`window.fgm.getMarks()[${JSON.stringify(f.sha256)}]?.tags.includes('重点')`, 5000), `第 ${i + 1} 篇标签实际保存`);
        await p.type(`textarea[data-live="markNote"][data-id="${f.id}"]`, `第 ${i + 1} 篇独立本机笔记`);
        check(await wait(`window.fgm.getMarks()[${JSON.stringify(f.sha256)}]?.note.includes('独立本机笔记')`, 5000), `第 ${i + 1} 篇笔记实际保存`);
      }
      check(await wait("Object.keys(window.fgm.getMarks()).length === 5 && Object.values(window.fgm.getMarks()).every(m=>m.tags.includes('重点') && m.note.includes('独立本机笔记'))", 10000), "五篇均实际写入标签和笔记");
      await p.type("#markFilter", "单独"); await p.click('[data-act="markFilterApply"]'); check(await p.eval("document.querySelectorAll('#drawerBody tbody tr').length") === 1, "按单独标签筛选只命中一篇");
      await p.type("#markFilter", "重点"); await p.click('[data-act="markFilterApply"]'); check(await p.eval("document.querySelectorAll('#drawerBody tbody tr').length") === 5, "按共同标签筛选命中五篇");
      await p.shot(`${name}-B01-marks.png`); await p.click('[data-act="markFilterClear"]');
      const backup = await actualDownloads(() => p.click('[data-act="marksExport"]'), "marks-backup", ["json"]), text = fs.readFileSync(backup.files[0].saved, "utf8"), json = JSON.parse(text);
      check(json.kind === "fgm-tags-notes" && json.version === 1 && Object.keys(json.marks).length === 5, "实际 JSON 备份含五篇且版本正确");
      check(!/apiKey|bytes|analysis|正文|密钥/.test(text) && !text.includes(FAKE_KEY), "备份不含 Key、正文或分析结果");
      await p.click('[data-act="marksClear"]'); await p.click('#modalBox [data-mact="1"]'); check(await wait("Object.keys(window.fgm.getMarks()).length === 0", 10000), "确认后实际清空全部标签笔记");
      await p.files("#marksImport", [backup.files[0].saved]); check(await wait("Object.keys(window.fgm.getMarks()).length === 5", 10000), "从实际下载 JSON 导入恢复五篇");
      await p.reload(700); await p.waitForReady(); check(Object.keys(await p.eval("window.fgm.getMarks()")).length === 5 && (await state()).files.length === 5, "刷新后清单与标签笔记均保留");
      await p.click("#btnLib"); await openMark(files[0].id); await p.check(`input[data-live="markIrrelevant"][data-id="${files[0].id}"]`, true);
      check(await wait(`window.fgm.getMarks()[${JSON.stringify(files[0].sha256)}]?.irrelevant === true`, 5000), "不相关标记实际写入本机");
      check(await p.waitFor("!window.fgm.getState().savePending", 10000) && (await p.idbCounts()).docs === 5, "关闭前五个 PDF 已实际保存");
      await browser.closePage(p); await open(server.url + MOCK_URL);
      check((await state()).files.length === 0 && Object.keys(await p.eval("window.fgm.getMarks()")).length === 5, "真实关闭重开后正文清单清除、标签笔记仍保留");
      await mockTest(); await nav(2); files = await upload(data.files);
      const restored = await p.eval("window.fgm.getState().files.map(f=>window.fgm.getMarks()[f.sha256])");
      check(restored.every(m => m && m.tags.includes("重点") && m.note.includes("独立本机笔记")), "同指纹五篇关闭重开后自动对回标签笔记");
      check(restored[0].irrelevant === true, "不相关也按同指纹对回");
      await upload([...data.files, data.changed]);
      const changed = (await state()).files.at(-1), marks = await p.eval("window.fgm.getMarks()");
      check(changed.name === path.basename(data.files[0]) && changed.sha256 !== files[0].sha256 && !marks[changed.sha256], "同名不同内容按新指纹处理，不带入原标签笔记或不相关");
    });

    await scenario("S07-B02", "AC04/28/42/72", "模拟检索异常、相关度、重复锁、题录归类但无卡片无证据且不进参考文献", async () => {
      await p.click("#mockReset"); await p.click('#modalBox [data-mact="1"]'); await wait("window.fgm.getState().files.length === 0 && window.fgm.getState().step === 1", 15000); await mockTest(); await nav(2);
      const files = await upload(data.files.slice(0, 4));
      for (const [scenario, expected, phrase] of [["empty", "empty", "没有找到"], ["network", "failed", "网络断开"], ["rate_limit", "failed", "次数超限"]]) {
        await search(scenario, expected); check((await p.text("#searchError")).includes(phrase) && (await state()).files.length === 4, `${scenario} 有原中文提示且 PDF 不受影响`);
      }
      await search("no-abstract", "done"); check((await p.eval("window.fgm.getSearch().results[0].abstract")) === "" && (await p.text("#onlineSearch")).includes("没有摘要"), "缺摘要明确显示「没有摘要」");
      await p.setSelect("#mockSearch", "normal"); await p.type("#searchQuery", "artificial intelligence employment"); await p.click('[data-act="searchOpenAlex"]');
      check(await p.eval("document.querySelector('[data-act=\"searchOpenAlex\"]').disabled"), "等待期间检索按钮禁用，不能重复提交");
      check(await wait("window.fgm.getSearch().results.length === 12", 10000), "模拟检索返回 12 条");
      const found = await p.eval("window.fgm.getSearch()");
      check(found.simulated && found.results.every(r => r.title && r.authors && r.year && r.source && r.abstract && r.link.startsWith("https://") && r.simulated), "模拟 12 条字段、摘要、HTTPS 和模拟标识齐全");
      check(found.results.every((r, i) => r.title.endsWith("study " + (i + 1))), "保持返回的相关度顺序");
      await p.shotRect("#onlineSearch", `${name}-B02-search.png`);
      const titles = found.results.slice(0, 3); for (const r of titles) await p.check(`input[data-bind="searchPick"][data-id="${r.id}"]`, true);
      await p.click('[data-act="addTitles"]'); check(await wait("window.fgm.getState().files.filter(f=>f.status==='只有题录').length === 3", 10000), "三篇题录加入清单");
      const withTitles = (await state()).files;
      check(withTitles.length === 7 && files.every(f => withTitles.some(x => x.id === f.id)), "四篇 PDF 不变，题录另列且不占其名额");
      await p.click(`tr[data-file="openalex:${titles[0].id}"] [data-act="see"]`);
      check(await wait("window.fgm.getState().readerOpen && document.querySelector('#readerNote').textContent.includes('这篇只有题录') && !!document.querySelector('#readerNote a[href^=\"https://\"]')", 10000), "题录只提示题录并给安全链接，不伪装全文");
      await p.click("#readerClose"); await p.wait(350);
      await p.jsClick('[data-act="start"]'); check(await wait("window.fgm.getState().step === 3", 10000), "进入处理屏"); check(await wait("window.fgm.getRun().status === 'finished'", 90000), "四篇模拟卡片处理完成");
      await nav(4); check(await wait("window.fgm.getAnalysis().grouping.status === 'done'", 30000), "归类完成");
      let a = await analysis();
      check(titles.every(r => a.topics.some(t => t.docs.includes(r.title))) && titles.every(r => !a.included.includes(r.title)), "题录归入主题但不纳入支撑");
      const titleCards = await p.eval(`Promise.all(${JSON.stringify(titles.map(r => r.id))}.map(id=>window.fgm.card('openalex:'+id)))`);
      check(titleCards.every(x => !x), "题录没有要点卡片");
      check(a.excluded.some(n => n.startsWith("A1_")) && (await p.text("#step4")).includes("因标记为不相关而没有纳入"), "同指纹不相关在确认屏默认剔除并写原因");
      await p.click('[data-act="restoreAll"]'); check(await wait("window.fgm.getAnalysis().included.length === 4", 10000), "全部恢复纳入后四篇 PDF 恢复");
      a = await analysis();
      const sourceTheme = a.topics.find(t => t.docs.filter(name => files.some(f => f.name === name)).length >= 2);
      const moving = sourceTheme ? sourceTheme.docs.filter(name => files.some(f => f.name === name)).map(name => files.find(f => f.name === name)).slice(0, 2) : [];
      check(moving.length === 2, "归类中有同主题两篇可拆分用于改选测试");
      let splitId = "";
      for (const [i, f] of moving.entries()) {
        if (i === 0) { await p.setSelect(`[data-bind="analysisMove"][data-id="${f.id}"]`, "__new"); await p.type("#newTopicName", "独立拆分主题"); await p.click('#modalBox [data-mact="1"]'); await wait("window.fgm.getAnalysis().topics.some(t=>t.userMade && t.name==='独立拆分主题')", 5000); splitId = (await analysis()).topics.find(t => t.userMade)?.id || ""; }
        else await p.setSelect(`[data-bind="analysisMove"][data-id="${f.id}"]`, splitId);
      }
      check((await analysis()).topics.some(t => t.userMade && t.count === 2), "真实新建主题并移动两篇形成第二个证据主题");
      a = await analysis();
      const singlePdfGroups = a.topics.map(t => ({ id: t.id, files: t.docs.filter(name => files.some(f => f.name === name)).map(name => files.find(f => f.name === name)) })).filter(t => t.files.length === 1);
      if (singlePdfGroups.length >= 2) {
        await p.setSelect(`[data-bind="analysisMove"][data-id="${singlePdfGroups[0].files[0].id}"]`, singlePdfGroups[1].id);
        await wait(`window.fgm.getAnalysis().topics.find(t=>t.id===${JSON.stringify(singlePdfGroups[1].id)})?.count >= 2`, 5000);
      }
      const evidenceGroups = (await analysis()).topics.filter(t => t.docs.filter(name => files.some(f => f.name === name)).length >= 2);
      check(evidenceGroups.length >= 2, "归类编辑后至少两个主题各有至少两篇 PDF", (await analysis()).topics);
      await p.jsClick('[data-act="analysisConfirm"]'); check(await wait("window.fgm.getAnalysis().phase === 'done'", 30000), "缺口和选题完成");
      a = await analysis(); check(!JSON.stringify(a.gaps).includes("openalex") && !JSON.stringify(a.topicList).includes("openalex"), "题录不进入缺口或选题证据");
      await p.click("#btnExportTop"); await p.click('[data-act="referencePreview"]'); check(await wait("window.fgm.getExport().referenceStatus === 'done' && window.fgm.getExport().references.length === 4", 15000), "参考文献只含四篇出卡 PDF");
      check((await p.eval("window.fgm.getExport()")).references.every(r => !String(r.key).includes("openalex") && !String(r.title).includes("模拟题录")), "题录不进参考文献");
    });

    await scenario("S07-B03", "AC14/39/41/63/64/69", "先提纲、编辑约束、失败重试、600 秒配套、正常初稿与十处回源", async () => {
      await nav(6); const candidates = (await analysis()).topicList; check(candidates.length >= 2, "四篇主线产生至少两个候选供改选测试", candidates.map(x => x.id));
      const clearKey = async () => { await nav(1); await p.click('[data-act="keyClear"]'); await p.click('#modalBox [data-mact="1"]'); await wait("window.fgm.getState().settings.hasKey === false", 5000); };
      const restoreKey = async () => { await nav(1); await p.type("#keyIn", FAKE_KEY); await wait("window.fgm.getState().settings.hasKey === true", 5000); };
      await setPhase("outline", "error"); await p.jsClick('#step6 [data-act="pickTopic"]');
      check(await wait("window.fgm.getDraft().phase === 'outline-failed'", 15000), "出提纲失败有中文原因和重试"); check((await p.text("#draftError")).includes("重试") && (await draft()).outline === null, "失败时不伪造提纲");
      await setPhase("outline", ""); await p.click('[data-act="draftRetry"]'); check(await wait("window.fgm.getDraft().phase === 'outline-ready'", 15000), "出提纲重试成功");
      const readyOutline = JSON.stringify((await draft()).outline), readyCalls = (await p.eval("window.fgm.modelCalls()")).length;
      await clearKey(); await nav(7);
      check(await p.eval("document.querySelector('[data-act=\"draftWrite\"]').disabled") && (await p.text("#step7")).includes("先回到设置那一步填好 Key"), "已有提纲清 Key：写全文禁用并显示 ER42 原句");
      check((await p.eval("window.fgm.modelCalls()")).length === readyCalls && JSON.stringify((await draft()).outline) === readyOutline, "已有提纲清 Key：核心请求不增且提纲不变");
      await p.shot(`${name}-B03-no-key-outline.png`);
      await restoreKey(); await nav(7);
      check(await p.eval("!document.querySelector('[data-act=\"draftWrite\"]').disabled") && JSON.stringify((await draft()).outline) === readyOutline, "恢复 Key 后写全文恢复可点，原提纲保留");
      let d = await draft(), outline = d.outline;
      check(outline.sections.map(x => x.name).join("|") === "研究背景与意义|国内外研究现状|研究缺口与选题依据" && outline.sections.every(s => s.paragraphs.length === 2), "三部分固定、默认各两段");
      check((await p.text("#draftEstimate")).includes("1200 至 2400 字") && (await p.text("#draftEstimate")).includes("费用约") && (await p.text("#draftEstimate")).includes("分钟"), "确认前显示预计篇幅、费用和时间");
      check(await p.eval("!document.querySelector('#draftOutline [contenteditable=true]') && !document.querySelector('#draftOutline [data-act=addParagraph]')"), "没有加段或直接改文字入口");
      await p.click('[data-act="draftRemove"][data-section="s1"][data-paragraph="s1-p2"]'); check(await wait("window.fgm.getDraft().outline.sections[0].paragraphs.length === 1", 5000), "删除一段后当前段数减少");
      await p.click('[data-act="draftMove"][data-section="s2"][data-paragraph="s2-p1"][data-delta="1"]'); check(await wait("window.fgm.getDraft().outline.sections[1].paragraphs[0].id === 's2-p2'", 5000), "同部分内调序生效");
      const replace = await p.eval(`(()=>{const s=document.querySelector('.outline-section[data-section="s3"] select[data-bind="draftReplace"]');const o=[...s.options].find(x=>x.value!==s.value);return {section:s.dataset.section,paragraph:s.dataset.paragraph,old:s.dataset.old,value:o?.value};})()`);
      await p.setSelect(`select[data-bind="draftReplace"][data-section="${replace.section}"][data-paragraph="${replace.paragraph}"][data-old="${replace.old}"]`, replace.value);
      check(await wait(`window.fgm.getDraft().outline.sections.flatMap(s=>s.paragraphs).some(p=>p.id===${JSON.stringify(replace.paragraph)} && p.docs.includes(${JSON.stringify(replace.value)}))`, 5000), "换文献只能选择有已核实摘录的纳入文献");
      check((await p.text("#draftEstimate")).includes("1000 至 2000 字") && await p.eval("!document.querySelector('[data-act=\"draftWrite\"]').disabled"), "删段后预计篇幅随段数减少且仍可写");
      await p.shot(`${name}-B03-outline.png`);
      const outlineCalls = (await p.eval("window.fgm.modelCalls()")).filter(x => x.phase === "outline").length;
      await setPhase("draft", "error"); await p.click('[data-act="draftWrite"]'); check(await wait("window.fgm.getDraft().phase === 'draft-failed'", 15000), "写初稿失败有提示且提纲保留");
      check((await p.text("#draftError")).includes("重试") && (await draft()).outline !== null && (await p.eval("window.fgm.modelCalls()")).filter(x => x.phase === "outline").length === outlineCalls, "失败重试前没有重复成功提纲");
      const failedOutline = JSON.stringify((await draft()).outline), failedCalls = (await p.eval("window.fgm.modelCalls()")).length;
      await clearKey(); await nav(7);
      check(await p.eval("document.querySelector('[data-act=\"draftRetry\"]').disabled") && (await p.text("#draftError")).includes("先回到设置那一步填好 Key"), "写作失败清 Key：重试禁用并显示 ER42 原句");
      check((await p.eval("window.fgm.modelCalls()")).length === failedCalls && JSON.stringify((await draft()).outline) === failedOutline && (await draft()).phase === "draft-failed", "写作失败清 Key：核心请求不增，失败状态和提纲均保留");
      await p.shot(`${name}-B03-no-key-retry.png`);
      await restoreKey(); await nav(7);
      check(await p.eval("!document.querySelector('[data-act=\"draftRetry\"]').disabled") && JSON.stringify((await draft()).outline) === failedOutline, "恢复 Key 后重试可点，失败结果和提纲保留");
      await setPhase("draft", ""); await p.click('[data-act="draftRetry"]'); check(await wait("window.fgm.getDraft().phase === 'done'", 15000), "写初稿重试成功且不重复提纲");
      d = await draft(); outline = d.outline;
      check(d.draft.sections.length === 3 && d.draft.sections[0].paragraphs.every(x => x.id !== "s1-p2") && d.draft.unverifiedCount === 0, "初稿三段且不含已删除段，正常场景无未核实");
      let valid = true;
      for (const [i, s] of d.draft.sections.entries()) {
        if (s.paragraphs.flatMap(x => x.sentences).filter(x => x.citation).length < 3) valid = false;
        for (const [j, para] of s.paragraphs.entries()) {
          const n = Array.from(para.sentences.map(x => x.text).join("")).length, allowed = new Set(outline.sections[i].paragraphs[j].docs);
          if (n < 200 || n > 400) valid = false;
          for (const sentence of para.sentences) if (!sentence.citation || !allowed.has(sentence.citation.doc) || !sentence.citation.quote || !sentence.citation.page) valid = false;
        }
      }
      check(valid, "每段 200—400 字、每部分至少三处双编号、每段只用允许文献且页码存在");
      check((await p.text("#draftResult")).includes("AI 生成草稿，仅供参考，须经作者核实与改写") && (await p.text("#draftResult")).includes("初稿能否用于提交，以所在学校的规定为准") && (await p.text("#draftResult")).includes("模拟接口"), "AI 固定提醒、学校规定和模拟标识齐全");
      check((await p.text("#draftUsage")).includes("实际用量") && (await p.text("#draftUsage")).includes("费用：") && (await p.text("#draftUsage")).includes("出提纲约") && (await p.text("#draftUsage")).includes("写初稿约"), "写完后显示实际用量、费用和两阶段用时");
      const citationButtons = await p.eval("[...document.querySelectorAll('#draftResult .citation')].map(x=>({q:x.textContent,docId:x.dataset.id,page:Number(x.dataset.page),quote:x.dataset.quote}))");
      let readerOk = true;
      for (const b of citationButtons.slice(0, 10)) {
        await p.jsClick(`#draftResult .citation[data-id="${b.docId}"][data-page="${b.page}"]`);
        readerOk = readerOk && await wait(`window.fgm.getState().reader.fileId===${JSON.stringify(b.docId)} && window.fgm.getState().reader.page===${b.page} && window.fgm.getState().reader.quote===${JSON.stringify(b.quote)} && window.fgm.getState().reader.highlights>0`, 15000);
      }
      check(citationButtons.length >= 10 && readerOk, "抽十处初稿双编号均回对应证据页并标亮", citationButtons.length);
      await p.shotRect("#draftResult", `${name}-B03-draft.png`);
      check(await idbDraftDone(), "提纲和初稿已写入 IndexedDB");
      const before = dialogEvents.length, reloading = cdp.send("Page.reload", { ignoreCache: true });
      const t0 = Date.now(); while (dialogEvents.length === before && Date.now() - t0 < 5000) await sleep(100);
      if (dialogEvents.length > before) await cdp.send("Page.handleJavaScriptDialog", { accept: true }); await Promise.race([reloading, sleep(10000)]);
      await p.waitForReady(); check(await wait("window.fgm.getDraft().phase === 'done'", 15000) && (await draft()).outline !== null, "原生刷新后提纲和初稿完整恢复");
    });

    await scenario("S07-B04", "AC17/18/29/41/65/69/73", "总报告末尾初稿、单独 DOCX/MD、改选确认及重算清除", async () => {
      const report = await actualDownloads(() => p.click('[data-act="exportReport"]'), "report-with-draft"), reportMd = mdOf(report), reportDoc = docOf(report);
      check(reportMd.includes("七、开题初稿") && reportDoc.text.includes("七、开题初稿") && reportDoc.text.indexOf("六、证据表") < reportDoc.text.indexOf("七、开题初稿"), "总报告实际含初稿且位于证据表之后");
      check(reportMd.includes("AI 生成草稿，仅供参考，须经作者核实与改写") && reportDoc.text.includes("初稿能否用于提交，以所在学校的规定为准"), "总报告保留 AI 与学校固定提醒");
      const only = await actualDownloads(() => p.click('[data-act="exportDraft"]'), "draft-only"), onlyMd = mdOf(only), onlyDoc = docOf(only);
      check(onlyMd.includes("开题初稿") && onlyDoc.text.includes("开题初稿") && !onlyDoc.text.includes("主题概览") && !onlyDoc.text.includes("研究缺口清单") && !onlyDoc.text.includes("证据表"), "单独初稿真实 DOCX/MD 只含初稿");
      check(onlyMd.includes("AI 生成草稿") && onlyDoc.text.includes("初稿能否用于提交"), "单独初稿保留固定提醒");
      await nav(6); const candidates = (await analysis()).topicList, currentDraft = await draft(), second = candidates.find(x => x.id !== currentDraft.topicId);
      if (second) {
        await p.jsClick(`#step6 [data-act="pickTopic"][data-id="${second.id}"]`); check(await p.eval("document.querySelector('#modal').classList.contains('on')") && (await p.text("#modalBox")).includes("已有的提纲和初稿将被清除"), "已有初稿改选先弹确认");
        await p.click('#modalBox [data-mact="0"]'); check((await draft()).draft !== null, "改选取消后原提纲初稿不变");
        await p.jsClick(`#step6 [data-act="pickTopic"][data-id="${second.id}"]`); await p.click('#modalBox [data-mact="1"]'); check(await wait(`window.fgm.getDraft().topicId === ${JSON.stringify(second.id)} && window.fgm.getDraft().phase === 'outline-ready' && window.fgm.getDraft().draft === null`, 15000), "确定改选后清旧内容并为新选题出提纲");
      } else check(false, "存在第二候选以实际改选");
      await nav(4); const beforeCalls = await p.eval("window.fgm.modelCalls()"), beforeCards = await p.eval("Object.fromEntries(window.fgm.getState().files.map(f=>[f.id,window.fgm.card(f.id)]))");
      await p.type("#directionIn", "独立测试改变方向以验证 P42"); await p.click('[data-act="analysisConfirm"]');
      check(await p.eval("document.querySelector('#modal').classList.contains('on')") && (await p.text("#modalBox")).includes("已有的提纲和初稿将被清除，重新生成要再花一次费用。确定吗？"), "已有提纲/初稿回确认重算先显示 P42 原句");
      await p.click('#modalBox [data-mact="0"]'); check((await draft()).outline !== null, "重算取消后提纲内容不变");
      await p.click('[data-act="analysisConfirm"]'); await p.click('#modalBox [data-mact="1"]');
      check(await wait("window.fgm.getDraft().phase === 'idle' && window.fgm.getDraft().outline === null && window.fgm.getState().step === 5", 10000), "确定后才清提纲初稿并进入重算");
      check(await wait("window.fgm.getAnalysis().phase === 'done'", 30000), "重算完成"); const afterCalls = (await p.eval("window.fgm.modelCalls()")).slice(beforeCalls.length);
      check(afterCalls.length === 2 && afterCalls[0].phase === "gap" && afterCalls[1].phase === "topic", "重算只新增 gap/topic，无卡片或写作重发", afterCalls);
      const afterCards = await p.eval("Object.fromEntries(window.fgm.getState().files.map(f=>[f.id,window.fgm.card(f.id)]))"); check(JSON.stringify(beforeCards) === JSON.stringify(afterCards), "既有卡片 JSON 完全不变");
    });

    await scenario("S07-B05", "AC14/18/29/64/69/73", "Q 不匹配四句未核实、顶部原句、正文与两种导出均保留", async () => {
      await nav(6); await p.jsClick('#step6 [data-act="pickTopic"]'); check(await wait("window.fgm.getDraft().phase === 'outline-ready'", 15000), "重新选题得到提纲");
      await setPhase("draft", "draft-unverified"); await p.click('[data-act="draftWrite"]'); check(await wait("window.fgm.getDraft().phase === 'done'", 15000), "四句 Q 不匹配不触发整篇重写，初稿仍生成");
      const d = await draft(), invalid = d.draft.sections.flatMap(s => s.paragraphs).flatMap(x => x.sentences).filter(x => !x.verified);
      check(d.draft.unverifiedCount === 4 && invalid.length === 4 && invalid.every(x => x.text && x.citation === null), "四句原句保留、引用被去掉并标未核实");
      check((await p.text("#topMsg")).includes("有 4 句没有找到出处，请逐句核对") && await p.eval("document.querySelectorAll('#draftResult .st.bad').length") === 4, "顶部显示「有 4 句没有找到出处，请逐句核对」且四处可见");
      await p.shotRect("#draftResult", `${name}-B05-unverified.png`);
      const report = await actualDownloads(() => p.click('[data-act="exportReport"]'), "report-unverified"), only = await actualDownloads(() => p.click('[data-act="exportDraft"]'), "draft-unverified");
      check(mdOf(report).includes("【未核实】") && docOf(report).text.includes("【未核实】") && mdOf(only).includes("【未核实】") && docOf(only).text.includes("【未核实】"), "总报告和单独初稿的 DOCX/MD 都保留未核实");
      const markdownCitations = /\\\[Q\d+\\\]/.test(mdOf(only)), docxCitations = /\[Q\d+\]/.test(docOf(only).text);
      check(markdownCitations && docxCitations, "有效引用的 Q+文献编号仍保留在导出", { markdownCitations, docxCitations });
    });

    }

    if (name === "chrome" && (args["only-real"] || args["real-openalex"] !== "0")) await scenario("S07-R01", "AC04/28（真实 OpenAlex）", "真实浏览器跨域小流量检索；DeepSeek 仅假 fetch", async () => {
      if (p) await browser.closePage(p); await open(server.url);
      const networkBefore = p.requests.length;
      await p.eval(`(() => {
        window.__realOpenAlex = {calls: [], deepseekFake: 0};
        const nativeFetch = window.fetch.bind(window);
        window.fetch = async (input, init = {}) => {
          const url = typeof input === 'string' ? input : input.url, origin = new URL(url).origin;
          if (origin === 'https://api.deepseek.com') {
            window.__realOpenAlex.deepseekFake++;
            return new Response(JSON.stringify({choices:[{message:{content:'收到'}}],usage:{prompt_tokens:1,completion_tokens:1},model:'deepseek-flash'}),{status:200,headers:{'Content-Type':'application/json'}});
          }
          const response = await nativeFetch(input, init);
          if (origin === 'https://api.openalex.org') {
            const rec = {requestUrl: url, requestMethod: init.method || 'GET', requestHeaders: init.headers || {}, status: response.status, ok: response.ok, responseType: response.type, responseUrl: response.url, raw: null};
            try { rec.raw = await response.clone().json(); } catch (e) { rec.rawError = String(e); }
            window.__realOpenAlex.calls.push(rec);
          }
          return response;
        };
      })()`);
      await p.type("#keyIn", FAKE_KEY); await p.jsClick('[data-act="test"]'); check(await wait("window.fgm.getState().tested === true", 10000), "DeepSeek 连接由明确假 fetch 完成");
      await nav(2); await p.type("#searchQuery", "artificial intelligence employment"); await p.click('[data-act="searchOpenAlex"]');
      const finished = await wait("['done','empty','failed'].includes(window.fgm.getSearch().status)", 60000), searchState = await p.eval("window.fgm.getSearch()"), real = await p.eval("window.__realOpenAlex");
      check(finished && real.calls.length === 1, "从浏览器上下文实际发起一次 OpenAlex 跨域请求");
      const call = real.calls[0], actualResults = call?.raw?.results || [];
      fs.writeFileSync(path.join(OUT, "real-openalex-response.json"), JSON.stringify(call || { error: searchState.error }, null, 2));
      fs.writeFileSync(path.join(OUT, "real-openalex-summary.json"), JSON.stringify({ query: searchState.query, status: searchState.status, error: searchState.error, normalized: searchState.results, rawCount: actualResults.length,
        rawFields: actualResults.map(x => ({ id: x.id, title: x.title || x.display_name, publication_year: x.publication_year, authors: (x.authorships || []).map(a => a.author?.display_name), source: x.primary_location?.source?.display_name || x.host_venue?.display_name, doi: x.doi, landing: x.primary_location?.landing_page_url, hasInvertedAbstract: !!x.abstract_inverted_index })),
        http: call ? { status: call.status, ok: call.ok, responseType: call.responseType, responseUrl: call.responseUrl } : null, deepseekFakeResponses: real.deepseekFake }, null, 2));
      check(call?.status === 200 && call?.responseType === "cors" && actualResults.length >= 10 && searchState.results.length >= 10, "真实响应成功、CORS 生效且原始/解析结果均不少于 10", { status: call?.status, type: call?.responseType, raw: actualResults.length, parsed: searchState.results.length, error: searchState.error });
      check(actualResults.length <= 25 && searchState.results.length <= 25 && actualResults.some(x => x.title || x.display_name) && actualResults.some(x => x.abstract_inverted_index), "真实结果字段与摘要按实际响应记录，最多 25 条", { raw: actualResults.length, withAbstract: actualResults.filter(x => x.abstract_inverted_index).length });
      const headersText = JSON.stringify(call?.requestHeaders || {}), urlText = call?.requestUrl || "";
      check(!headersText.toLowerCase().includes("authorization") && !headersText.includes(FAKE_KEY) && !urlText.includes(FAKE_KEY), "真实 OpenAlex 请求头/URL 无模型 Key");
      check(p.requests.slice(networkBefore).every(r => !r.url.startsWith("https://api.deepseek.com")) && real.deepseekFake >= 1, "没有任何真实 DeepSeek 网络请求，设置响应全部是假的");
      check(p.requests.slice(networkBefore).filter(r => r.url.startsWith("https://api.openalex.org")).every(r => r.url.startsWith("https://api.openalex.org/works?")), "只调用 works 检索，不下载全文或打开外链");
      await p.shotRect("#onlineSearch", `${name}-R01-real-openalex.png`);
    });
  } catch (e) {
    log("RUNNER-ERROR " + (e?.stack || e)); if (current && !results.includes(current)) check(false, "浏览器驱动完成", String(e));
  } finally {
    consoleErrors.push(...pages.flatMap(x => x.errors()));
    const summary = { browser: name, product: browser.product, ranAt: new Date().toISOString(), pass: results.filter(x => x.ok).length, fail: results.filter(x => !x.ok).length,
      checksPass: results.flatMap(x => x.checks).filter(x => x.ok).length, checksFail: results.flatMap(x => x.checks).filter(x => !x.ok).length, consoleErrors: consoleErrors.length, downloads, cases: results };
    fs.writeFileSync(path.join(OUT, `${name}-browser-results.json`), JSON.stringify(summary, null, 2)); fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n");
    fs.writeFileSync(path.join(OUT, `${name}-console.txt`), consoleErrors.join("\n") + (consoleErrors.length ? "\n" : "（没有控制台错误和警告）\n"));
    fs.writeFileSync(path.join(OUT, `${name}-network.txt`), [...new Set(pages.flatMap(x => x.requests.map(r => r.url)))].join("\n") + "\n");
    for (const page of pages) { try { await browser.closePage(page); } catch {} } try { cdp?.close(); } catch {} await browser.close(); server.stop();
    log(`SUMMARY cases PASS=${summary.pass} FAIL=${summary.fail}; checks PASS=${summary.checksPass} FAIL=${summary.checksFail}; console=${summary.consoleErrors}`); fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n");
  }
  return JSON.parse(fs.readFileSync(path.join(OUT, `${name}-browser-results.json`), "utf8"));
}
const all = []; for (const name of browsers) all.push(await runBrowser(name));
fs.writeFileSync(path.join(OUT, "browser-summary.json"), JSON.stringify({ ranAt: new Date().toISOString(), browsers: all.map(x => ({ browser: x.browser, product: x.product, pass: x.pass, fail: x.fail, checksPass: x.checksPass, checksFail: x.checksFail, consoleErrors: x.consoleErrors })) }, null, 2));
process.exitCode = all.some(x => x.fail || x.consoleErrors) ? 1 : 0;
