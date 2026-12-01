/* 入口：启动顺序照原型（打开网页就在第 1 步，不用安装、不用登录）。
   ① 看网址带不带 ?mock=1；② 打开本机存储，按 P14 方案一决定上一次的清单接着用还是清除；
   ③ 看是不是后开的窗口（ER43）；④ 画页面；⑤ 心跳：窗口锁每 2 秒、P14 的时间每 60 秒；关页面时记「已关闭」。
   只加载本仓库 web/vendor/ 里的 pdf.js，不加载任何第三方脚本；路径都是相对的。 */

import { createState, TAB_HEARTBEAT_MS, HEARTBEAT_MS, READONLY_MSG } from "./ui/state.js";
import { createFrame } from "./ui/frame.js";
import { createIntake } from "./ui/files.js";
import { renderSettings, initSettings } from "./ui/settings.js";
import { renderUpload, initUpload } from "./ui/upload.js";
import { renderPlaceholder } from "./ui/placeholder.js";
import { createReader } from "./ui/reader.js";
import { parseMock, testConnection } from "./ui/mock.js";

/* 网页内部的版本号，跟着开发步的版本走（开发计划第 5 节的分步）。规则：写成 "step<开发步号>-v<主>.<次>"，
   取页面里已经做出来的最高一个开发步和它的版本号；一个开发步升了版本，这里跟着改。只在 ?mock=1 时显示（window.fgm.version），
   普通模式的使用者看不到。改这个数不算改页面，不用单独留快照，跟着同一个开发步的改动一起记。
   现在：第 1 步 v0.3、第 3 步 v0.1（第一段：要点卡片的核心逻辑，页面还没有接），所以写 step3-v0.1。 */
export const APP_VERSION = "step3-v0.1";

async function main() {
  const mock = parseMock(location.search);
  const navType = performance.getEntriesByType("navigation")[0]?.type || "navigate";
  const ctx = await createState({ mock, navType });
  const frame = createFrame(ctx);
  Object.assign(ctx, { frame, mockTest: testConnection });
  ctx.reader = createReader(ctx);
  ctx.intake = createIntake(ctx);
  ctx.onChange = () => frame.renderAll();
  frame.setStepRenderer(n => (n === 1 ? renderSettings(ctx) : n === 2 ? renderUpload(ctx) : renderPlaceholder(ctx, n)));
  initSettings(ctx);
  initUpload(ctx);

  /* 测试条（只有 ?mock=1 才有） */
  $("mockStorage")?.addEventListener("change", e => { ctx.simulateStorageFull = e.target.checked; });
  $("mockReset")?.addEventListener("click", () => {
    frame.confirmBox("会清空这次的清单和已读出的文字。Key 保留。确定吗？", "清空", async () => {
      ctx.reader.close();
      $("drawer").classList.remove("on");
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
