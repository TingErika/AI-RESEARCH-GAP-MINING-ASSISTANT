/* 入口（v0.12，第 7 步）：本地基础、分析、文献管理、检索题录、提纲初稿与导出。
   ① 看网址带不带 ?mock=1；② 打开本机存储，按 P14 方案一决定上一次的清单接着用还是清除；
   ③ 看是不是后开的窗口（ER43）；④ 接上第 3 步的处理流程（恢复处理状态；被刷新打断的接着做）；
   ④b 接上归类、缺口、选题的流程（core/analysis.js）：出过卡片的文献交给它，第 4、5、6 屏按它的状态画；⑤ 画页面；
   ⑥ 心跳：窗口锁每 2 秒、P14 的时间每 60 秒；关页面时记「已关闭」。
   只加载本仓库 web/vendor/ 里的 pdf.js，不加载任何第三方脚本；路径都是相对的。 */

import { createState, TAB_HEARTBEAT_MS, HEARTBEAT_MS, READONLY_MSG } from "./ui/state.js";
import { createFrame } from "./ui/frame.js";
import { createIntake } from "./ui/files.js";
import { renderSettings, initSettings } from "./ui/settings.js";
import { renderUpload, initUpload, uploadEstimate } from "./ui/upload.js";
import { renderPlaceholder } from "./ui/placeholder.js";
import { createReader } from "./ui/reader.js";
import { parseMock, testConnection, initMockBar, parseMockNumbers, mockConfigFromSearch } from "./ui/mock.js";
import { createProcessScreen } from "./ui/process-screen.js";
import { createConfirmScreen } from "./ui/confirm-screen.js";
import { createGapsScreen } from "./ui/gaps-screen.js";
import { createTopicsScreen } from "./ui/topics-screen.js";
import { createAnalysis } from "./core/analysis.js";
import { openEvidence } from "./ui/analysis-view.js";
import { createPipeline, storeAdapter, RUN_STATUS } from "./core/process.js";
import { PROC } from "./core/process-util.js";
import { READ_STATUS } from "./core/pdf-text.js";
import { createMockCardModel } from "./core/mock-cards.js";
import { MOCK_PRICES } from "./core/pricing.js";
import { createModel } from "./core/model.js";
import { isSelectable, defaultTextModel, visionModelOf, priceTableFor, isPeakTime } from "./core/vendors.js";
import { createPdfPageRenderer } from "./core/ocr-browser.js";
import { StorageFullError } from "./core/store.js";
import { createExportCenter, browserDownload } from "./core/export.js";
import { createExportScreen } from "./ui/export-screen.js";
import { NOT_FOUND } from "./core/card-parse.js";
import { createDraft } from "./core/draft.js";
import { createMockOpenAlexFetch } from "./core/mock-openalex.js";
import { createDraftScreen } from "./ui/draft-screen.js";
import { createMarksController } from "./ui/marks.js";
import { createSearchScreen } from "./ui/search-screen.js";

/* 网页内部的版本号，跟着开发步的版本走（开发计划第 5 节的分步）。规则：写成 "step<开发步号>-v<主>.<次>"，
   取页面里已经做出来的最高一个开发步和它的版本号；一个开发步升了版本，这里跟着改。只在 ?mock=1 时显示（window.fgm.version），
   普通模式的使用者看不到。改这个数不算改页面，不用单独留快照，跟着同一个开发步的改动一起记。
   现在：第 7 步 v0.1（文献管理、OpenAlex 题录、提纲、初稿与完整导出）。 */
export const APP_VERSION = "step7-v0.1";

