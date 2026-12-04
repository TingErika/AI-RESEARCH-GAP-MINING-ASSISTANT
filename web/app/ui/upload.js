/* 第 2 步「上传」与联网检索（v0.6；04 的 4.3、TB104 至 TB106、TB202、TB203、TB309、TB403、TB404）。
   缺口生成以后只能查看；费用和时间按当前勾选文献的实际页数估到候选选题，缺页数或单价时如实说明。 */

import { escapeHtml as esc, formatSize } from "../core/util.js";
import { READ_STATUS } from "../core/pdf-text.js";
import { $, stCell } from "./frame.js";
import { READONLY_MSG } from "./state.js";
import { estimateWorkflow, estimateWithoutScans, estimateAdvice, ESTIMATE_ASSUMPTIONS } from "../core/estimate.js";
import { MOCK_PRICES } from "../core/pricing.js";
import { defaultTextModel, visionModelOf, priceTableFor, isPeakTime, PRICE_NOTE } from "../core/vendors.js";
import { term as glossaryTerm } from "./terms.js";

const TERMS = {
  "需识别": "这篇文献读不出文字（每一页是图片，或者读出来是乱码），要先识别成文字才能分析。",
};
function term(name) {
  return '<span class="term" data-term="' + esc(name) + '" title="' + esc(TERMS[name]) + '">' + esc(name) + '<sup>ⓘ</sup></span><span class="texp">（' + esc(TERMS[name]) + "）</span>";
}

/* 有全文、能打开的（读取状态是「能读出文字」或「需识别」），04 的 P31 */
function usable(f) { return f.checked && !f.checking && (f.status === READ_STATUS.TEXT || f.status === READ_STATUS.NEED_OCR); }

/* P32 ②、AC78：缺口生成以后，这一屏只能查看清单，不能再追加文件或改勾选；要增减纳入的文献，回步骤 4 剔除，或者把剔除的恢复 */
export const UPLOAD_LOCKED = "缺口已经生成，这里只能查看清单，不能再追加文件或改勾选。要增减纳入的文献，回「确认」剔除，或者把剔除的恢复。";

export function uploadEstimate(ctx) {
  const mock = !!ctx.mock;
  const vendor = ctx.settings.vendor, model = ctx.settings.model || defaultTextModel(vendor);
  const peak = !mock && isPeakTime(vendor);
  const textPrices = mock ? MOCK_PRICES : priceTableFor(vendor, model, { peak });
  const visionPrices = mock ? MOCK_PRICES : priceTableFor(vendor, visionModelOf(vendor), { peak });
  const options = { files: ctx.S.files, textPrices, visionPrices, concurrency: ctx.process?.pipeline?.concurrency || 3 };
  const current = estimateWorkflow(options);
  return {
    ...current,
    advice: estimateAdvice(ctx.S.files, options),
    withoutScans: estimateWithoutScans(ctx.S.files, options),
    peak, mock, model, visionModel: mock ? "模拟看图模型" : visionModelOf(vendor),
    priceNote: mock ? "估算使用 2026 年 12 月自测设定的测试用假单价，不是厂商报价，不会真实扣费，也没有厂商账单。" : "这是估算。" + PRICE_NOTE + "；分析结束后仍显示实际用量和费用，实际以厂商账单为准。",
  };
}

