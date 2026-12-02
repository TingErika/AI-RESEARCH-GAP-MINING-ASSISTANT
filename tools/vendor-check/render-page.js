/* 验证脚本用：把一篇 PDF 的某一页画成 PNG（data URL），给「看图模型能不能看图」那一步用（v0.1，第 2 步）。
   为什么不用 Node 直接画：样本里的扫描件（N17 等）每页都是矢量图形，没有可以直接抽出来的位图；pdf.js 在 Node 里画图要一个画布库，项目不引第三方库。
   所以借用浏览器自测的办法（selfcheck/browser/drive.js）：起本地服务器和无头 Chrome，在网页里用 pdf.js 把这一页画到 canvas 上，再导出 PNG。
   PDF 的字节按 2 MB 一段传进页面（服务器只提供 web/ 目录，样本在项目根的 AI就业文献PDF/，不能直接 fetch）。
   做完关掉浏览器和服务器，不留进程。
   返回 { ok: true, dataUrl, width, height, bytes } 或 { ok: false, error }。 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, launch, CHROME } from "../selfcheck/browser/drive.js";

export async function renderPageToPng(pdfPath, { pageNumber = 1, scale = 1.5, port } = {}) {
  if (!fs.existsSync(CHROME)) return { ok: false, error: "没有找到 Chrome（" + CHROME + "），画不了页面" };
  const bytes = fs.readFileSync(pdfPath);
  const b64 = bytes.toString("base64");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fgm-render-"));
  const serverPort = port || 8141 + Math.floor(Math.random() * 200);
  let server, browser;
  try {
    server = await startServer(serverPort);
    browser = await launch({ profileDir: path.join(tmp, "profile"), shotsDir: path.join(tmp, "shots") });
    const page = await browser.page();
    await page.goto(server.url, 800);
    await page.waitFor("document.readyState === 'complete'", 15000);
    await page.eval("window.__b64 = ''; 1");
    const CH = 2 * 1024 * 1024;
    for (let i = 0; i < b64.length; i += CH) {
      await page.eval("window.__b64 += " + JSON.stringify(b64.slice(i, i + CH)) + "; window.__b64.length");
    }
    const dataUrl = await page.eval(`(async function () {
      var bin = atob(window.__b64); window.__b64 = "";
      var u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      var m = await import("./app/core/pdf-text.js");
      var task = await m.openPdfDocument(u8);
      var doc = await task.promise;
      var pg = await doc.getPage(${Number(pageNumber) || 1});
      var vp = pg.getViewport({ scale: ${Number(scale) || 1.5} });
      var c = document.createElement("canvas"); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      var ctx = c.getContext("2d");
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      var url = c.toDataURL("image/png");
      var info = { dataUrl: url, width: c.width, height: c.height, pages: doc.numPages };
      await task.destroy();
      return info;
    })()`);
    return { ok: true, dataUrl: dataUrl.dataUrl, width: dataUrl.width, height: dataUrl.height, pages: dataUrl.pages, bytes: bytes.length };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  } finally {
    try { await browser?.close(); } catch { /* 已经关了 */ }
    try { server?.stop(); } catch { /* 已经关了 */ }
  }
}
