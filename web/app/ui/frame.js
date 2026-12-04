/* 页面框架（v0.8）：向导、导出、文献管理、检索和初稿提示。
   布局、文字、按钮名照 05-原型/index.html。所有显示到页面上的文字都经过 escapeHtml。
   v0.4（2026-12-02，外观重做）：步骤条的编号和名字各包一层 span 给样式用（文字不变）；提示消息只是改了显示的位置（样式），行为不变。
   v0.5（第 4 步，2026-12-02）：第 4、5 屏「下一步」的规则交给归类、缺口、选题的流程定（ctx.analysis.footState）；没有接上时还是原来的几句；
   文献清单抽屉可以按主题筛选（第 5 屏的下拉框设 ctx.themeFilter）。
   v0.6（2026-12-03）：只读窗口也允许查看要点、缺口和选题的原文；上传屏回到处理的提示改成当前真实状态。 */

import { escapeHtml as esc, formatSize } from "../core/util.js";
import { browserProblem, UNSUPPORTED_BROWSER_MESSAGE } from "../core/util.js";
import { READ_STATUS } from "../core/pdf-text.js";
import { STEP_NAMES, READONLY_MSG, STORAGE_FULL_MSG } from "./state.js";

export const $ = id => document.getElementById(id);
export const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
export const escAttr = esc;

const READONLY_OK = /^(nav|lib|drawerClose|see|seeQuote|seeAnalysis|seeDoc|exportTop|exportOnly|exportReport|exportReferences|exportDraft|exportRetry|marksExport|markFilterApply|markFilterClear)$/;   /* 只能看的窗口还允许阅读和核对原文 */

