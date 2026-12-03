/* 第 3 步「处理」这一屏和控制（v0.6；新增 TB308 卡片证据 list/i 接线）。
   把第一段的 createPipeline 接到页面上：清单里的文件进 pipeline，pipeline 的状态画成这一屏。
   页面上有什么（4.4 的八项）：①已处理篇数和总数 ②预计剩余时间 ③哪些篇正在识别及真实页级进度
   ④每篇的要点卡片，处理完一篇显示一篇 ⑤每条摘录的核实状态和解释 ⑥出错篇目的中文说明和处理办法、「重试」
   ⑦提醒语 ⑧处理结束后的实际用量和费用。另外：「AI 生成」标识、页面顶部的说明（限流、网络断开、自动停止的原因）、
   「停止处理」「继续处理」、停止后改过 Key 或模型的确认（P2）、「处理新增的 N 篇」（P32）、「查看原文」。
   卡片、失败、等待的 HTML 在 card-view.js。
   v0.2（第 4 步）：清单或处理状态变了，通知归类那边的流程对一遍文献（ctx.syncAnalysis）。
   v0.3（2026-12-03）：finished 事件的监听器同步刷新页脚，消除流程可继续但 DOM 仍 disabled 的时间窗。
   v0.6（2026-12-04）：banner 事件同步更新顶部，避免同批请求连续改动被 60 毫秒重画合并后漏掉。 */

import { escapeHtml as esc, formatTokens, formatDuration } from "../core/util.js";
import { READ_STATUS } from "../core/pdf-text.js";
import { NO_PRICE_TEXT, costText } from "../core/pricing.js";
import { RUN_STATUS, PROC, REMINDER, RESUME_CONFIRM_MSG, LOCK_MSG, OCR_WAIT_REASON } from "../core/process-util.js";
import { cardHtml, failHtml, pendingHtml, verifyExplanation, aiTag, AI_TAG, CARD_AREA_NOTE } from "./card-view.js";
import { ocrProgress } from "../core/ocr.js";

/* 进 pipeline 的文献：有全文的（能读出文字、需识别）和打不开的（带密码、已损坏，进来了才会在这一屏按失败说明）；只有题录的不做卡片 */
const IN_PIPELINE = new Set([READ_STATUS.TEXT, READ_STATUS.NEED_OCR, READ_STATUS.LOCKED, READ_STATUS.BROKEN]);

