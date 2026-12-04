/* 用 DevTools 协议驱动无头 Chrome（v0.5：真实下载含修改时间、原生对话框与输入显式聚焦）。
   用法见 run.js。这里提供：
     startServer(port)        启动 tools/serve.js，等它能连上，返回 { stop() }
     launch(opts)             启动 Chrome（临时配置目录），返回 browser 对象：
       browser.page()          连到当前唯一的页面（没有就新建），返回 page
       browser.newPage(url)    新开一个标签页（同一个浏览器、同一份 localStorage 和 IndexedDB），返回 page
       browser.closePage(p)    关掉一个标签页
       browser.kill()          强行结束浏览器进程（页面收不到 pagehide），等进程退出
       browser.relaunch()      强行结束以后用同一个配置目录再开一个（换调试端口），返回新端口
       browser.close()         关掉浏览器
     page 的方法：goto nav reload eval waitFor wait click jsClick type setSelect check files dropFolder
                   shot clip shotRect ua clearUserAgent errors logs targetId evalIn
   真实点击：先滚到可见，再用 Input.dispatchMouseEvent 按下、松开；键入用 Input.insertText。 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TOOLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 本地静态服务器 ---------- */
export async function startServer(port) {
  const child = spawn(process.execPath, [path.join(TOOLS_DIR, "serve.js"), String(port)], { cwd: TOOLS_DIR, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  child.stderr.on("data", d => { out += d; });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch("http://127.0.0.1:" + port + "/app/styles.css"); if (r.ok) break; } catch { /* 还没起来 */ }
    if (i === 99) { child.kill(); throw new Error("服务器没起来：" + out); }
    await sleep(150);
  }
  return {
    url: "http://127.0.0.1:" + port + "/",
    stop() { try { child.kill(); } catch { /* 已经退出 */ } },
  };
}

/* ---------- DevTools 协议的最小客户端 ---------- */
function cdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pend = new Map();
    const listeners = [];
    ws.onopen = () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const i = ++id;
          pend.set(i, { res, rej });
          ws.send(JSON.stringify({ id: i, method, params: params || {} }));
        });
      },
      on(fn) { listeners.push(fn); },
      close() { try { ws.close(); } catch { /* 已经关了 */ } },
    });
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pend.has(m.id)) {
        const p = pend.get(m.id);
        pend.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
      } else for (const fn of listeners) fn(m);
    };
    ws.onerror = () => reject(new Error("连不上调试接口：" + wsUrl));
  });
}

async function targets(port, type) {
  const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  return list.filter(t => t.type === type);
}

export async function launch({ port = 9500 + Math.floor(Math.random() * 400), width = 1366, height = 900, profileDir, shotsDir, chrome = CHROME } = {}) {
  fs.mkdirSync(path.join(profileDir, "Default"), { recursive: true });
  fs.mkdirSync(shotsDir, { recursive: true });
  const downloadDir = path.join(profileDir, "downloads");
  fs.mkdirSync(downloadDir, { recursive: true });
  /* 下载落到临时目录，开发自测读取真实保存的文件 */
  fs.writeFileSync(path.join(profileDir, "Default", "Preferences"), JSON.stringify({
    download: { default_directory: path.join(profileDir, "downloads"), prompt_for_download: false, directory_upgrade: true },
    profile: { default_content_setting_values: { automatic_downloads: 1 } },
  }));
  /* 起一个 Chrome 进程（用 profileDir 这个配置目录）并连上它的调试接口 */
  async function start(p) {
    const proc = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profileDir,
      "--remote-debugging-port=" + p, "--window-size=" + width + "," + height, "--hide-scrollbars", "--disable-features=Translate", "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] });
    let chromeErr = "";
    proc.stderr.on("data", d => { chromeErr += d; });
    let browserWs = null;
    for (let i = 0; i < 150; i++) {
      try {
        const v = await (await fetch("http://127.0.0.1:" + p + "/json/version")).json();
        browserWs = v.webSocketDebuggerUrl;
        break;
      } catch { /* 浏览器还没起来 */ }
      await sleep(200);
    }
    if (!browserWs) { try { proc.kill(); } catch { /* 忽略 */ } throw new Error("Chrome 没起来：" + chromeErr.slice(0, 400)); }
    return { port: p, proc, client: await cdp(browserWs) };
  }
  let cur = await start(port);

  async function openPage(targetId) {
    const t = (await targets(cur.port, "page")).find(x => x.id === targetId);
    if (!t) throw new Error("找不到这个标签页：" + targetId);
    return makePage(await cdp(t.webSocketDebuggerUrl), targetId, { width, height, shotsDir, downloadDir });
  }
  async function newPage(url) {
    const r = await cur.client.send("Target.createTarget", { url: url || "about:blank" });
    const p = await openPage(r.targetId);
    if (url) await p.waitFor("document.readyState === 'complete'", 15000);
    return p;
  }
  /* 强行结束浏览器进程：和任务管理器里「结束进程」一样，页面收不到 pagehide，来不及记「已关闭」、清窗口锁。
     等进程真的退出再返回（最多 3 秒） */
  async function kill() {
    const p = cur.proc;
    const exited = new Promise(r => { if (p.exitCode !== null || p.signalCode !== null) r(); else p.once("exit", r); });
    try { cur.client.close(); } catch { /* 已经关了 */ }
    try { p.kill(); } catch { /* 已经退出 */ }
    await Promise.race([exited, sleep(3000)]);
    await sleep(150);
  }
  return {
    get port() { return cur.port; },
    get proc() { return cur.proc; },
    async page() {
      const list = await targets(cur.port, "page");
      if (list.length) return openPage(list[0].id);
      return newPage("about:blank");
    },
    newPage,
    downloads() { return fs.readdirSync(downloadDir).filter(n => !n.endsWith(".crdownload")).map(name => { const file = path.join(downloadDir, name); return { name, path: file, mtimeMs: fs.statSync(file).mtimeMs, bytes: fs.readFileSync(file) }; }); },
    async closePage(p) { try { await cur.client.send("Target.closeTarget", { targetId: p.targetId }); } catch { /* 已经关了 */ } p.close(); },
    kill,
    /* 强行结束以后，用同一个配置目录（同一份 localStorage 和 IndexedDB）再开一个，换一个调试端口。返回新的端口 */
    async relaunch(newPort = 9500 + Math.floor(Math.random() * 400)) {
      cur = await start(newPort);
      return cur.port;
    },
    async close() { cur.client.close(); try { cur.proc.kill(); } catch { /* 已经退出 */ } },
  };
}