export function createFrame(ctx) {
  const { S } = ctx;
  const ACT = {}, BIND = {}, LIVE = {};
  const dead = [];   /* 按到了没接动作的按钮（自测用） */
  let renderStep = () => "";

  const frame = {
    ACT, BIND, LIVE, dead,
    act(n, f) { ACT[n] = f; }, bind(n, f) { BIND[n] = f; }, live(n, f) { LIVE[n] = f; },
    setStepRenderer(fn) { renderStep = fn; },

    /* ---------- 提示消息、弹层、顶部提示条 ---------- */
    /* 提示消息：加一条、几秒后自动消失（行为不变）。v0.4 起只在样式上改到页眉下方居中显示（styles.css），不再叠在右下角盖住卡片。
       （试过「同一句只留一条」，浏览器自测按新出现的条数判断，取消） */
    toast(msg, kind, ms) {
      const t = document.createElement("div");
      t.className = "toast " + (kind || "");
      t.innerHTML = "<span>" + esc(msg) + "</span>";
      $("toasts").appendChild(t);
      setTimeout(() => { t.remove(); }, ms || (kind === "err" ? 9000 : 5000));
      return t;
    },
    topMsg(html, cls) {
      const el = $("topMsg");
      el.className = html ? (cls || "") : "hidden";
      el.innerHTML = html || "";
    },
    modal(title, html, buttons) {
      const bh = (buttons || []).map((b, i) => '<button type="button" ' + (b.primary ? 'class="primary"' : "") + ' data-mact="' + i + '">' + esc(b.label) + "</button>").join("");
      $("modalBox").innerHTML = '<div class="mh">' + esc(title) + "</div>" + html + '<div class="mf">' + bh + "</div>";
      $("modal").classList.add("on");
      $$("#modalBox [data-mact]").forEach(b => {
        b.addEventListener("click", () => {
          const bt = buttons[+b.dataset.mact];
          if (!bt || !bt.act) { frame.closeModal(); return; }
          if (bt.closeFirst === false) { if (bt.act() !== false) frame.closeModal(); }
          else { frame.closeModal(); bt.act(); }
        });
      });
    },
    closeModal() { $("modal").classList.remove("on"); },
    confirmBox(msg, okLabel, onOk, title) {
      frame.modal(title || "请确认", "<p>" + esc(msg) + "</p>", [{ label: "取消" }, { label: okLabel || "确定", primary: true, act: onOk }]);
    },

    /* ---------- 步骤条、页脚 ---------- */
    renderStepper() {
      $("stepper").innerHTML = STEP_NAMES.map((nm, i) => {
        const n = i + 1;
        let cls = n === S.step ? "cur" : (n <= S.maxStep ? "done" : "");
        const title = n <= S.maxStep ? "回到第 " + n + " 步" : "还没走到这一步";
        /* 编号和名字各包一层（样式用），文字还是「1 设置」 */
        return '<li class="' + cls + '" data-act="nav" data-n="' + n + '" title="' + title + '"><span class="n">' + n + '</span> <span class="lbl">' + esc(nm) + "</span></li>";
      }).join("");
    },
    /* 返回 [是否显示按钮, 按钮文字, 是否可点, 提示]。提示写给使用者看：还差什么能往下走（04 的 4.1），不出现「开发步」这类词 */
    footState() {
      switch (S.step) {
        case 1: return [true, "下一步", !!S.tested, S.tested ? "" : "还差：测试连接还没成功"];
        case 2: return [S.started, "回到处理", S.started, S.started ? "点「回到处理」查看处理进度和要点卡片" : "点「开始分析」进入处理"];
        /* 第 3 步：什么时候可以点「下一步」由处理流程定（4.4 的出口），见 process-screen.js */
        case 3: return ctx.process ? ctx.process.footState() : [true, "下一步", false, "还差：勾选的文献还没有处理"];
        /* 第 4、5 步：什么时候可以点「下一步」由归类、缺口、选题的流程定（4.5、4.6 的出口）；没接上时用下面的 */
        case 4:
          if (ctx.analysis && ctx.analysis.footState(4)) return ctx.analysis.footState(4);
          return [true, "下一步", false, "还差：还没有确认纳入分析的文献"];
        case 5:
          if (ctx.analysis && ctx.analysis.footState(5)) return ctx.analysis.footState(5);
          return [true, "下一步", false, "还差：候选选题还没有出来"];
        case 6: {
          const canExport = ctx.analysis?.state().phase === "done" && ctx.analysis?.state().gaps !== null;
          return [true, "直接去导出", !!canExport, canExport ? "可以不选题，直接进入导出中心" : "还差：候选选题还没有生成完"];
        }
        default: return [false, "下一步", false, "本屏可直接导出，不需要进入其它步骤"];
      }
    },
    renderFoot() {
      const f = frame.footState();
      $("btnNext").classList.toggle("hidden", !f[0]);
      $("btnNext").textContent = f[1];
      $("btnNext").disabled = !f[2];
      $("nextHint").textContent = f[3];
    },
    /* 顶部提示条：只能看的窗口、存储空间不够、浏览器存储打不开、处理时的说明（限流、网络断开、自动停止的原因，04 的 ER10、ER11） */
    renderTop() {
      if (S.readOnly) { frame.topMsg("<b>" + esc(READONLY_MSG) + "。</b> <span class=\"small\">这个窗口只能看，不能改任何东西。</span>", "amber"); return; }
      if (S.storageFull) { frame.topMsg("<b>" + esc(STORAGE_FULL_MSG) + "。</b> <span class=\"small\">已经保存的结果都还在。</span>"); return; }
      if (ctx.storageProblem) { frame.topMsg("<b>" + esc(ctx.storageProblem) + "</b>", "amber"); return; }
      const exportError = ctx.exportCenter?.topMessage();
      if (exportError) { frame.topMsg(exportError, "red"); return; }
      const draftWarning = ctx.draftFlow?.topMessage();
      if (draftWarning) { frame.topMsg("<b>" + esc(draftWarning) + "</b>", "amber"); return; }
      const run = ctx.process ? ctx.process.topMessage() : null;
      if (run) { frame.topMsg(run.html, run.cls); return; }
      frame.topMsg("");
    },
    renderBrowserNote() {
      const prob = browserProblem(navigator.userAgent, window.innerWidth);
      const b = $("browserNote");
      if (!prob) { b.classList.add("hidden"); b.innerHTML = ""; return; }
      b.innerHTML = "<b>" + esc(UNSUPPORTED_BROWSER_MESSAGE) + "。</b> <span class=\"small\">" + esc(prob.reason) + "可以继续看，但显示和操作不保证正常。</span>";
      b.classList.remove("hidden");
    },
    renderMockBar() {
      $("mockBar").classList.toggle("hidden", !ctx.mock);
    },

    /* ---------- 文献清单抽屉 ---------- */
    renderDrawer() {
      /* 第 5 屏按主题筛选：ctx.themeFilter 是主题 id（由 gaps-screen 的下拉框设），对着归类的结果筛 */
      let files = S.files;
      const tf = ctx.themeFilter && ctx.analysis ? ctx.analysis.effectiveTopics().find(t => t.id === ctx.themeFilter) : null;
      if (tf) files = files.filter(f => tf.docs.includes(f.id));
      if (ctx.markFilter && ctx.marks) files = files.filter(f => ctx.marks.matches(f, ctx.markFilter));
      $("drawerCount").textContent = files.length ? "共 " + files.length + " 篇" + (ctx.checkingCount() ? "（" + ctx.checkingCount() + " 篇还在检查）" : "") : "";
      const tools = ctx.marks ? ctx.marks.toolbar() : "";
      if (!files.length) { $("drawerBody").innerHTML = tools + '<p class="muted">清单是空的，或当前标签筛选没有匹配的文献。</p>'; return; }
      $("drawerBody").innerHTML = tools + '<table><thead><tr><th>文件名</th><th>读取状态</th><th>大小</th><th>页数</th><th>原文</th><th>标签与笔记</th></tr></thead><tbody>' + files.map(f => {
        const canSee = f.status === READ_STATUS.TEXT || f.status === READ_STATUS.NEED_OCR || f.status === READ_STATUS.TITLE_ONLY;
        return '<tr data-file="' + esc(f.id) + '"' + (f.checked ? "" : ' class="excluded"') + '><td class="nm-cell" title="' + esc(f.name) + '">' + esc(f.name) + "</td><td>" + stCell(f) + '</td><td class="num">' + esc(formatSize(f.size)) + '</td><td class="num">' + (f.checking ? '<span class="muted">—</span>' : f.pageCount || "—") + "</td><td>" +
          (canSee ? '<button type="button" class="tiny" data-act="see" data-id="' + esc(f.id) + '">查看</button>' : '<span class="muted small">—</span>') + "</td><td>" + (ctx.marks ? ctx.marks.row(f) : "") + "</td></tr>";
      }).join("") + "</tbody></table>";
    },

    /* ---------- 整体刷新 ---------- */
    renderAll() {
      frame.renderMockBar();
      const showExport = !!ctx.exportCenter?.available();
      $("btnExportTop").classList.toggle("hidden", !showExport);
      $("noticeBar").classList.toggle("hidden", !showExport);
      frame.renderStepper();
      for (let n = 1; n <= 7; n++) frame.renderStep(n);
      frame.renderFoot(); frame.renderTop(); frame.renderDrawer(); frame.renderBrowserNote();
      if (S.reloadMsg) {
        S.reloadMsg = false;
        if (!S.readOnly) frame.toast("页面被重新加载过，清单和已读出的文字都还在", "ok");
        ctx.save();
      }
    },
    renderStep(n) {
      const host = $("step" + n);
      host.classList.toggle("on", S.step === n);
      if (S.step !== n) { host.innerHTML = ""; return; }
      host.innerHTML = renderStep(n);
    },
    go(n) {
      if (n > S.maxStep) return;
      S.step = n;
      frame.renderStepper();
      for (let i = 1; i <= 7; i++) frame.renderStep(i);
      frame.renderFoot(); frame.renderTop();
      window.scrollTo(0, 0);
      ctx.save();
    },

    /* ---------- 事件 ---------- */
    onAct(e) {
      const b = e.target.closest("[data-act]");
      if (!b || b.disabled) return;
      const name = b.dataset.act, f = ACT[name];
      e.preventDefault();
      if (!f) { dead.push(name); console.error("按钮没有接动作：" + name); frame.toast("这个按钮还没有接上动作（" + name + "）", "err"); return; }
      if (S.readOnly && !READONLY_OK.test(name)) { frame.toast(READONLY_MSG, "err"); return; }
      f(b.dataset, b, e);
    },
    onBind(e) {
      const b = e.target.closest("[data-bind]");
      if (!b || b.disabled || !BIND[b.dataset.bind]) return;
      /* 只能看的窗口：勾选框、下拉框被点了一下，样子已经变了；按状态重画这一屏，恢复原样（ER43「不能改任何东西」） */
      if (S.readOnly) { frame.toast(READONLY_MSG, "err"); frame.renderStep(S.step); if ($("drawer").classList.contains("on")) frame.renderDrawer(); return; }
      BIND[b.dataset.bind](b.dataset, b);
    },
    onLive(e) {
      const b = e.target.closest("[data-live]");
      if (!b || b.disabled || !LIVE[b.dataset.live]) return;
      if (S.readOnly) { frame.toast(READONLY_MSG, "err"); frame.renderStep(S.step); if ($("drawer").classList.contains("on")) frame.renderDrawer(); return; }
      LIVE[b.dataset.live](b.dataset, b);
    },
  };

  frame.act("nav", ds => frame.go(+ds.n));
  frame.act("lib", () => { if ($("drawer").classList.contains("on")) $("drawer").classList.remove("on"); else { frame.renderDrawer(); $("drawer").classList.add("on"); } });
  frame.act("drawerClose", () => $("drawer").classList.remove("on"));
  frame.act("exportTop", () => ctx.exportCenter?.open());
  frame.act("exportOnly", () => ctx.exportCenter?.open());

  ["wizard", "modal", "drawer", "reader", "top", "noticeBar", "topMsg", "readerMax"].forEach(id => $(id).addEventListener("click", e => frame.onAct(e)));
  document.addEventListener("change", e => frame.onBind(e));
  document.addEventListener("input", e => frame.onLive(e));
  document.addEventListener("keydown", e => { if (e.key === "Escape") { frame.closeModal(); $("drawer").classList.remove("on"); $("readerMax").classList.remove("on"); document.body.classList.remove("reader-max"); } });
  $("btnNext").addEventListener("click", () => { const f = frame.footState(); if (!f[2]) return; S.maxStep = Math.max(S.maxStep, S.step + 1); frame.go(S.step + 1); });
  $("drawerClose").addEventListener("click", () => $("drawer").classList.remove("on"));
  $("readerClose").addEventListener("click", () => ctx.reader.close());
  $("readerMaxClose").addEventListener("click", () => { $("readerMax").classList.remove("on"); document.body.classList.remove("reader-max"); });
  $("readerStrip").addEventListener("click", () => { if (!ctx.reader.isOpen()) frame.toast("点任意一条「查看」，这里就会打开那一页", ""); });
  return frame;
}