function estimateHtml(est) {
  let h = '<div class="box" id="estimateBox"><b>预计费用和预计用时（估算，算到候选选题出来为止）</b>';
  if (!est.ok) {
    h += '<div class="kpis"><div><b>暂时估不出来</b>预计费用</div><div><b>暂时估不出来</b>预计用时</div></div><p class="small">' + esc(est.reasons.join("；")) + '。分析结束后仍会显示实际用量和费用。</p>';
  } else {
    h += '<div class="kpis"><div><b>约 ' + est.cost.low + ' 至 ' + est.cost.high + ' 元</b>预计费用</div><div><b>约 ' + est.minutes.low + ' 至 ' + est.minutes.high + ' 分钟</b>预计用时</div></div>';
    h += '<details><summary>查看估算分项和假定</summary><table><thead><tr><th>项目</th><th class="num"> tokens（约）</th><th class="num">费用（元）</th></tr></thead><tbody>' + est.parts.map(p => '<tr><td>' + esc(p.name) + '</td><td class="num">' + p.tokens[0] + ' 至 ' + p.tokens[1] + '</td><td class="num">' + p.low + ' 至 ' + p.high + '</td></tr>').join("") + '</tbody></table>' +
      '<p class="small muted">识别速度假定每分钟 ' + ESTIMATE_ASSUMPTIONS.ocrPagesPerMinute[0] + ' 至 ' + ESTIMATE_ASSUMPTIONS.ocrPagesPerMinute[1] + ' 页；文字处理每篇 ' + ESTIMATE_ASSUMPTIONS.textSecondsPerDoc[0] + ' 至 ' + ESTIMATE_ASSUMPTIONS.textSecondsPerDoc[1] + ' 秒，同时处理 ' + est.concurrency + ' 篇。识别与文字处理并行，时间取两者较大值，再加归类、缺口和选题。速度尚未实测。</p></details>';
  }
  h += '<p class="small muted">' + esc(est.priceNote) + '</p>';
  if (est.peak) h += '<p class="small" id="peakNote"><b>现在是高价时段。</b>可以等低价时段再开始；也可以照常开始。</p>';
  return h + '</div>';
}