function makePage(client, targetId, { width, height, shotsDir, downloadDir }) {
  const logs = [];
  const fileChoosers = [];
  const dialogs = [];
  client.on(m => {
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      logs.push("EXC " + ((d.exception && d.exception.description) || d.text).split("\n").slice(0, 2).join(" ") + "  @" + (d.lineNumber + 1));
    }
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(m.params.type)) {
      logs.push(m.params.type.toUpperCase() + " " + m.params.args.map(a => (a.value !== undefined ? a.value : a.description)).join(" "));
    }
    if (m.method === "Log.entryAdded" && ["error", "warning"].includes(m.params.entry.level)) {
      logs.push("LOG-" + m.params.entry.level.toUpperCase() + " " + m.params.entry.text + (m.params.entry.url ? "  " + m.params.entry.url : ""));
    }
    if (m.method === "Page.fileChooserOpened") fileChoosers.push(m.params);
    if (m.method === "Page.javascriptDialogOpening") dialogs.push({ ...m.params, at: Date.now() });
    if (m.method === "Inspector.targetCrashed") logs.push("CRASH 页面崩了");
  });
  const q = sel => JSON.stringify(sel);
  const page = {
    targetId, logs, fileChoosers,
    async init() {
      await client.send("Page.enable");
      await client.send("Runtime.enable");
      await client.send("DOM.enable");
      await client.send("Log.enable");
      await client.send("Page.setInterceptFileChooserDialog", { enabled: true });
      await client.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
      await client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    },
    close() { client.close(); },
    async goto(url, waitMs) { const r = await client.send("Page.navigate", { url }); await sleep(waitMs || 600); return r; },
    async reload(waitMs) { await client.send("Page.reload"); await sleep(waitMs || 600); },
    async eval(expr) {
      const r = await client.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        const d = r.exceptionDetails;
        throw new Error("页面里出错：" + ((d.exception && d.exception.description) || d.text));
      }
      return r.result.value;
    },
    async waitFor(fn, msMax = 30000, step = 200) {
      /* fn 可以是页面里的判断函数，也可以是一个表达式字符串 */
      const src = typeof fn === "string" ? "(" + fn + ")" : "(" + fn.toString() + ")()";
      const t0 = Date.now();
      while (Date.now() - t0 < msMax) {
        try { if (await page.eval(src)) return true; } catch { /* 页面还没好 */ }
        await sleep(step);
      }
      return false;
    },
    wait: sleep,
    async rect(sel) {
      return page.eval("(function(){ var el = document.querySelector(" + q(sel) + "); if (!el) return null; el.scrollIntoView({block:'center'}); var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, disabled: !!el.disabled }; })()");
    },
    /* 真实点击：鼠标移过去、按下、松开 */
    async click(sel) {
      const r = await page.rect(sel);
      if (!r) return false;
      if (r.disabled) return "disabled";
      if (r.w < 1 || r.h < 1) return page.jsClick(sel);
      await sleep(60);
      await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.cx, y: r.cy });
      await client.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.cx, y: r.cy, button: "left", clickCount: 1 });
      await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.cx, y: r.cy, button: "left", clickCount: 1 });
      return true;
    },
    /* 用页面里的 click()（有的元素没有尺寸，比如隐藏的文件输入框） */
    jsClick(sel) { return page.eval("(function(){ var el = document.querySelector(" + q(sel) + "); if (!el) return false; el.click(); return true; })()"); },
    /* 键入：先点进去，全选删掉，再一个字一个字插进去（触发 input 事件） */
    async type(sel, text) {
      await page.click(sel);
      /* 点击只用于把控件带进可见区域；焦点必须由目标控件本身确认，不能用按键落到上一个输入框。 */
      await page.eval("(function(){var el=document.querySelector(" + q(sel) + ");if(!el)throw new Error('找不到输入框：' + " + q(sel) + ");el.focus();return document.activeElement === el;})()");
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await client.send("Input.insertText", { text: String(text) });
      await sleep(100);
      return page.eval("document.querySelector(" + q(sel) + ").value");
    },
    /* 下拉框：无头浏览器里没法点原生菜单，用改 value 加 change 事件 */
    setSelect(sel, value) {
      return page.eval("(function(){ var el = document.querySelector(" + q(sel) + "); if (!el) return false; el.value = " + JSON.stringify(value) + "; if (el.value !== " + JSON.stringify(value) + ") return 'novalue'; el.dispatchEvent(new Event('change', {bubbles: true})); return true; })()");
    },
    async check(sel, val) {
      const cur = await page.eval("document.querySelector(" + q(sel) + ") ? document.querySelector(" + q(sel) + ").checked : null");
      if (cur === null) return false;
      if (cur !== val) return page.click(sel);
      return true;
    },
    async files(sel, list) {
      const doc = await client.send("DOM.getDocument", { depth: 0 });
      const node = await client.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: sel });
      if (!node.nodeId) return false;
      await client.send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: list });
      await sleep(300);
      return true;
    },
    /* 模拟拖进来一个文件夹（没法真的拖，用合成的 drop 事件） */
    dropFolder() {
      return page.eval("(function(){ var d = document.getElementById('drop'); if (!d) return false; var ev = new DragEvent('drop', {bubbles: true, cancelable: true}); Object.defineProperty(ev, 'dataTransfer', {value: {items: [{webkitGetAsEntry: function(){ return {isDirectory: true}; }}], files: []}}); d.dispatchEvent(ev); return true; })()");
    },
    async shot(name) {
      const r = await client.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(shotsDir, name), Buffer.from(r.data, "base64"));
      return name;
    },
    /* 页面很长时按段截图 */
    async clips(prefix, segHeight = 1300) {
      const m = await client.send("Page.getLayoutMetrics");
      const full = Math.ceil(m.cssContentSize.height);
      const names = [];
      for (let y = 0, i = 1; y < full; y += segHeight, i++) {
        const h = Math.max(100, Math.min(segHeight, full - y));
        const r = await client.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y, width, height: h, scale: 1 }, captureBeyondViewport: true });
        const name = prefix + "-" + i + ".png";
        fs.writeFileSync(path.join(shotsDir, name), Buffer.from(r.data, "base64"));
        names.push(name);
      }
      return { full, names };
    },
    /* 只截某个元素的范围内 */
    async shotRect(sel, name) {
      const r = await page.rect(sel);
      if (!r) return null;
      await sleep(100);
      const box = await page.eval("(function(){ var b = document.querySelector(" + q(sel) + ").getBoundingClientRect(); return {x: b.left + window.scrollX, y: b.top + window.scrollY, w: b.width, h: b.height}; })()");
      const shot = await client.send("Page.captureScreenshot", { format: "png", clip: { x: box.x, y: box.y, width: Math.min(box.w, width), height: Math.min(box.h, height), scale: 1 }, captureBeyondViewport: true });
      fs.writeFileSync(path.join(shotsDir, name), Buffer.from(shot.data, "base64"));
      return name;
    },
    async ua(str) { await client.send("Emulation.setUserAgentOverride", { userAgent: str }); },
    async clearUserAgent() { await client.send("Emulation.setUserAgentOverride", { userAgent: "" }); },
    errors() { return logs.slice(); },
    takeFileChoosers() { const f = fileChoosers.slice(); fileChoosers.length = 0; return f; },
    dialogs() { return dialogs.slice(); },
    clearDialogs() { dialogs.length = 0; },
    handleDialog(accept) { return client.send("Page.handleJavaScriptDialog", { accept: !!accept }); },
  };
  return page.init().then(() => page);
}