/* 读取状态（带原因）的标签，清单、抽屉共用（04 的 P34） */
export function st(cls, txt) { return '<span class="st ' + cls + '">' + esc(txt) + "</span>"; }
export function stLabel(f) {
  if (f.checking) return st("wait", "检查中");
  switch (f.status) {
    case READ_STATUS.TEXT: return st("ok", READ_STATUS.TEXT);
    case READ_STATUS.NEED_OCR: return st("ocr", READ_STATUS.NEED_OCR);
    case READ_STATUS.TITLE_ONLY: return st("title", READ_STATUS.TITLE_ONLY);
    case READ_STATUS.LOCKED: return st("bad", READ_STATUS.LOCKED);
    case READ_STATUS.BROKEN: return st("bad", READ_STATUS.BROKEN);
    default: return st("wait", "检查中");
  }
}
export function stReason(f) {
  if (f.checking) return "";
  if (f.status === READ_STATUS.NEED_OCR) return f.reason || "";
  if (f.status === READ_STATUS.TEXT) return f.ocrPageCount ? "有 " + f.ocrPageCount + " 页需识别" : "";
  if (f.status === READ_STATUS.LOCKED || f.status === READ_STATUS.BROKEN) return f.why || "";
  return "";
}
export function stCell(f) {
  const r = stReason(f);
  return stLabel(f) + (r ? '<div class="small muted">' + esc(r) + "</div>" : "");
}