export function renderUpload(ctx) {
  const { S } = ctx;
  const files = S.files;
  const locked = !!(ctx.analysis && ctx.analysis.gapsGenerated && ctx.analysis.gapsGenerated());
  const chk = files.filter(f => f.checked);
  const usableList = chk.filter(usable);
  const checking = ctx.checkingCount();
  const estimate = uploadEstimate(ctx);
  const cnt = fn => chk.filter(fn).length;
  let h = '<h1>2 上传</h1><p class="lead">把要分析的 PDF 交进来，支持' + glossaryTerm("扫描版 PDF") + '。看清每个文件的情况和大概的花费，再决定分析哪些。读不出文字的文献会标为' + term("需识别") + "。</p>";
  h += locked
    ? '<div class="drop locked" id="drop"><b>只能查看清单</b><br><span class="small">' + esc(UPLOAD_LOCKED) + "</span></div>"
    : '<div class="drop" id="drop">把 PDF 拖到这里，或者 <button type="button" data-act="pick">选择 PDF 文件</button><br><span class="small">一次 20 至 60 个；非 PDF 会被拒绝；单个文件不超过 50 MB。文件只在你自己的电脑上检查，不发给任何服务器。</span></div><input type="file" id="fileIn" class="hidden" multiple accept=".pdf,application/pdf">';
  if (!files.length) h += '<p class="muted">清单是空的。</p>';
  else {
    const nBad = cnt(f => f.status === READ_STATUS.LOCKED || f.status === READ_STATUS.BROKEN);
    h += '<div class="kpis"><div><b>' + files.length + '</b>已加入</div><div><b>' + chk.length + "</b>已勾选</div><div><b>" + cnt(f => f.status === READ_STATUS.TEXT) + "</b>能读出文字</div><div><b>" + cnt(f => f.status === READ_STATUS.NEED_OCR) + "</b>需识别</div>" +
      (nBad ? "<div><b>" + nBad + "</b>带密码或已损坏</div>" : "") + (checking ? "<div><b>" + checking + "</b>检查中</div>" : "") + "</div>";
    if (checking) h += '<div class="progress" title="正在检查 ' + checking + ' 个文件"><i style="width:' + Math.round((files.length - checking) / files.length * 100) + '%"></i></div>';
    h += '<table><thead><tr><th>分析</th><th>文件名</th><th class="num">大小</th><th class="num">页数</th><th>读取状态</th></tr></thead><tbody>' + files.map(f => {
      const bad = f.status === READ_STATUS.LOCKED || f.status === READ_STATUS.BROKEN;
      const canSee = f.status === READ_STATUS.TEXT || f.status === READ_STATUS.NEED_OCR || f.status === READ_STATUS.TITLE_ONLY;
      /* 文件名显示不下时截断，鼠标放上去看全名（04 的 P4 第⑦条） */
      return '<tr' + (f.checked ? "" : ' class="excluded"') + ' data-file="' + esc(f.id) + '"><td class="center"><input type="checkbox" data-bind="chk" data-id="' + esc(f.id) + '"' + (f.checked ? " checked" : "") + (locked ? " disabled" : "") + ' aria-label="分析这篇"></td>' +
        '<td class="nm-cell" title="' + esc(f.name) + '">' + esc(f.name) + "</td>" + '<td class="num">' + formatSize(f.size) + '</td><td class="num">' + (f.checking ? '<span class="muted">—</span>' : (f.pageCount || "—")) + "</td>" +
        '<td class="reason">' + stCell(f) + (canSee ? ' <button type="button" class="tiny" data-act="see" data-id="' + esc(f.id) + '">查看原文</button>' : "") +
        (bad && !f.checking ? ' <button type="button" class="tiny" data-act="retryOpen" data-id="' + esc(f.id) + '">重试</button>' : "") + "</td></tr>";
    }).join("") + "</tbody></table>";
    const ocr = chk.filter(f => f.status === READ_STATUS.NEED_OCR);
    const part = chk.filter(f => f.status === READ_STATUS.TEXT && f.ocrPageCount > 0);
    if (ocr.length) {
      h += '<div class="box amber"><p><b>' + ocr.length + " 篇读不出文字，标为「需识别」</b>" + (ocr.some(f => f.reason === "读出来的文字是乱码") ? "（每一页都是图片，或者读出来的文字是乱码）" : "（每一页都是图片）") + "，共 " + ocr.reduce((s, f) => s + f.pageCount, 0) + " 页。";
      if (estimate.ok && estimate.withoutScans.ok) {
        const dcLow = Math.max(0, Math.round((estimate.cost.low - estimate.withoutScans.cost.low) * 100) / 100), dcHigh = Math.max(0, Math.round((estimate.cost.high - estimate.withoutScans.cost.high) * 100) / 100);
        h += "带上它们比取消勾选预计多约 " + dcLow + " 至 " + dcHigh + " 元；总预计用时由约 " + estimate.withoutScans.minutes.low + " 至 " + estimate.withoutScans.minutes.high + " 分钟变为约 " + estimate.minutes.low + " 至 " + estimate.minutes.high + " 分钟（含识别后的卡片和后续分析，均为估算）。";
      } else h += "多花的钱和时间暂时估不出来；下面写明了缺少什么。";
      h += "不想识别可以取消勾选。</p></div>";
    }
    if (part.length) h += '<p class="small">另有 ' + part.length + " 篇只有部分页读不出文字：" + part.map(f => esc(f.name.replace(/\.pdf$/i, "")) + " 有 " + f.ocrPageCount + " 页需识别").join("、") + "。这几页也计入下面的图片费用和识别时间。</p>";
    h += estimateHtml(estimate);
    if (usableList.length < 20) h += '<p class="small muted">文献少于 20 篇，缺口和选题的依据可能偏少。</p>';
    /* 「开始分析」什么时候不可点（04 的 P31、ER42）；处理停着的时候点它等于「继续处理」（改过 Key 或模型时同样先确认） */
    let hint = "", ok = false;
    const key = (ctx.settings.key || "").trim();
    const stopped = !!(ctx.process && S.started && ctx.process.pipeline.run.status === "stopped");
    if (checking) hint = "还在检查 " + checking + " 个文件";
    else if (!key) hint = "先回到设置那一步填好 Key";
    else if (!S.tested) hint = "先回到设置那一步，点「测试连接」";
    else if (usableList.length < 2) hint = "至少要有 2 篇有全文的文献才能找缺口";
    else if (stopped) { hint = "处理停着。点了就从没做完的那一篇接着做；也可以回「处理」点「继续处理」"; ok = true; }
    else if (usableList.length < 5) { hint = "文献很少，很可能找不到有 2 篇支撑的缺口，可以继续"; ok = true; }
    else { hint = "点了就开始处理勾选的文献。"; ok = true; }
    if (locked) h += '<div class="box gray" id="uploadLocked"><span class="small">' + esc(UPLOAD_LOCKED) + "</span></div>";
    else h += '<div class="box"><div class="row"><button type="button" class="primary" data-act="start"' + (ok ? "" : " disabled") + '>开始分析</button><span class="small muted">' + esc(hint) + "</span></div>" + (estimate.advice ? '<p class="small" id="costAdvice"><b>' + esc(estimate.advice) + "</b></p>" : "") + "</div>";
  }
  if (ctx.searchScreen) h += ctx.searchScreen.render();
  return h;
}

