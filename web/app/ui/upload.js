/* 第 2 步「上传」这一屏（04 的 4.3、TB104、TB105、TB106，TB118 里「带密码」「文件损坏」两种说明）。
   v0.3（第 4 步，2026-12-02）：缺口生成以后这一屏只能查看清单，不能再追加文件或改勾选（P32 ②、AC78）。
   预计费用和预计用时要等厂商和单价表定了才能估（第 5 步 TB203），这一段只显示「暂时估不出来」，不编数字。 */

import { escapeHtml as esc, formatSize } from "../core/util.js";
import { READ_STATUS } from "../core/pdf-text.js";
import { $, stCell } from "./frame.js";
import { READONLY_MSG } from "./state.js";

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

export function renderUpload(ctx) {
  const { S } = ctx;
  const files = S.files;
  const locked = !!(ctx.analysis && ctx.analysis.gapsGenerated && ctx.analysis.gapsGenerated());
  const chk = files.filter(f => f.checked);
  const usableList = chk.filter(usable);
  const checking = ctx.checkingCount();
  const cnt = fn => chk.filter(fn).length;
  let h = '<h1>2 上传</h1><p class="lead">把要分析的 PDF 交进来，看清每个文件的情况和大概的花费，再决定分析哪些。读不出文字的文献会标为' + term("需识别") + "。</p>";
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
      const canSee = f.status === READ_STATUS.TEXT || f.status === READ_STATUS.NEED_OCR;
      /* 文件名显示不下时截断，鼠标放上去看全名（04 的 P4 第⑦条） */
      return '<tr' + (f.checked ? "" : ' class="excluded"') + ' data-file="' + esc(f.id) + '"><td class="center"><input type="checkbox" data-bind="chk" data-id="' + esc(f.id) + '"' + (f.checked ? " checked" : "") + (locked ? " disabled" : "") + ' aria-label="分析这篇"></td>' +
        '<td class="nm-cell" title="' + esc(f.name) + '">' + esc(f.name) + "</td>" + '<td class="num">' + formatSize(f.size) + '</td><td class="num">' + (f.checking ? '<span class="muted">—</span>' : (f.pageCount || "—")) + "</td>" +
        '<td class="reason">' + stCell(f) + (canSee ? ' <button type="button" class="tiny" data-act="see" data-id="' + esc(f.id) + '">查看原文</button>' : "") +
        (bad && !f.checking ? ' <button type="button" class="tiny" data-act="retryOpen" data-id="' + esc(f.id) + '">重试</button>' : "") + "</td></tr>";
    }).join("") + "</tbody></table>";
    /* 需识别：只写原因；多花的钱和时间是第 5 步的内容，这一段不编数字 */
    const ocr = chk.filter(f => f.status === READ_STATUS.NEED_OCR);
    const part = chk.filter(f => f.status === READ_STATUS.TEXT && f.ocrPageCount > 0);
    if (ocr.length) h += '<div class="box amber"><p><b>' + ocr.length + " 篇读不出文字，标为「需识别」</b>" + (ocr.some(f => f.reason === "读出来的文字是乱码") ? "（每一页都是图片，或者读出来的文字是乱码）" : "（每一页都是图片）") + "，共 " + ocr.reduce((s, f) => s + f.pageCount, 0) + " 页。识别这些页要多花的钱和时间，这一版还没有算；不想识别可以取消勾选。</p></div>";
    if (part.length) h += '<p class="small">另有 ' + part.length + " 篇只有部分页读不出文字：" + part.map(f => esc(f.name.replace(/\.pdf$/i, "")) + " 有 " + f.ocrPageCount + " 页需识别").join("、") + "。这几页也要识别。</p>";
    h += '<div class="box"><b>预计费用和预计用时</b><div class="kpis"><div><b>暂时估不出来</b>预计费用（算到候选选题出来为止）</div><div><b>暂时估不出来</b>预计用时</div></div><p class="small muted">厂商和单价表还没有定，现在估不出来；算出来以后显示成一个范围。分析结束后仍会显示实际用量和费用。</p></div>';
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
    else h += '<div class="box"><div class="row"><button type="button" class="primary" data-act="start"' + (ok ? "" : " disabled") + '>开始分析</button><span class="small muted">' + esc(hint) + "</span></div></div>";
  }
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
