/* 不带依赖的本地静态服务器（开发用）。
   用法：node tools/serve.js [端口]      默认 http://127.0.0.1:8137/
   根目录是 web/；.mjs 的类型给 text/javascript。
   只监听本机 127.0.0.1，只响应 GET 和 HEAD，不给列目录。 */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const HOST = "127.0.0.1";
const PORT = Number(process.argv[2]) || 8137;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".bcmap": "application/octet-stream",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pfb": "application/x-font-type1",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

async function resolveFile(urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes("\0")) return null;
  const rel = decoded.replace(/^\/+/, "");
  let file = path.resolve(ROOT, rel);
  /* 不许跑出根目录 */
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  try {
    const st = await stat(file);
    if (st.isDirectory()) file = path.join(file, "index.html");
    else if (!st.isFile()) return null;
    await stat(file);
    return file;
  } catch {
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
    res.end("只支持 GET 和 HEAD");
    return;
  }
  const urlPath = (req.url || "/").split("?")[0].split("#")[0];
  const file = await resolveFile(urlPath);
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("找不到：" + urlPath);
    return;
  }
  try {
    const body = await readFile(file);
    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-cache" });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch (e) {
    res.writeHead(e?.code === "ENOENT" ? 404 : 500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(e?.code === "ENOENT" ? "找不到：" + urlPath : "读取文件出错：" + (e?.message || e));
  }
});

server.listen(PORT, HOST, () => {
  console.log("本地静态服务器已启动：" + HOST + ":" + PORT + "/   根目录：" + ROOT);
  console.log("按 Ctrl+C 停止。");
});