export function createProcessScreen(ctx, { pipeline: p, model }) {
  const { S, frame } = ctx;
  let renderTimer = null;
  /* 鼠标按着的时候不重画：重画会把按钮换成一个新元素，按下和松开落在两个元素上，这一下点击就丢了（处理中每 60 毫秒重画一次）。
     松开以后等 click 事件发完（下一轮）再画 */
  let held = false;
  document.addEventListener("mousedown", () => { held = true; }, true);
  document.addEventListener("mouseup", () => { if (!held) return; held = false; if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; } setTimeout(() => { if (!held && !renderTimer) refresh(); }, 30); }, true);
  const dirty = () => { if (renderTimer || held) return; renderTimer = setTimeout(() => { renderTimer = null; refresh(); }, 60); };
  const refresh = () => { if (S.step === 3) frame.renderStep(3); frame.renderFoot(); frame.renderTop(); };
  const fileOf = it => ctx.fileById(it.id);

  /* ---------- 清单和 pipeline 对上：开始分析以后，勾选的、该处理的文献都进 pipeline；取消勾选的标成已剔除；重新解析过的更新读取状态 ---------- */
  function syncFiles() {
    if (!S.started) return;
    const list = [];
    for (const f of S.files) {
      if (f.checking) continue;
      const it = p.item(f.id);
      const candidate = IN_PIPELINE.has(f.status);
      if (!it) { if (f.checked && candidate) list.push({ id: f.id, name: f.name, pageCount: f.pageCount, status: f.status, ocrPages: f.ocrPages }); continue; }
      if (candidate) list.push({ id: f.id, name: f.name, pageCount: f.pageCount, status: f.status, ocrPages: f.ocrPages });
      if (it.excluded === !!f.checked) p.exclude(f.id, !f.checked);
    }
    if (list.length) p.enqueue(list);
    /* 第 4 步：清单变了，归类那边的文献列表也跟着对一遍 */
    if (ctx.syncAnalysis) ctx.syncAnalysis();
  }

  /* ---------- 页脚、顶部 ---------- */
  function footState() {
    if (!S.started) return [true, "下一步", false, "还差：回到「上传」点「开始分析」"];
    const g = p.progress();
    return [true, "下一步", g.canGoNext, g.nextHint];
  }
  /* 页面顶部的说明：自动停止的原因（Key 无效、余额不足）、限流（ER10）、网络断开（ER11） */
  function topMessage() {
    if (!S.started) return null;
    const g = p.progress();
    if (g.stopReason) return { html: "<b>处理已自动停止：" + esc(g.stopReason.title) + "。</b> <span class=\"small\">" + esc(g.stopReason.message) + " 处理办法：" + esc(g.stopReason.advice) + "</span>", cls: "amber" };
    if (g.banner) return { html: "<b>" + esc(g.banner) + "</b> <span class=\"small\">已完成的文献都在，不用手动重试。</span>", cls: "amber" };
    return null;
  }
  const lockInfo = () => p.canEditSettings();
  const noteSettings = () => p.noteSettings(ctx.settings);

  /* ---------- 这一屏 ---------- */
  function render() {
    let h = "<h1>3 处理</h1><p class=\"lead\">读出每篇的文字，整理成带出处的要点卡片；扫描件先识别成文字。</p>";
    if (!S.started) return h + '<div class="box gray">还没有开始分析。回到「上传」点「开始分析」。</div>';
    const g = p.progress();
    h += headHtml(g) + listHtml();
    return h;
  }

  function headHtml(g) {
    const u = p.usageReport();
    const skipped = p.items().filter(it => it.skip).length;
    let h = '<div class="kpis">' +
      '<div><b>已处理 ' + g.done + " 篇 / 共 " + g.total + " 篇</b>" + (g.failed ? "（其中 " + g.failed + " 篇失败）" : "") + (skipped ? "（" + skipped + " 篇不带它继续）" : "") + "</div>" +
      '<div><b>' + esc(g.etaText) + "</b>预计剩余时间</div>" +
      '<div><b>' + esc(g.statusText) + "</b>处理状态" + (g.stopReason ? "：" + esc(g.stopReason.title) : "") + (g.concurrency < 3 ? "（同时处理 " + g.concurrency + " 篇）" : "") + "</div></div>";
    h += '<div class="progress" style="margin-bottom:8px"><i style="width:' + (g.total ? Math.round((g.done + skipped) / g.total * 100) : 0) + '%"></i></div>';
    const ocrItems = p.items().filter(it => it.proc === PROC.OCR);
    const oldWaiting = p.items().filter(it => it.proc === PROC.WAIT && it.waitReason === OCR_WAIT_REASON);
    h += '<p class="small' + (ocrItems.length ? "" : " muted") + '" id="ocrLine"><b>正在识别的篇：</b>' + (ocrItems.length
      ? ocrItems.map(it => { const x = ocrProgress(it); return esc(nameOf(it)) + "（已处理 " + x.settled + " / " + x.total + " 页，失败 " + x.failed + " 页）"; }).join("、") + "。"
      : "没有。") + (g.ocr.total ? "识别页总进度：" + g.ocr.settled + " / " + g.ocr.total + " 页；成功 " + g.ocr.recognized + "，空白 " + g.ocr.blank + "，失败 " + g.ocr.failed + "。" : "") +
      (oldWaiting.length ? "另有 " + oldWaiting.length + " 篇因没有识别接口而等待。" : "") + "</p>";
    /* 自动停止的说明自带句号，拼以前去掉，不然会出现「。。」 */
    if (g.status === RUN_STATUS.STOPPED) h += '<div class="box amber" id="stoppedBox"><b>已停止</b>' + (g.stopReason ? "。原因：" + esc(g.stopReason.message).replace(/。$/, "") : "。已经出来的要点卡片保留") + "。点「继续处理」从没做完的那一篇接着做。</div>";
    if (g.banner) h += '<div class="box amber" id="runBanner">' + esc(g.banner) + "</div>";
    h += '<p class="small muted">' + esc(REMINDER) + "。</p>";
    h += '<div class="row" id="runCtrl">';
    if (g.status === RUN_STATUS.RUNNING) h += '<button type="button" data-act="stop">停止处理</button> <span class="small muted">点了不再发新的请求，已经发出的照常保存。</span>';
    else if (g.status === RUN_STATUS.STOPPED) h += '<button type="button" class="primary" data-act="resume"' + ((g.remaining || g.stopReason) ? "" : " disabled") + ">继续处理</button> <span class=\"small muted\">" + (g.needsConfirm ? "停止以后改过 Key 或模型，继续以前会先请你确认。" : "从没做完的那一篇接着做。") + "</span>";
    if (g.pendingNew) h += '<button type="button" data-act="processNew">处理新增的 ' + g.pendingNew + " 篇</button>";
    h += "</div>";
    if (g.status === RUN_STATUS.FINISHED) {
      const t = u.total;
      const cost = t.costYuan == null ? NO_PRICE_TEXT + "（厂商和单价表还没有定）" : costText(t.costYuan) + (u.prices ? "（" + esc(u.prices.label) + "）" : "");
      h += '<div class="box green" id="finishedBox"><b>处理结束。</b>实际用量：输入 ' + formatTokens(t.inputTokens) + "、输出 " + formatTokens(t.outputTokens) + " tokens，共 " + t.requests + " 次请求（重新请求 " + t.retries + " 次）；费用：" + cost + "；用时约 " + formatDuration(g.elapsedMs / 1000) + "。" +
        (g.failed ? " 有 " + g.failed + " 篇失败没有纳入。" : "") + (g.ocrWaiting ? " 有 " + g.ocrWaiting + " 篇需识别的在等待。" : "") + (g.pendingNew ? " 还有 " + g.pendingNew + " 篇新增的没有处理。" : "") + "</div>";
    }
    return h;
  }

  const nameOf = it => it.name.replace(/\.pdf$/i, "");

  function listHtml() {
    let h = '<div class="row"><h2 class="sub" style="margin:6px 0">要点卡片</h2>' + aiTag(AI_TAG) + '<span class="small muted">' + esc(CARD_AREA_NOTE) + "</span></div>";
    h += verifyExplanation();
    const shown = [], rest = [];
    for (const id of p.run.order) {
      const it = p.item(id);
      if (!it) continue;
      if (it.proc === PROC.DONE) shown.push(cardHtml(it, p.card(id), { fileId: id, ocrPages: it.ocrPages }));
      else if (it.proc === PROC.FAIL) shown.push(failHtml(it, { canSkip: p.canSkip(id) }));
      else if (it.proc === PROC.OCR || it.waitReason || it.proc === PROC.STOPPED) shown.push(pendingHtml(it));
      else rest.push(it);
    }
    h += shown.join("") || '<p class="muted">还没有出来要点卡片。</p>';
    if (rest.length) h += '<details id="pendingList"><summary>还没出卡片的 ' + rest.length + " 篇（等待、处理中）</summary>" + rest.map(pendingHtml).join("") + "</details>";
    return h;
  }

  /* ---------- 动作 ---------- */
  function doResume(confirm) {
    const r = p.resume({ confirm });
    if (r.needConfirm) { frame.confirmBox(RESUME_CONFIRM_MSG, "确定", () => doResume(true), "继续处理以前请确认"); return; }
    if (!r.ok) { frame.toast(r.reason || "现在不能继续", "warn"); return; }
    refresh();
  }
  /* 「重试」：带密码的先问密码、已损坏的重新读一遍（都走第 1 步的 intake.retry），再让 pipeline 只重做这一篇 */
  async function doRetry(id) {
    const it = p.item(id);
    if (!it || it.proc !== PROC.FAIL) return;
    const kind = it.fail?.kind;
    if (kind === "password") {
      frame.modal("这一篇带密码", '<p class="small">「' + esc(it.name) + '」设了打开密码，读不出文字。知道密码的话填在这里再试一次。</p><input type="password" id="retryPw" placeholder="打开密码（可留空）" style="min-width:260px">',
        [{ label: "取消" }, { label: "重试", primary: true, act: () => doRetryWith(id, $("retryPw").value) }]);
      return;
    }
    if (kind === "broken") { await ctx.intake.retry(id, null); syncFiles(); }
    p.retry(id);
    refresh();
  }
  async function doRetryWith(id, password) {
    await ctx.intake.retry(id, password);
    syncFiles();
    p.retry(id);
    refresh();
  }
  function doSee(ds) {
    const card = p.card(ds.id);
    const item = card?.items?.[+ds.i];
    if (!item) { ctx.reader.open({ fileId: ds.id, page: 1 }); return; }
    ctx.reader.open({ fileId: ds.id, page: item.page || 1, quote: item.quote, verified: item.verified, list: ds.list || "card:" + ds.id, index: Number(ds.i) });
  }
  /* 第 2 屏点「开始分析」：第一次是开始；停着的是继续（改过 Key 或模型先确认）；结束以后有新增的是处理新增 */
  function startFromUpload() {
    if (S.readOnly) return;
    S.usedVendor = ctx.settings.vendor; S.usedModel = ctx.settings.model;
    S.started = true; S.stopped = false; S.finished = false;
    S.maxStep = Math.max(S.maxStep, 3);
    syncFiles();
    const st = p.run.status;
    if (st === RUN_STATUS.STOPPED) doResume(false);
    else if (st === RUN_STATUS.FINISHED && p.pendingNew()) p.processNew();
    else if (st !== RUN_STATUS.RUNNING) p.start(ctx.settings);
    ctx.changed();
    frame.go(3);
    refresh();
  }

  frame.act("stop", () => { if (p.stop().ok) refresh(); });
  frame.act("resume", () => doResume(false));
  frame.act("retry", ds => doRetry(ds.id));
  frame.act("retryOcrPage", ds => { const r = p.retryOcrPage(ds.id, Number(ds.page)); if (!r.ok) frame.toast(r.reason, "warn"); refresh(); });
  frame.act("skip", ds => { const r = p.skip(ds.id); if (!r.ok) frame.toast(r.reason, "warn"); refresh(); });
  frame.act("processNew", () => { const r = p.processNew(); if (!r.ok) frame.toast(r.reason, "warn"); refresh(); });
  frame.act("seeQuote", ds => doSee(ds));

  /* ---------- pipeline 的事件：改了就重画；失败的、自动停止的、结束的给一句提示 ---------- */
  const evCount = {};
  p.on(e => {
    evCount[e.type] = (evCount[e.type] || 0) + 1;
    if (S.started) {
      if (e.type === "fail") frame.toast(nameOf(p.item(e.docId) || { name: "" }) + " 处理失败：" + (p.item(e.docId)?.fail?.title || "") + "，可以重试", "err");
      else if (e.type === "auto-stop") frame.toast("处理已自动停止：" + (p.run.autoStop?.title || ""), "err", 9000);
      else if (e.type === "finished") frame.toast("处理结束", "ok");
      else if (e.type === "stopped") { S.stopped = true; ctx.save(); }
      else if (e.type === "resumed") { S.stopped = false; ctx.save(); }
      else if (e.type === "finished") { S.finished = true; ctx.save(); }
    }
    if (ctx.syncAnalysis && ["finished", "settled", "done", "fail", "exclude"].includes(e.type)) ctx.syncAnalysis();
    if (e.type === "finished") frame.renderFoot();
    if (e.type === "banner") frame.renderTop();
    dirty();
  });

  /* ---------- 页面打开（或刷新）以后：恢复处理状态和卡片；被刷新打断的接着做（4.4「刷新或中断」、P14） ---------- */
  async function init() {
    const r = await p.load();
    syncFiles();
    if (S.started && r.restored && r.status === RUN_STATUS.STOPPED && (r.interrupted || p.run.interrupted) && !r.needsConfirm) {
      const x = p.resume();
      if (x.ok) frame.toast("页面被重新加载过，接着处理没做完的文献", "ok");
    }
    return r;
  }

  /* 自测用：这一屏的状态一览 */
  function snapshot() {
    const g = p.progress(), u = p.usageReport();
    return {
      ...g,
      items: p.items().map(it => ({ id: it.id, name: it.name, proc: it.proc, procText: g.procText[it.id], retries: it.retries, attempts: it.attempts, requestAttempts: it.requestAttempts, skip: it.skip, excluded: it.excluded, waitReason: it.waitReason, needsOcr: it.needsOcr, verifiedCount: it.verifiedCount, segments: it.segments, translationError: it.translationError, ocrPages: it.ocrPages, pageCount: it.pageCount, ocr: it.ocr ? structuredClone(it.ocr) : null, ocrProgress: ocrProgress(it), fail: it.fail ? { kind: it.fail.kind, title: it.fail.title, message: it.fail.message, advice: it.fail.advice, retryable: it.fail.retryable } : null })),
      cards: Object.fromEntries(Object.entries(p.cards()).map(([id, c]) => [id, { items: c.items, verifiedCount: c.verifiedCount, tooFewEvidence: c.tooFewEvidence, evidenceNote: c.evidenceNote }])),
      usage: { total: u.total, priceText: u.priceText },
      requests: model ? model.calls.length : 0,
      canSkip: Object.fromEntries(p.items().map(it => [it.id, p.canSkip(it.id)])),
      events: { ...evCount },
    };
  }

  return { render, init, syncFiles, footState, topMessage, lockInfo, noteSettings, startFromUpload, refresh, snapshot, reset: () => { p.reset(); if (model) model.calls.length = 0; }, pipeline: p };
}
