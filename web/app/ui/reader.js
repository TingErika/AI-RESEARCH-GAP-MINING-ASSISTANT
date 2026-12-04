/* 原文栏（v0.5；04 的 4.9、TB115、TB201、TB205、TB308、TB404、P27、P9）。
   点「查看」展开，用 pdf.js 把那一页画出来（文件字节从 IndexedDB 里取）；
   上一页、下一页、放大成整屏、收起。
   给后面步骤用的函数：reader.open({ fileId, page, quote, verified })
     跳到那一页；verified 为真并且是文字页时，把这句话标亮（locateQuote 找位置，pdf.js 文字项的坐标画块）；
     「未核实」的只跳页不标亮并说明；需识别的页只跳页不标亮，提示「识别可能有错，请对照原图」。
   v0.2（第 3 步第二段）：打开的过程中已经收起的，不再画、不再把原文栏打开。 */

import { openPdfDocument, itemsToText, READ_STATUS } from "../core/pdf-text.js";
import { locateQuote } from "../core/locate.js";
import { escapeHtml as esc } from "../core/util.js";
import { safeHttps } from "../core/openalex.js";
import { $ } from "./frame.js";

export function createReader(ctx) {
  const R = { open: false, fileId: null, page: 1, quote: "", quotePage: 0, verified: false, task: null, forId: null, seq: 0, lastHighlights: 0, list: "", index: null };

  function isOpen() { return R.open; }

  /* 原文栏从窄条展开有 0.2 秒的宽度过渡：刚展开时量到的宽度还是窄条的，画出来的页面会很小。
     所以先等过渡结束（transitionend，最多等 400 毫秒）再量尺寸、画页面 */
  function settleWidth() {
    return new Promise(resolve => {
      const el = $("reader");
      let done = false;
      const fin = () => { if (!done) { done = true; el.removeEventListener("transitionend", fin); clearTimeout(timer); resolve(); } };
      const timer = setTimeout(fin, 400);
      el.addEventListener("transitionend", fin);
    });
  }

  async function open({ fileId, page = 1, quote = "", verified = false, list = "", index = null }) {
    const wasOpen = R.open;
    Object.assign(R, { open: true, fileId, page: page || 1, quote: quote || "", quotePage: quote ? (page || 1) : 0, verified: !!verified, list, index });
    document.body.classList.add("reader-open");
    $("reader").classList.add("open");
    $("readerStrip").classList.add("hidden");
    updateEvidenceNav();
    if (!wasOpen) await settleWidth();
    await render();
  }
  function close() {
    R.open = false;
    document.body.classList.remove("reader-open");
    $("reader").classList.remove("open");
    $("readerStrip").classList.remove("hidden");
    $("readerMax").classList.remove("on");
    document.body.classList.remove("reader-max");
  }

  /* 当前文献的 pdf.js 文档（换了一篇就重新打开） */
  async function getTask(f) {
    if (R.forId === f.id && R.task) return R.task;
    if (R.task) { try { await R.task.destroy(); } catch { /* 忽略 */ } R.task = null; R.forId = null; }
    const rec = await ctx.loadDoc(f.id);
    if (!rec || !rec.bytes) throw new Error("文件内容没有存下来");
    R.task = await openPdfDocument(rec.bytes, { password: rec.password || undefined });
    R.forId = f.id;
    return R.task;
  }

  function setNav(page, max) {
    $("pgInfo").textContent = max ? "第 " + page + " / " + max + " 页" : "";
    $("pgPrev").disabled = !max || page <= 1;
    $("pgNext").disabled = !max || page >= max;
    $("readerMaxBtn").disabled = !max;
  }
  function currentEvidence() { return R.list && ctx.evidenceList ? ctx.evidenceList(R.list) : []; }
  function updateEvidenceNav() {
    const list = currentEvidence(), valid = Number.isInteger(R.index) && R.index >= 0 && R.index < list.length;
    $("evPrev").disabled = !valid || R.index <= 0;
    $("evNext").disabled = !valid || R.index >= list.length - 1;
    $("evInfo").textContent = valid ? "证据 " + (R.index + 1) + " / " + list.length : "";
    $("evidenceNav").classList.toggle("hidden", !list.length);
  }
  function goEvidence(delta) {
    if (!Number.isInteger(R.index)) return;
    const list = currentEvidence(), next = R.index + delta;
    if (next < 0 || next >= list.length) return;
    const q = list[next];
    return open({ fileId: q.docId, page: q.page, quote: q.quote, verified: q.verified !== false, list: R.list, index: next });
  }
  function msgBox(b, s) { return '<div class="page-msg"><b>' + esc(b) + "</b><br>" + esc(s) + "</div>"; }

  /* 把一页画进 container。返回 { items, viewport, text }（给标亮用） */
  async function paintInto(container, doc, pageNumber, targetWidth) {
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3, Math.max(0.3, targetWidth / base.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const wrap = document.createElement("div");
    wrap.className = "page-canvas";
    wrap.appendChild(canvas);
    const hls = document.createElement("div");
    hls.className = "hls";
    wrap.appendChild(hls);
    container.innerHTML = "";
    container.appendChild(wrap);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    const content = await page.getTextContent();
    const items = content.items.filter(it => typeof it?.str === "string");
    return { items, viewport, hls, text: itemsToText(items) };
  }

  /* 标亮：按 itemsToText 的拼法算每个文字项在整页文字里的起止，和 locateQuote 的命中区间对上，
     按比例算出命中部分在文字项里的横向范围，用文字项的坐标画块 */
  function highlight(hls, items, hit, viewport) {
    let pos = 0;
    let n = 0;
    for (const it of items) {
      const start = pos, len = it.str.length;
      pos += len + 1;
      if (!len || hit.end <= start || hit.start >= start + len) continue;
      const from = Math.max(hit.start, start) - start;
      const to = Math.min(hit.end, start + len) - start;
      const w = it.width || 0;
      const x0 = (it.transform?.[4] || 0) + w * (from / len);
      const x1 = (it.transform?.[4] || 0) + w * (to / len);
      const y = it.transform?.[5] || 0;
      const h = it.height || Math.hypot(it.transform?.[2] || 0, it.transform?.[3] || 0) || 10;
      /* 文字项的 y 是基线，字身在基线上方（PDF 坐标向上）：方块的上下边取 y 到 y + h，
         再用 convertToViewportPoint 换到画布坐标（pdf.js 6.5 的 PageViewport 只有这一个方法）。
         之前写成 y - h 到 y，方块落在基线以下，看起来偏到下一行 */
      const p1 = viewport.convertToViewportPoint(x0, y + h);
      const p2 = viewport.convertToViewportPoint(x1, y);
      const left = Math.min(p1[0], p2[0]), top = Math.min(p1[1], p2[1]), width = Math.abs(p2[0] - p1[0]), height = Math.abs(p2[1] - p1[1]);
      if (!(width > 0) || !(height > 0)) continue;
      const d = document.createElement("div");
      d.className = "hl";
      d.style.cssText = "left:" + left.toFixed(1) + "px;top:" + top.toFixed(1) + "px;width:" + width.toFixed(1) + "px;height:" + height.toFixed(1) + "px";
      hls.appendChild(d);
      n++;
    }
    return n;
  }

  function noteFor(f) {
    const isOcrPage = f.status === READ_STATUS.NEED_OCR || (f.ocrPages || []).includes(R.page);
    if (R.quote && R.page !== R.quotePage) return "翻到第 " + R.quotePage + " 页可以看到这句话的位置。";
    if (R.quote && !R.verified) return "这句话没有在原文里逐字找到（未核实），只跳到所标的页，不标亮。";
    if (R.quote && isOcrPage) return "识别可能有错，请对照原图。";
    if (isOcrPage) return "这一页是扫描图片，识别可能有错，请对照原图。";
    return R.quote ? "黄色标亮的是这句摘录。页码是 PDF 从 1 数起的第几页，不是页面上印的页码。" : "页码是 PDF 从 1 数起的第几页，不是页面上印的页码。";
  }

  async function render() {
    const seq = ++R.seq;
    /* 打开的过程中（等宽度过渡、取文件、画页）使用者已经收起了：不再画，也不再把原文栏打开 */
    if (!R.open) return;
    R.lastHighlights = 0;
    R.lastError = null;
    $("reader").classList.add("open");
    $("readerStrip").classList.add("hidden");
    $("readerMax").classList.remove("on");
    document.body.classList.remove("reader-max");
    const f = ctx.fileById(R.fileId);
    $("readerTitle").textContent = f ? f.name : "";
    $("readerNote").textContent = "";
    const view = $("pageView");
    if (!f) { view.innerHTML = msgBox("这篇文献不在清单里了。", ""); setNav(0, 0); return; }
    if (f.status === READ_STATUS.TITLE_ONLY) {
      view.innerHTML = msgBox("这篇只有题录，没有全文", "这里只显示检索得到的题录，不下载全文。");
      setNav(0, 0);
      const link = safeHttps(f.link), note = $("readerNote");
      note.textContent = "这篇只有题录，没有全文。";
      if (link) { const a = document.createElement("a"); a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = "打开安全题录链接"; note.appendChild(document.createTextNode(" ")); note.appendChild(a); }
      return;
    }
    if (f.status === READ_STATUS.LOCKED || f.status === READ_STATUS.BROKEN) {
      view.innerHTML = msgBox("这篇文献打不开。", f.why || "");
      setNav(0, 0);
      $("readerNote").textContent = "带密码或者已损坏的文献没有原文可看。可以「重试」，或者取消勾选。";
      return;
    }
    const max = f.pageCount || 1;
    R.page = Math.min(Math.max(1, R.page || 1), max);
    setNav(R.page, max);
    $("readerNote").textContent = noteFor(f);
    view.innerHTML = '<div class="page-msg">正在打开第 ' + R.page + " 页…</div>";
    let doc;
    try {
      const task = await getTask(f);
      doc = await task.promise;
    } catch (e) {
      if (seq !== R.seq) return;
      view.innerHTML = msgBox("打不开这篇文献。", String(e?.message || e));
      return;
    }
    try {
      const avail = Math.max(300, view.clientWidth - 32);
      const painted = await paintInto(view, doc, R.page, avail);
      if (seq !== R.seq) return;
      const isOcrPage = f.status === READ_STATUS.NEED_OCR || (f.ocrPages || []).includes(R.page);
      if (R.quote && R.verified && !isOcrPage && R.page === R.quotePage) {
        const hit = locateQuote(painted.text, R.quote);
        if (hit.found) R.lastHighlights = highlight(painted.hls, painted.items, hit, painted.viewport);
        else $("readerNote").textContent = "这句话在这一页没有找到（未核实），只跳到所标的页，不标亮。";
      }
    } catch (e) {
      if (seq !== R.seq) return;
      R.lastError = String(e?.stack || e?.message || e);
      console.warn("原文栏画页面出错：", e);
      view.innerHTML = msgBox("这一页画不出来。", String(e?.message || e));
      $("readerNote").textContent = "可以先翻到别的页。";
    }
  }

  async function renderMax() {
    const f = ctx.fileById(R.fileId);
    if (!f || f.status === READ_STATUS.LOCKED || f.status === READ_STATUS.BROKEN) return;
    $("readerMax").classList.add("on");
    document.body.classList.add("reader-max");
    const host = $("readerMaxPage");
    host.innerHTML = '<div class="page-msg">正在打开…</div>';
    try {
      const task = await getTask(f);
      const doc = await task.promise;
      const painted = await paintInto(host, doc, R.page, Math.min(1400, window.innerWidth - 120));
      const isOcrPage = f.status === READ_STATUS.NEED_OCR || (f.ocrPages || []).includes(R.page);
      if (R.quote && R.verified && !isOcrPage && R.page === R.quotePage) {
        const hit = locateQuote(painted.text, R.quote);
        if (hit.found) highlight(painted.hls, painted.items, hit, painted.viewport);
      }
    } catch (e) {
      host.innerHTML = msgBox("这一页画不出来。", String(e?.message || e));
    }
  }

  function goPage(d) { R.page = (R.page || 1) + d; render(); }

  $("pgPrev").addEventListener("click", () => goPage(-1));
  $("pgNext").addEventListener("click", () => goPage(1));
  $("readerMaxBtn").addEventListener("click", renderMax);
  $("evPrev").addEventListener("click", () => goEvidence(-1));
  $("evNext").addEventListener("click", () => goEvidence(1));

  return { open, close, isOpen, goPage, goEvidence, get state() { return { fileId: R.fileId, page: R.page, quote: R.quote, quotePage: R.quotePage, verified: R.verified, highlights: R.lastHighlights, lastError: R.lastError || null, evidenceList: R.list, evidenceIndex: R.index, evidenceCount: currentEvidence().length }; } };
}