async function main() {
  const mock = parseMock(location.search);
  const navType = performance.getEntriesByType("navigation")[0]?.type || "navigate";
  const ctx = await createState({ mock, navType });
  const frame = createFrame(ctx);
  Object.assign(ctx, { frame, mockTest: testConnection });

  /* 第 3 步的处理流程（core/process.js）接到页面上。
     ?mock=1：模型用要点卡片专用的模拟接口，场景从网址（mockScenario、mockFile、mockDelay）和测试条来，改了立刻生效；
     重新请求的间隔、单次超时、同时处理几篇只在网址上设（mockRetryDelay、mockTimeout、mockConcurrency，秒 / 秒 / 篇）。
     真实模式（v0.4，第 2 步）：首版厂商是 DeepSeek 官方（core/vendors.js）。第一次打开、还没有选过厂商时默认选它和默认的文字模型；
     模型接口按厂商配置发真实请求（core/model.js 的 createVendorModel），Key 和模型每次请求时从设置里取，所以停止以后改了 Key 或模型不用重建。
     费用按 vendors.js 的单价表算，算的时候才看现在是不是高峰时段（04 的 P11 的提示是第 5 步的事，这里只算钱）。 */
  const numbers = mock ? parseMockNumbers(location.search) : {};
  ctx.mockNumbers = numbers;
  ctx.mockScenarios = mock ? mockConfigFromSearch(location.search) : null;
  if (!mock && !isSelectable(ctx.settings.vendor)) await ctx.setSettings({ vendor: "deepseek", model: defaultTextModel("deepseek") });
  const currentTextModel = () => ctx.settings.model || defaultTextModel(ctx.settings.vendor);
  const cardModel = mock
    ? createMockCardModel(ctx.mockScenarios)
    : createModel({ provider: ctx.settings.vendor, apiKey: () => ctx.settings.key, model: currentTextModel });
  const pageRenderer = createPdfPageRenderer();
  const processStore = storeAdapter(ctx.store);
  if (processStore) for (const key of ["saveRun", "saveUsage", "saveCard"]) {
    const save = processStore[key];
    processStore[key] = async (...args) => { if (ctx.simulateStorageFull) throw new StorageFullError(new Error("模拟：存储空间不够")); return save(...args); };
  }
  const pipeline = createPipeline({
    model: cardModel,
    getDoc: id => ctx.loadDoc(id),
    ocr: pageRenderer,
    store: processStore,
    onStorageFull: () => { ctx.S.storageFull = true; frame.renderTop(); },
    concurrency: numbers.concurrency ?? undefined,
    retryDelaysMs: numbers.retryDelaySec != null ? [numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000] : undefined,
    timeoutMs: numbers.timeoutSec != null ? numbers.timeoutSec * 1000 : undefined,
    prices: mock ? undefined : () => priceTableFor(ctx.settings.vendor, currentTextModel(), { peak: isPeakTime(ctx.settings.vendor) }),
    visionPrices: mock ? undefined : () => priceTableFor(ctx.settings.vendor, visionModelOf(ctx.settings.vendor), { peak: isPeakTime(ctx.settings.vendor) }),
  });
  ctx.reader = createReader(ctx);
  ctx.intake = createIntake(ctx);
  ctx.process = createProcessScreen(ctx, { pipeline, model: cardModel });
  let draftFlow = null;
  /* 归类、缺口、选题。模型接口和重新请求的参数和第 3 步一样；结果存在本机存储的 state 仓（键 analysis），关页面时随清单一起清除。
     改确认内容前通过 hasOutline 检查提纲/初稿；已有内容时由确认屏执行 P42 原句确认，确定后才清除并重算。 */
  const analysis = createAnalysis({
    model: cardModel,
    retryDelaysMs: numbers.retryDelaySec != null ? [numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000] : undefined,
    timeoutMs: numbers.timeoutSec != null ? numbers.timeoutSec * 1000 : undefined,
    store: ctx.store ? { load: () => ctx.store.state.get("analysis"), save: v => ctx.store.state.set("analysis", v) } : null,
    prices: mock ? undefined : () => priceTableFor(ctx.settings.vendor, currentTextModel(), { peak: isPeakTime(ctx.settings.vendor) }),
    hasKey: () => mock || !!(ctx.settings.key || "").trim(),
    hasOutline: () => !!draftFlow?.hasContent(),
  });
  ctx.analysis = analysis;
  draftFlow = createDraft({
    model: cardModel, hasKey: () => mock || !!(ctx.settings.key || "").trim(),
    getTopic: id => analysis.state().topics?.find(t => t.id === id) || null,
    getQuotes: () => analysis.state().quotes || [],
    store: ctx.store ? { load: () => ctx.store.state.get("draft"), save: v => ctx.store.state.set("draft", v) } : null,
    retryDelaysMs: numbers.retryDelaySec != null ? [numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000] : undefined,
    timeoutMs: numbers.timeoutSec != null ? numbers.timeoutSec * 1000 : undefined,
    prices: mock ? MOCK_PRICES : () => priceTableFor(ctx.settings.vendor, currentTextModel(), { peak: isPeakTime(ctx.settings.vendor) }),
  });
  ctx.draftFlow = draftFlow;
  const cardEvidence = id => {
    const d = analysis.doc(id);
    return (d?.card?.items || []).filter(it => !it.notFound && it.quote && it.quote !== NOT_FOUND).map((it, i) => {
      const q = (analysis.state().quotes || []).find(x => x.docId === id && x.quote === it.quote && x.page === it.page);
      return { ...q, ...it, id: q?.id || "card-" + (i + 1), docId: id, key: d.name, verified: !!it.verified, verifyBy: it.verifyBy || "text" };
    });
  };
  ctx.evidenceList = key => {
    const st = analysis.state();
    if (key.startsWith("card:")) return cardEvidence(key.slice(5));
    if (key.startsWith("gap:")) return st.gaps?.[Number(key.slice(4))]?.quotes || [];
    if (key.startsWith("topic:")) return (st.topics || []).find(t => t.id === key.slice(6))?.quotes || [];
    if (key.startsWith("compare:")) {
      const topic = analysis.effectiveTopics().find(t => t.id === key.slice(8));
      return (topic?.docs || []).filter(id => analysis.isIncluded(id) && !analysis.doc(id)?.titleOnly).flatMap(id => cardEvidence(id).slice(0, 4));
    }
    return [];
  };
  ctx.openEvidence = (q, fileId, nav) => openEvidence(ctx, q, fileId, nav);
  ctx.confirm = createConfirmScreen(ctx, { a: analysis });
  ctx.gaps = createGapsScreen(ctx, { a: analysis });
  ctx.topicsScreen = createTopicsScreen(ctx, { a: analysis });
  ctx.model = cardModel;
  ctx.mockDownloadFail = false;
  ctx.exportCenter = createExportCenter(ctx, { a: analysis, pipeline, draftFlow, retryDelaysMs: numbers.retryDelaySec != null ? [numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000] : undefined, timeoutMs: numbers.timeoutSec != null ? numbers.timeoutSec * 1000 : undefined,
    download: async file => {
      if (ctx.mockDownloadFail) { ctx.mockDownloadFail = false; const box = $("mockDownloadFail"); if (box) box.checked = false; throw new Error("模拟：浏览器拦住了这次下载"); }
      return browserDownload(file);
    },
  });
  ctx.draftScreen = createDraftScreen(ctx, { flow: draftFlow });
  ctx.exportScreen = createExportScreen(ctx, { center: ctx.exportCenter });
  ctx.downloadMarks = async file => {
    if (ctx.mockDownloadFail) { ctx.mockDownloadFail = false; const box = $("mockDownloadFail"); if (box) box.checked = false; throw new Error("模拟：浏览器拦住了这次下载"); }
    return browserDownload(file);
  };
  ctx.marks = createMarksController(ctx);
  ctx.mockSearchScenario = "normal";
  const mockSearchFetch = mock ? createMockOpenAlexFetch({ scenario: () => ctx.mockSearchScenario, delayMs: 50 }) : null;
  ctx.searchFetch = mock ? mockSearchFetch : (...args) => globalThis.fetch(...args);
  ctx.searchScreen = createSearchScreen(ctx);
  draftFlow.on(() => frame.renderAll());
  /* 出过卡片的文献和只有题录的文献交给归类；清单、处理状态一变就同步一次 */
  const persistentIrrelevant = f => { try { return !!ctx.store?.marks.get(f.sha256 || f.sourceId || f.id).irrelevant; } catch { return false; } };
  const syncAnalysis = () => {
    if (!ctx.S.started) return;
    const list = [];
    for (const f of ctx.S.files) {
      if (f.checking) continue;
      const it = pipeline.item(f.id);
      if (it && it.proc === PROC.DONE && pipeline.card(f.id)) list.push({ id: f.id, name: f.name, card: pipeline.card(f.id), excluded: it.excluded || !f.checked, irrelevant: persistentIrrelevant(f) });
      else if (f.status === READ_STATUS.TITLE_ONLY && !it) list.push({ id: f.id, name: f.name, card: null, titleOnly: true, irrelevant: persistentIrrelevant(f) });
    }
    analysis.setDocs(list);
    /* 第 3 步处理完、还没有归类过：自动归类一次 */
    const g = pipeline.progress();
    if (g.status === RUN_STATUS.FINISHED && analysis.state().grouping.status === "idle" && list.length && analysis.includedDocs().length) analysis.group();
  };
  ctx.syncAnalysis = syncAnalysis;
  /* 有改动：先把清单和 pipeline 对上（勾选的进 pipeline、取消勾选的标成已剔除），再重画 */
  ctx.onChange = () => { ctx.process.syncFiles(); frame.renderAll(); };
  frame.setStepRenderer(n => (n === 1 ? renderSettings(ctx) : n === 2 ? renderUpload(ctx) : n === 3 ? ctx.process.render() : n === 4 ? ctx.confirm.render() : n === 5 ? ctx.gaps.render() : n === 6 ? ctx.topicsScreen.render() : n === 7 ? ctx.exportScreen.render() : renderPlaceholder(ctx, n)));
  initSettings(ctx);
  initUpload(ctx);
  initMockBar(ctx);
  /* 恢复上一次的处理状态、卡片、用量；被刷新打断的接着做（4.4「刷新或中断」） */
  await ctx.process.init();
  await analysis.load();
  await draftFlow.load();
  if (analysis.state().gaps !== null && !ctx.S.exportedAt) ctx.S.exported = false;
  syncAnalysis();
  /* 归类、缺口、选题和导出中心一有变化就重画当前屏 */
  analysis.on(e => { if (ctx.S.step >= 4 && ctx.S.step <= 7) frame.renderAll(); });

  /* 测试条（只有 ?mock=1 才有） */
  $("mockStorage")?.addEventListener("change", e => { ctx.simulateStorageFull = e.target.checked; });
  $("mockDownloadFail")?.addEventListener("change", e => { ctx.mockDownloadFail = e.target.checked; });
  $("mockSearch")?.addEventListener("change", e => { ctx.mockSearchScenario = e.target.value; });
  $("mockReset")?.addEventListener("click", () => {
    frame.confirmBox("会清空这次的清单、已读出的文字和处理出来的要点卡片。Key 保留。确定吗？", "清空", async () => {
      ctx.reader.close();
      $("drawer").classList.remove("on");
      ctx.process.reset();
      analysis.reset();
      await ctx.resetSession();
      draftFlow.reset();
      ctx.searchScreen.reset();
      frame.go(1);
      frame.toast("已清空。Key 保留。", "ok");
    });
  });

  /* 术语：点一下看一句话解释（04 的 P26） */
  document.body.addEventListener("click", e => {
    const t = e.target.closest(".term");
    if (!t) return;
    e.preventDefault();
    frame.toast(t.dataset.term + "：" + (t.title || ""), "");
  });

  /* P43：只调用浏览器原生 beforeunload，不用自定义弹窗冒充。 */
  window.addEventListener("beforeunload", e => { if (ctx.exportCenter.shouldWarn()) { e.preventDefault(); e.returnValue = ""; } });
  /* 关页面：没写完的改动立刻写一次，记「已关闭」（P14 方案一），清掉自己的窗口锁（ER43） */
  window.addEventListener("pagehide", () => { ctx.flush(); ctx.markClosed(); ctx.tabRelease(); });
  /* 心跳 */
  ctx.heartbeat();
  ctx.tabHeartbeat();
  setInterval(() => ctx.tabHeartbeat(), TAB_HEARTBEAT_MS);
  setInterval(() => ctx.heartbeat(), HEARTBEAT_MS);

  frame.renderAll();
  if (ctx.S.readOnly) frame.toast(READONLY_MSG, "err", 9000);

  /* 给自测和后面步骤用的入口 */
  window.fgm = {
    version: APP_VERSION, mock, ready: true,
    getState() {
      const S = ctx.S;
      return {
        step: S.step, maxStep: S.maxStep, tested: S.tested, testRes: S.testRes, started: S.started,
        readOnly: S.readOnly, storageFull: S.storageFull, checking: ctx.checkingCount(), savePending: ctx.savePending(),
        files: S.files.map(f => ({ id: f.id, name: f.name, size: f.size, pageCount: f.pageCount, status: f.status, reason: f.reason, ocrPageCount: f.ocrPageCount, why: f.why, checked: f.checked, checking: !!f.checking, sha256: f.sha256 })),
        settings: { vendor: ctx.settings.vendor, model: ctx.settings.model, hasKey: !!(ctx.settings.key || "").trim(), keyLength: (ctx.settings.key || "").length },
        reader: ctx.reader.state, readerOpen: ctx.reader.isOpen(),
        exported: !!S.exported, exportedAt: S.exportedAt || 0,
        export: ctx.exportCenter.snapshot(),
        dead: frame.dead, foot: frame.footState(),
      };
    },
    /* 第 3 步：处理进度、每篇的状态、卡片、用量、模拟接口发了几次请求 */
    getRun: () => ctx.process.snapshot(),
    /* 第 4 至 6 步：归类、缺口、选题的状态 */
    getAnalysis: () => analysis.snapshot(),
    getDraft: () => draftFlow.snapshot(),
    getSearch: () => ctx.searchScreen.snapshot(),
    getMarks: () => ctx.marks.snapshot(),
    analysisState: () => analysis.state(),
    card: id => pipeline.card(id),
    mock: { scenarios: ctx.mockScenarios, numbers },
    getEstimate: () => uploadEstimate(ctx),
    ocrStats: () => pageRenderer.stats(),
    getExport: () => ctx.exportCenter.snapshot(),
    evidenceList: key => ctx.evidenceList(key),
    modelCalls: () => cardModel.calls.map(c => ({ phase: c.phase, kind: c.kind, docId: c.docId, name: c.name })),
    openReader: opts => ctx.reader.open(opts),
    async docText(id, page) {
      const d = await ctx.loadDoc(id);
      return d && d.pages ? (d.pages[page - 1]?.text ?? null) : null;
    },
    addFiles: list => ctx.intake.addFiles(list),
  };
}

function $(id) { return document.getElementById(id); }

main().catch(e => {
  console.error("启动出错：", e);
  const el = document.getElementById("topMsg");
  if (el) { el.className = ""; el.innerHTML = '<b>页面启动出错：</b>' + String(e?.message || e).replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c])); }
});
