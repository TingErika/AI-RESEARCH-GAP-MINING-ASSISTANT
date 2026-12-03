/* 浏览器里的 PDF 页渲染器：只使用仓库已打包的 pdf.js 和 canvas，不增加依赖。v0.1（TB201）。 */

import { openPdfDocument } from "./pdf-text.js";

export function createPdfPageRenderer({ scale = 2, maxWidth = 2200 } = {}) {
  const tasks = new Map();
  const renders = [];

  async function documentFor(doc) {
    let rec = tasks.get(doc.id);
    if (!rec) {
      rec = { task: null, promise: null };
      rec.promise = (async () => {
        rec.task = await openPdfDocument(doc.bytes, { password: doc.password || undefined });
        return rec.task.promise;
      })();
      tasks.set(doc.id, rec);
    }
    return rec.promise;
  }

  async function renderPage(doc, pageNumber) {
    const pdf = await documentFor(doc);
    const page = await pdf.getPage(pageNumber);
    try {
      const base = page.getViewport({ scale: 1 });
      const actualScale = Math.max(1, Math.min(scale, maxWidth / base.width));
      const viewport = page.getViewport({ scale: actualScale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
      const dataUrl = canvas.toDataURL("image/png");
      const info = { docId: doc.id, page: pageNumber, width: canvas.width, height: canvas.height, bytes: dataUrl.length, at: Date.now() };
      renders.push(info);
      return { dataUrl, ...info };
    } finally {
      page.cleanup();
    }
  }

  async function release(docId) {
    const rec = tasks.get(docId);
    tasks.delete(docId);
    if (rec) {
      try { await rec.promise; } catch { return; }
      try { await rec.task?.destroy(); } catch { /* 已销毁 */ }
    }
  }

  return {
    renderPage,
    release,
    stats: () => renders.map(r => ({ ...r })),
    close: () => Promise.all([...tasks.keys()].map(release)),
  };
}
