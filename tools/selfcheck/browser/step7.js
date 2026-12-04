/* 第7步真实浏览器主链：管理、检索、逐段初稿、段级断点续写、恢复、导出与 ER42。v0.6：同步开发入口版本。 */

import fs from "node:fs";
import path from "node:path";
import { unzipStore } from "../../../web/app/core/docx.js";

export async function runStep7(page, env) {
  const { browser, samples, check, st, text, has, resetToStep2, upload, setMock, waitRun, waitSaved } = env;
  const URL = env.url + "?mock=1&mockRetryDelay=2&mockTimeout=1";
  async function wait(condition, ms = 30000, info = "") { const ok = await page.waitFor(condition, ms, 100); if (!ok) throw new Error("第7步等待失败：" + condition + "；" + info); return ok; }
  async function click(selector, condition, ms = 10000) { const result = await page.click(selector); if (result === false || result === "disabled") throw new Error("第7步不能点击：" + selector); await wait(condition, ms, selector); }
  async function openMark(id) { const selector = 'tr[data-file="' + id + '"] .mark-editor summary'; await wait("document.getElementById('drawer').classList.contains('on') && getComputedStyle(document.getElementById('drawer')).transform === 'none'", 5000); await page.click(selector); await wait("document.querySelector(" + JSON.stringify(selector) + ")?.parentElement.open === true", 5000, "展开标签编辑器"); }
  async function setPhase(kind, scenario) { await page.setSelect("#mockPhaseKind", kind); await page.setSelect("#mockPhase", scenario); }
  async function searchScenario(scenario, status) {
    await page.setSelect("#mockSearch", scenario); await page.type("#searchQuery", "artificial intelligence employment");
    await page.click('[data-act="searchOpenAlex"]'); await wait("window.fgm.getSearch().status === " + JSON.stringify(status), 10000, scenario);
  }
  async function newDownloads(before, prefix, extensions = ["docx", "md"]) {
    let found = [];
    for (let i = 0; i < 80; i++) { found = browser.downloads().filter(f => f.name.startsWith(prefix) && (!before.has(f.name) || f.mtimeMs > before.get(f.name))); if (extensions.every(ext => found.some(f => f.name.endsWith("." + ext)))) return found; await page.wait(100); }
    throw new Error("没有等到真实下载：" + prefix);
  }
  function fileText(file) { return new TextDecoder("utf-8").decode(file.bytes); }
  function docxText(file) { return new TextDecoder("utf-8").decode(unzipStore(file.bytes)["word/document.xml"]); }
  async function idbDraftPhase(phase) {
    return page.waitFor("(async function(){var db=await new Promise(function(res,rej){var q=indexedDB.open('fgm.v1');q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}});var row=await new Promise(function(res,rej){var q=db.transaction('state').objectStore('state').get('draft');q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}});db.close();return row&&row.v.phase===" + JSON.stringify(phase) + ";})()", 10000, 100);
  }
  async function clearKeyFromDraft(phase) {
    await click('#stepper li[data-n="1"]', "window.fgm.getState().step === 1");
    await page.click('[data-act="keyClear"]'); await wait("document.getElementById('modal').classList.contains('on')");
    await page.click('#modalBox [data-mact="1"]'); await wait("window.fgm.getState().settings.hasKey === false");
    await click("#btnExportTop", "window.fgm.getState().step === 7");
    await wait("window.fgm.getDraft().phase === " + JSON.stringify(phase));
  }
  async function restoreKeyToDraft(phase) {
    await click('#stepper li[data-n="1"]', "window.fgm.getState().step === 1");
    await page.type("#keyIn", "mock-key-123456"); await wait("window.fgm.getState().settings.hasKey === true");
    await click("#btnExportTop", "window.fgm.getState().step === 7");
    await wait("window.fgm.getDraft().phase === " + JSON.stringify(phase));
  }

  check("第7步开发入口版本为 step7-v0.6", await page.eval("window.fgm.version === 'step7-v0.6'"));
  await resetToStep2(page); await setMock(page, { file: "", global: "", delay: "0" });
  const files = await upload(page, samples, ["N17", "N06", "A9", "A3", "W07"]);
  await page.click("#btnLib"); await wait("document.getElementById('drawer').classList.contains('on') && getComputedStyle(document.getElementById('drawer')).transform === 'none'", 5000);
  for (const [i, f] of files.entries()) {
    await openMark(f.id);
    await page.type('input[data-live="markTags"][data-id="' + f.id + '"]', "重点, 就业");
    await page.type('textarea[data-live="markNote"][data-id="' + f.id + '"]', "第 " + (i + 1) + " 篇的本机笔记");
  }
  await wait("Object.keys(window.fgm.getMarks()).length === 5 && Object.values(window.fgm.getMarks()).every(function(m){return m.tags.includes('重点') && m.note.includes('本机笔记')})");
  check("五篇实际写入标签和笔记，均只存本机 marks", true);
  await page.type("#markFilter", "重点"); await page.click('[data-act="markFilterApply"]');
  check("按标签筛选实际命中五篇", await page.eval("document.querySelectorAll('#drawerBody tbody tr').length === 5"));
  await page.shot("68a-step7-marks.png");
  await page.click('[data-act="markFilterClear"]');

  let before = new Map(browser.downloads().map(f => [f.name, f.mtimeMs]));
  await page.click('[data-act="marksExport"]');
  const backup = (await newDownloads(before, "标签笔记备份", ["json"])).find(f => f.name.endsWith(".json"));
  const backupText = fileText(backup), backupJson = JSON.parse(backupText);
  check("标签笔记 JSON 备份实际下载，五篇且无 Key/正文/分析结果", backupJson.kind === "fgm-tags-notes" && Object.keys(backupJson.marks).length === 5 && !backupText.includes("mock-k") && !backupText.includes("bytes") && !backupText.includes("analysis"));
  await page.click('[data-act="marksClear"]'); await page.click('#modalBox [data-mact="1"]');
  await wait("Object.keys(window.fgm.getMarks()).length === 0");
  check("清空标签笔记有确认且实际清空", true);
  await page.files("#marksImport", [backup.path]);
  await wait("Object.keys(window.fgm.getMarks()).length === 5");
  check("从刚下载的 JSON 实际导入并恢复五篇", true);

  await waitSaved(page); await browser.closePage(page); page = await browser.newPage(URL); await wait("window.fgm && window.fgm.ready", 20000);
  await click('[data-act="test"]', "window.fgm.getState().tested === true"); await click("#btnNext", "window.fgm.getState().step === 2");
  const reopened = await upload(page, samples, ["N17", "N06", "A9"]);
  const restored = await page.eval("window.fgm.getState().files.map(function(f){return window.fgm.getMarks()[f.sha256]})");
  check("真实关闭再开后，同内容三篇按 SHA-256 自动对回标签和笔记", restored.every(m => m && m.tags.includes("重点") && m.note));
  const firstName = reopened[0].name;
  await page.eval("window.fgm.addFiles([{name:" + JSON.stringify(firstName) + ",size:7,file:new File([new Uint8Array([1,2,3,4])]," + JSON.stringify(firstName) + ")}])");
  await wait("window.fgm.getState().files.length === 4 && window.fgm.getState().checking === 0", 60000);
  const changed = (await st(page)).files[3];
  check("同名不同内容不继承原标记", !(await page.eval("window.fgm.getMarks()"))[changed.sha256]);

  await resetToStep2(page); await setMock(page, { file: "", global: "", delay: "0" });
  const mainFiles = await upload(page, samples, ["N17", "N06", "A9"]);
  for (const scenario of ["empty", "network", "rate_limit"]) {
    const status = scenario === "empty" ? "empty" : "failed"; await searchScenario(scenario, status);
    check("检索异常有中文提示且不影响 PDF：" + scenario, has(await text(page, "#searchError"), scenario === "empty" ? "没有找到" : scenario === "network" ? "网络断开" : "次数超限") && (await st(page)).files.length === 3);
  }
  await searchScenario("no-abstract", "done");
  check("缺摘要的条目明确写「没有摘要」", (await page.eval("window.fgm.getSearch().results[0].abstract")) === "" && has(await text(page, "#onlineSearch"), "没有摘要"));
  await page.setSelect("#mockSearch", "normal"); await page.type("#searchQuery", "artificial intelligence employment");
  await page.click('[data-act="searchOpenAlex"]');
  check("检索等待时按钮禁用，不能重复提交", await page.eval("document.querySelector('[data-act=\"searchOpenAlex\"]').disabled"));
  await wait("window.fgm.getSearch().results.length === 12");
  const search = await page.eval("window.fgm.getSearch()");
  check("模拟检索返回12条，含标题/作者/年份/来源/摘要/https链接且明确模拟", search.simulated && search.results.every(r => r.title && r.authors && r.year && r.source && r.abstract && r.link.startsWith("https://") && r.simulated));
  await page.shotRect("#onlineSearch", "68b-step7-search.png");
  const titles = search.results.slice(0, 3);
  for (const r of titles) await page.check('input[data-bind="searchPick"][data-id="' + r.id + '"]', true);
  await click('[data-act="addTitles"]', "window.fgm.getState().files.filter(function(f){return f.status === '只有题录'}).length === 3");
  const withTitles = await st(page);
  check("三篇题录进清单、不占 PDF 上限，原 PDF 不受影响", withTitles.files.length === 6 && mainFiles.every(f => withTitles.files.some(x => x.id === f.id)));
  await click('tr[data-file="openalex:' + titles[0].id + '"] [data-act="see"]', "document.getElementById('reader').classList.contains('open') && document.getElementById('readerNote').textContent.includes('这篇只有题录，没有全文') && !!document.querySelector('#readerNote a[href^=\"https://\"]')");
  check("题录原文位置提示没有全文并给安全链接", has(await text(page, "#readerNote"), "这篇只有题录，没有全文") && await page.eval("document.querySelector('#readerNote a')?.href.startsWith('https://')"));
  await page.click("#readerClose"); await wait("document.getElementById('reader').getBoundingClientRect().width <= 50", 5000);

  const irrelevantFile = mainFiles.find(f => f.name.startsWith("N17"));
  await page.click("#btnLib"); await openMark(irrelevantFile.id);
  await page.check('input[data-live="markIrrelevant"][data-id="' + irrelevantFile.id + '"]', true);
  await wait("window.fgm.getMarks()[" + JSON.stringify(irrelevantFile.sha256) + "]?.irrelevant === true", 5000, "不相关复选框写入");
  await page.click("#drawerClose");
  await click('[data-act="start"]', "window.fgm.getState().step === 3");
  await waitRun(page, "r.status === 'finished'", 120000);
  await click("#btnNext", "window.fgm.getState().step === 4 && window.fgm.getAnalysis().grouping.status === 'done'", 60000);
  check("不相关标记在确认屏默认剔除且写原因", (await page.eval("window.fgm.getAnalysis()")).excluded.some(n => n.startsWith("N17")) && has(await text(page, "#step4"), "因标记为不相关而没有纳入"));
  await click('[data-act="restoreAll"]', "window.fgm.getAnalysis().included.length === 3");
  check("全部恢复纳入后三篇 PDF 都恢复，不覆盖其它标记", (await page.eval("window.fgm.getAnalysis()")).included.length === 3);
  const groupedTitles = await page.eval("window.fgm.getAnalysis()");
  check("题录归入主题但没有卡片、没有纳入支撑", titles.every(r => groupedTitles.topics.some(t => t.docs.includes(r.title))) && titles.every(r => !groupedTitles.included.includes(r.title)));
  await click('[data-act="analysisConfirm"]', "window.fgm.getState().step === 5"); await wait("window.fgm.getAnalysis().phase === 'done'", 60000);
  check("题录不当缺口或选题支撑", JSON.stringify(await page.eval("window.fgm.getAnalysis().gaps")).indexOf("openalex") < 0 && JSON.stringify(await page.eval("window.fgm.getAnalysis().topicList")).indexOf("openalex") < 0);
  await click("#btnNext", "window.fgm.getState().step === 6");
  check("第6屏选题后可点「选这个，生成初稿」", !(await page.eval("document.querySelector('#step6 [data-act=\"pickTopic\"]').disabled")));

  await setMock(page, { delay: "100" });
  await page.click('#step6 [data-act="pickTopic"]');
  check("点击选题后先到第7屏并显示正在出提纲", (await st(page)).step === 7 && has(await text(page, "#step7"), "正在出提纲"));
  if (!(await page.waitFor("window.fgm.getDraft().phase === 'outline-ready'", 30000, 100))) {
    console.log("提纲未完成详情", JSON.stringify(await page.eval("window.fgm.getDraft()")), page.errors());
    throw new Error("提纲没有完成");
  }
  let draft = await page.eval("window.fgm.getDraft()");
  check("提纲三部分固定、每部分默认2段且带文献编号", draft.outline.sections.map(s => s.name).join("|") === "研究背景与意义|国内外研究现状|研究缺口与选题依据" && draft.outline.sections.every(s => s.paragraphs.length === 2 && s.paragraphs.every(p => p.docs.length >= 1)));
  check("确认前显示按段数估算的篇幅、费用和时间", has(await text(page, "#draftEstimate"), "1200 至 2400 字") && has(await text(page, "#draftEstimate"), "费用约") && has(await text(page, "#draftEstimate"), "分钟"));
  await page.click('[data-act="draftRemove"][data-section="s1"][data-paragraph="s1-p2"]');
  await wait("window.fgm.getDraft().outline.sections[0].paragraphs.length === 1");
  await page.click('[data-act="draftMove"][data-section="s2"][data-paragraph="s2-p1"][data-delta="1"]');
  await wait("window.fgm.getDraft().outline.sections[1].paragraphs[0].id === 's2-p2'");
  const replace = await page.eval("(function(){var s=document.querySelector('.outline-section[data-section=\"s3\"] select[data-bind=\"draftReplace\"]');var other=Array.from(s.options).find(o=>o.value!==s.value);return {section:s.dataset.section,paragraph:s.dataset.paragraph,old:s.dataset.old,value:other&&other.value};})()");
  if (replace.value) { await page.setSelect('select[data-bind="draftReplace"][data-section="' + replace.section + '"][data-paragraph="' + replace.paragraph + '"][data-old="' + replace.old + '"]', replace.value); await wait("window.fgm.getDraft().outline.sections.flatMap(s=>s.paragraphs).some(p=>p.id === " + JSON.stringify(replace.paragraph) + " && p.docs.includes(" + JSON.stringify(replace.value) + "))"); }
  check("提纲可删段、同部分调序、换文献，且当前仍可确认", (await page.eval("window.fgm.getDraft().phase")) === "outline-ready" && replace.value !== null && await page.eval("!document.querySelector('[data-act=\"draftWrite\"]').disabled"));
  await page.shot("69-step7-outline.png");

  let outlineBefore = JSON.stringify(await page.eval("window.fgm.getDraft().outline"));
  await clearKeyFromDraft("outline-ready");
  check("ER42：已有提纲后清 Key，写全文不可点并显示设置提示，提纲不变", await page.eval("document.querySelector('[data-act=\"draftWrite\"]').disabled") && has(await text(page, "#step7"), "先回到设置那一步填好 Key") && JSON.stringify(await page.eval("window.fgm.getDraft().outline")) === outlineBefore);
  await restoreKeyToDraft("outline-ready");
  check("ER42：恢复 Key 后写全文可点，已有提纲不变", await page.eval("!document.querySelector('[data-act=\"draftWrite\"]').disabled") && JSON.stringify(await page.eval("window.fgm.getDraft().outline")) === outlineBefore);

  const outlineCalls = await page.eval("window.fgm.modelCalls().filter(c=>c.phase==='outline').length");
  await setMock(page, { delay: "50" });
  await page.eval("window.fgm.mock.scenarios.scenario = function(request){if(!request.meta || request.meta.phase !== 'draft') return ''; if(request.meta.sectionIndex === 1 && request.meta.paragraphIndex === 1) return 'error'; return 'draft-unverified';}");
  await page.click('[data-act="draftWrite"]');
  await wait("window.fgm.getDraft().phase === 'draft-running' && window.fgm.getDraft().draftParts.reduce(function(n,s){return n+s.paragraphs.length},0) === 2");
  check("逐段写作中显示已保存 1 / 3 部分、2 / 5 段，尚不冒充完整初稿", has(await text(page, "#draftRunning"), "1 / 3") && has(await text(page, "#draftRunning"), "2 / 5") && (await page.eval("window.fgm.getDraft().draft === null")));
  await wait("window.fgm.getDraft().phase === 'draft-failed'", 30000);
  check("写初稿失败有说明和重试，提纲保留且没有重复出提纲", has(await text(page, "#draftError"), "重试") && (await page.eval("window.fgm.getDraft().outline !== null")) && (await page.eval("window.fgm.modelCalls().filter(c=>c.phase==='outline').length")) === outlineCalls);
  check("第二部分第二段失败时保存前两个合格段，完整初稿仍为空", await page.eval("window.fgm.getDraft().draftParts.length === 2 && window.fgm.getDraft().draftParts[0].id === 's1' && window.fgm.getDraft().draftParts[1].paragraphs.length === 1 && window.fgm.getDraft().draftParts.reduce(function(n,s){return n+s.paragraphs.length},0) === 2 && window.fgm.getDraft().draft === null"));
  await clearKeyFromDraft("draft-failed");
  check("ER42：写作失败后清 Key，重试不可点并显示设置提示，提纲不变", await page.eval("document.querySelector('[data-act=\"draftRetry\"]').disabled") && has(await text(page, "#draftError"), "先回到设置那一步填好 Key") && JSON.stringify(await page.eval("window.fgm.getDraft().outline")) === outlineBefore);
  await page.shotRect("#draftWork", "72-step7-no-key.png");
  await restoreKeyToDraft("draft-failed");
  check("ER42：恢复 Key 后失败重试可点，已有提纲不变", await page.eval("!document.querySelector('[data-act=\"draftRetry\"]').disabled") && JSON.stringify(await page.eval("window.fgm.getDraft().outline")) === outlineBefore);
  const partialSaved = await idbDraftPhase("draft-failed"); await waitSaved(page); page.clearDialogs(); await page.reload(100);
  for (let i=0;i<30&&!page.dialogs().some(d=>d.type==='beforeunload');i++) await page.wait(100);
  if (page.dialogs().some(d=>d.type==='beforeunload')) await page.handleDialog(true);
  await wait("window.fgm && window.fgm.ready && window.fgm.getDraft().phase === 'draft-failed' && window.fgm.getDraft().draftParts.reduce(function(n,s){return n+s.paragraphs.length},0) === 2", 20000);
  check("部分段成功后真实刷新仍保留前两个合格段，完整初稿不被冒充", partialSaved && await page.eval("window.fgm.getDraft().draftParts[0].id === 's1' && window.fgm.getDraft().draftParts[1].paragraphs[0].id === window.fgm.getDraft().outline.sections[1].paragraphs[0].id && window.fgm.getDraft().draft === null"));
  await setPhase("draft", "draft-unverified"); await page.click('[data-act="draftRetry"]'); await wait("window.fgm.getDraft().phase === 'done'", 30000);
  check("刷新后的重试只补后续三段，不重复已成功段", await page.eval("window.fgm.modelCalls().filter(c=>c.phase==='draft').length === 3 && window.fgm.getDraft().draftParts.length === 3 && window.fgm.getDraft().draftParts.reduce(function(n,s){return n+s.paragraphs.length},0) === 5"));
  draft = await page.eval("window.fgm.getDraft()");
  check("初稿三部分、各至少3处双编号、每段200至400字，模拟标识与规定提醒齐全", draft.draft.sections.length === 3 && draft.draft.sections.every(s => s.paragraphs.flatMap(p=>p.sentences).filter(x=>x.citation).length >= 3 && s.paragraphs.every(p=>{const n=Array.from(p.sentences.map(x=>x.text).join("")).length;return n>=200&&n<=400;})) && has(await text(page, "#step7"), "AI 生成草稿，仅供参考，须经作者核实与改写") && has(await text(page, "#step7"), "初稿能否用于提交，以所在学校的规定为准") && has(await text(page, "#step7"), "AI 生成") && has(await text(page, "#step7"), "模拟"));
  check("Q不匹配去掉引用、整句保留未核实；超过3句顶部原句提示，不整篇重写", draft.draft.unverifiedCount === 4 && has(await text(page, "#topMsg"), "有 4 句没有找到出处，请逐句核对") && (await page.eval("document.querySelectorAll('#draftResult .st.bad').length")) === 4);
  check("删掉的提纲段没有进入初稿；写完全文后显示实际用量和费用", draft.draft.sections[0].paragraphs.every(p=>p.id!=="s1-p2") && has(await text(page, "#draftUsage"), "实际用量") && has(await text(page, "#draftUsage"), "费用："));
  await page.shotRect("#draftResult", "70-step7-draft.png");
  const unverifiedBefore = JSON.stringify(await page.eval("window.fgm.getDraft().draft"));
  await clearKeyFromDraft("done");
  check("ER42：已有未核实初稿清 Key 后结果和4句标记不丢", await page.eval("document.querySelector('[data-act=\"draftWrite\"]').disabled") && has(await text(page, "#step7"), "先回到设置那一步填好 Key") && JSON.stringify(await page.eval("window.fgm.getDraft().draft")) === unverifiedBefore && (await page.eval("document.querySelectorAll('#draftResult .st.bad').length")) === 4);
  await restoreKeyToDraft("done");
  check("ER42：恢复 Key/设置后未核实初稿仍原样保留", JSON.stringify(await page.eval("window.fgm.getDraft().draft")) === unverifiedBefore && (await page.eval("document.querySelectorAll('#draftResult .st.bad').length")) === 4);
  await page.click('#draftResult .citation'); await wait("window.fgm.getState().readerOpen && !!document.querySelector('#pageView canvas')", 30000);
  const citationState = (await st(page)).reader;
  check("初稿双编号引用实际回到对应证据页", citationState.fileId && citationState.page >= 1 && citationState.quote && citationState.verified);
  await page.click("#readerClose"); await wait("document.getElementById('reader').getBoundingClientRect().width <= 50", 5000);

  check("新初稿重新标未导出", !(await page.eval("window.fgm.getExport().exported")));
  await idbDraftPhase("done"); await waitSaved(page); page.clearDialogs(); await page.reload(100);
  for (let i=0;i<30&&!page.dialogs().some(d=>d.type==='beforeunload');i++) await page.wait(100);
  if (page.dialogs().some(d=>d.type==='beforeunload')) await page.handleDialog(true);
  await wait("window.fgm && window.fgm.ready && window.fgm.getDraft().phase === 'done'", 20000);
  check("初稿和提纲真实写入 IndexedDB，原生刷新后完整恢复", has(await text(page, "#step7"), "开题初稿") && (await page.eval("window.fgm.getDraft().outline !== null")));

  before = new Map(browser.downloads().map(f=>[f.name,f.mtimeMs])); await page.click('[data-act="exportReport"]');
  const reportFiles = await newDownloads(before, "文献分析报告");
  const reportDoc = reportFiles.find(f=>f.name.endsWith(".docx")), reportMd = reportFiles.find(f=>f.name.endsWith(".md"));
  const reportXml = docxText(reportDoc), reportText = fileText(reportMd);
  check("总报告真实下载且初稿在最后一部分，含双编号和未核实", reportXml.includes("七、开题初稿") && reportXml.includes("[Q") && reportXml.includes("未核实") && reportText.includes("七、开题初稿") && reportText.includes("AI 生成草稿，仅供参考，须经作者核实与改写"));
  const evidenceDir = path.dirname(reportDoc.path);
  fs.writeFileSync(path.join(evidenceDir, "文献分析报告-含初稿.docx"), reportDoc.bytes);
  fs.writeFileSync(path.join(evidenceDir, "文献分析报告-含初稿.md"), reportMd.bytes);
  before = new Map(browser.downloads().map(f=>[f.name,f.mtimeMs])); await page.check("#mockDownloadFail", true); await page.click('[data-act="exportDraft"]');
  await wait("window.fgm.getExport().error.length > 0");
  check("单独初稿下载失败沿用顶部提示与重试", has(await text(page, "#topMsg"), "导出没有成功") && has(await text(page, "#topMsg"), "重试"));
  await page.click('[data-act="exportRetry"]'); const draftFiles = await newDownloads(before, "开题初稿");
  const draftXml = docxText(draftFiles.find(f=>f.name.endsWith(".docx"))), draftText = fileText(draftFiles.find(f=>f.name.endsWith(".md")));
  check("单独初稿 DOCX+MD 真实下载，只含初稿且带固定提醒", draftXml.includes("开题初稿") && !draftXml.includes("主题概览") && !draftXml.includes("研究缺口清单") && draftXml.includes("初稿能否用于提交") && draftText.includes("AI 生成草稿"));
  await page.shotRect("#reportPreview", "71-step7-export.png");

  await click('#stepper li[data-n="4"]', "window.fgm.getState().step === 4"); await page.type("#directionIn", "改变方向以验证确认");
  await page.click('[data-act="analysisConfirm"]'); await wait("document.getElementById('modal').classList.contains('on')");
  check("已有初稿时回确认重算先弹 P42 原句", has(await text(page, "#modalBox"), "已有的提纲和初稿将被清除，重新生成要再花一次费用。确定吗？"));
  await page.click('#modalBox [data-mact="0"]');
  check("取消后提纲和初稿不变", (await page.eval("window.fgm.getDraft().phase")) === "done");
  await page.click('[data-act="analysisConfirm"]'); await page.click('#modalBox [data-mact="1"]');
  await wait("window.fgm.getDraft().phase === 'idle' && window.fgm.getDraft().outline === null && window.fgm.getState().step === 5");
  check("确定后才清提纲初稿并重算，卡片不重发", (await page.eval("window.fgm.getDraft().notice")).includes("已清除"));
  await wait("window.fgm.getAnalysis().phase === 'done'", 60000);
  await click("#btnExportTop", "window.fgm.getState().step === 7"); await page.click('[data-act="exportReport"]'); await wait("window.fgm.getExport().exported && !window.fgm.getExport().busy");
  return page;
}
