/* 入口：启动顺序照原型（打开网页就在第 1 步，不用安装、不用登录）。
   ① 看网址带不带 ?mock=1；② 打开本机存储，按 P14 方案一决定上一次的清单接着用还是清除；
   ③ 看是不是后开的窗口（ER43）；④ 接上第 3 步的处理流程（恢复处理状态；被刷新打断的接着做）；⑤ 画页面；
   ⑥ 心跳：窗口锁每 2 秒、P14 的时间每 60 秒；关页面时记「已关闭」。
   只加载本仓库 web/vendor/ 里的 pdf.js，不加载任何第三方脚本；路径都是相对的。 */

import { createState, TAB_HEARTBEAT_MS, HEARTBEAT_MS, READONLY_MSG } from "./ui/state.js";
import { createFrame } from "./ui/frame.js";
import { createIntake } from "./ui/files.js";
import { renderSettings, initSettings } from "./ui/settings.js";
import { renderUpload, initUpload } from "./ui/upload.js";
import { renderPlaceholder } from "./ui/placeholder.js";
import { createReader } from "./ui/reader.js";
import { parseMock, testConnection, initMockBar, parseMockNumbers, mockConfigFromSearch } from "./ui/mock.js";
import { createProcessScreen } from "./ui/process-screen.js";
import { createPipeline, storeAdapter } from "./core/process.js";
import { createMockCardModel } from "./core/mock-cards.js";
import { createModel } from "./core/model.js";
import { isSelectable, defaultTextModel, priceTableFor, isPeakTime } from "./core/vendors.js";

/* 网页内部的版本号，跟着开发步的版本走（开发计划第 5 节的分步）。规则：写成 "step<开发步号>-v<主>.<次>"，
   取页面里已经做出来的最高一个开发步和它的版本号；一个开发步升了版本，这里跟着改。只在 ?mock=1 时显示（window.fgm.version），
   普通模式的使用者看不到。改这个数不算改页面，不用单独留快照，跟着同一个开发步的改动一起记。
   现在：第 1 步 v0.3、第 3 步 v0.2（第二段：界面和接线），所以写 step3-v0.2（第 2 步 v0.1 的开发步号比 3 小，不改这里）。 */
export const APP_VERSION = "step3-v0.2";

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
  const pipeline = createPipeline({
    model: cardModel,
    getDoc: id => ctx.loadDoc(id),
    store: storeAdapter(ctx.store),
    concurrency: numbers.concurrency ?? undefined,
    retryDelaysMs: numbers.retryDelaySec != null ? [numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000, numbers.retryDelaySec * 1000] : undefined,
    timeoutMs: numbers.timeoutSec != null ? numbers.timeoutSec * 1000 : undefined,
    prices: mock ? undefined : () => priceTableFor(ctx.settings.vendor, currentTextModel(), { peak: isPeakTime(ctx.settings.vendor) }),
  });
  ctx.reader = createReader(ctx);
  ctx.intake = createIntake(ctx);
  ctx.process = createProcessScreen(ctx, { pipeline, model: cardModel });
  /* 有改动：先把清单和 pipeline 对上（勾选的进 pipeline、取消勾选的标成已剔除），再重画 */
  ctx.onChange = () => { ctx.process.syncFiles(); frame.renderAll(); };
  frame.setStepRenderer(n => (n === 1 ? renderSettings(ctx) : n === 2 ? renderUpload(ctx) : n === 3 ? ctx.process.render() : renderPlaceholder(ctx, n)));
  initSettings(ctx);
  initUpload(ctx);
  initMockBar(ctx);
  /* 恢复上一次的处理状态、卡片、用量；被刷新打断的接着做（4.4「刷新或中断」） */
  await ctx.process.init();

  /* 测试条（只有 ?mock=1 才有） */
  $("mockStorage")?.addEventListener("change", e => { ctx.simulateStorageFull = e.target.checked; });
  $("mockReset")?.addEventListener("click", () => {
    frame.confirmBox("会清空这次的清单、已读出的文字和处理出来的要点卡片。Key 保留。确定吗？", "清空", async () => {
      ctx.reader.close();
      $("drawer").classList.remove("on");
      ctx.process.reset();
      await ctx.resetSession();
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
        dead: frame.dead, foot: frame.footState(),
      };
    },
    /* 第 3 步：处理进度、每篇的状态、卡片、用量、模拟接口发了几次请求 */
    getRun: () => ctx.process.snapshot(),
    card: id => pipeline.card(id),
    mock: { scenarios: ctx.mockScenarios, numbers },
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