export function initUpload(ctx) {
  const { frame, S } = ctx;
  frame.act("pick", () => { if (ctx.analysis && ctx.analysis.gapsGenerated && ctx.analysis.gapsGenerated()) { frame.toast(UPLOAD_LOCKED, "warn"); return; } $("fileIn").click(); });
  frame.act("retryOpen", ds => {
    const f = ctx.fileById(ds.id);
    if (!f) return;
    if (f.status === READ_STATUS.LOCKED) {
      frame.modal("这一篇带密码", '<p class="small">「' + esc(f.name) + '」设了打开密码，读不出文字。知道密码的话填在这里再试一次；不带它继续也可以。</p><input type="password" id="retryPw" placeholder="打开密码（可留空）" style="min-width:260px">',
        [{ label: "取消" }, { label: "重试", primary: true, act: () => ctx.intake.retry(ds.id, $("retryPw").value) }]);
    } else ctx.intake.retry(ds.id, null);
  });
  frame.act("see", ds => { $("drawer").classList.remove("on"); ctx.reader.open({ fileId: ds.id, page: 1 }); });
  frame.bind("chk", (ds, el) => { const f = ctx.fileById(ds.id); if (!f) return; f.checked = el.checked; ctx.changed(); frame.renderStep(2); });
  /* 「开始分析」：交给第 3 步的处理流程（开始、或者停着时继续、或者处理新增），清单里勾选的文献由它接进 pipeline */
  frame.act("start", () => {
    if (S.readOnly) { frame.toast(READONLY_MSG, "err"); return; }
    const usableList = S.files.filter(usable);
    if (usableList.length < 2 || !(ctx.settings.key || "").trim() || !S.tested) return;
    if (ctx.process) ctx.process.startFromUpload();
    else { S.started = true; S.maxStep = Math.max(S.maxStep, 3); ctx.changed(); frame.go(3); }
  });

  /* 选择文件、拖放 */
  $("wizard").addEventListener("change", e => {
    if (e.target.id !== "fileIn") return;
    if (ctx.analysis && ctx.analysis.gapsGenerated && ctx.analysis.gapsGenerated()) { e.target.value = ""; frame.toast(UPLOAD_LOCKED, "warn"); return; }
    const fl = Array.from(e.target.files || []).map(f => ({ name: f.name, size: f.size, file: f }));
    e.target.value = "";
    if (fl.length) ctx.intake.addFiles(fl);
  });
  ["dragover", "drop"].forEach(ev => document.addEventListener(ev, e => {
    const d = e.target.closest && e.target.closest("#drop");
    if (!d) return;
    e.preventDefault();
    if (ctx.analysis && ctx.analysis.gapsGenerated && ctx.analysis.gapsGenerated()) { if (ev === "drop") frame.toast(UPLOAD_LOCKED, "warn"); return; }
    if (ev === "dragover") { d.classList.add("over"); return; }
    d.classList.remove("over");
    let fl = [];
    const items = e.dataTransfer?.items;
    if (items && items.length && items[0].webkitGetAsEntry && items[0].webkitGetAsEntry() && items[0].webkitGetAsEntry().isDirectory) fl = [{ dir: true }];
    else fl = Array.from(e.dataTransfer?.files || []).map(f => ({ name: f.name, size: f.size, file: f }));
    if (fl.length) ctx.intake.addFiles(fl);
  }, false));
  document.addEventListener("dragleave", e => { const d = document.getElementById("drop"); if (d && (e.relatedTarget == null || !d.contains(e.relatedTarget))) d.classList.remove("over"); });
}
