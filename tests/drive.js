/* 测试角色（Test）的浏览器驱动。Node 24（自带 WebSocket 和 fetch），不装别的东西。
   通用部分（起本地服务器、起无头浏览器、DevTools 协议客户端、真实点击、键入、给文件选择框设文件、截图）
   复制自 06-MVP/tools/selfcheck/browser/drive.js（主会话允许）；测试角色自己加的：
     - 记录网页发出的全部网络请求（AC67：没有加载任何第三方的脚本）
     - 提示消息记录器：页面一打开就装上，记下每一条 toast（刷新时出现的「页面被重新加载过」也能记到）
     - 合成拖放（PDF 文件、文件夹）
     - 改 UA 以后还原成原来的
     - 读页面导航类型（navigate / reload）
   开发角色的 scenario.js 没有用。 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const MVP_DIR = path.resolve(TESTS_DIR, "..");
export const PROJECT_DIR = path.resolve(MVP_DIR, "..");
export const SERVE_JS = path.join(MVP_DIR, "tools", "serve.js");
export const EVIDENCE_DIR = path.join(PROJECT_DIR, "tests", "evidence", "step1");
export const SAMPLE_DIR = path.join(PROJECT_DIR, "AI就业文献PDF");
export const BROWSERS = Object.freeze({
  chrome: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  edge: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
});
export const PDFTOTEXT = "D:/Git/mingw64/bin/pdftotext.exe";
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 本地静态服务器（开发提供的 tools/serve.js） ---------- */
export async function startServer(port) {
  const child = spawn(process.execPath, [SERVE_JS, String(port)], { cwd: MVP_DIR, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  child.stderr.on("data", d => { out += d; });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch("http://127.0.0.1:" + port + "/app/styles.css"); if (r.ok) break; } catch { /* 还没起来 */ }
    if (i === 99) { try { child.kill(); } catch { /* 忽略 */ } throw new Error("服务器没起来：" + out); }
    await sleep(150);
  }
  return {
    url: "http://127.0.0.1:" + port + "/",
    child,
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

/* 启动无头浏览器（临时配置目录）。relaunch 为真时不重建配置目录（模拟浏览器崩溃后用同一个配置再起来） */
export async function launch({ browser = "chrome", port = 9500 + Math.floor(Math.random() * 400), width = 1366, height = 900, profileDir, relaunch = false } = {}) {
  const exe = BROWSERS[browser];
  if (!exe || !fs.existsSync(exe)) throw new Error("找不到浏览器：" + exe);
  if (!relaunch) {
    fs.mkdirSync(path.join(profileDir, "Default"), { recursive: true });
    fs.writeFileSync(path.join(profileDir, "Default", "Preferences"), JSON.stringify({
      download: { default_directory: path.join(profileDir, "downloads"), prompt_for_download: false, directory_upgrade: true },
      profile: { default_content_setting_values: { automatic_downloads: 1 } },
    }));
  }
  const proc = spawn(exe, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profileDir,
    "--remote-debugging-port=" + port, "--window-size=" + width + "," + height, "--hide-scrollbars", "--disable-features=Translate", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"] });
  let chromeErr = "";
  proc.stderr.on("data", d => { chromeErr += d; });
  let browserWs = null;
  for (let i = 0; i < 150; i++) {
    try {
      const v = await (await fetch("http://127.0.0.1:" + port + "/json/version")).json();
      browserWs = v.webSocketDebuggerUrl;
      break;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  if (!browserWs) { try { proc.kill(); } catch { /* 忽略 */ } throw new Error(browser + " 没起来：" + chromeErr.slice(0, 400)); }
  const client = await cdp(browserWs);
  const version = await client.send("Browser.getVersion");
  /* 关标签页时等它真的被销毁（页面里的 pagehide 跑完才销毁），不然紧接着开新页面可能比旧页面的 pagehide 还快 */
  const destroyed = new Set();
  client.on(m => { if (m.method === "Target.targetDestroyed") destroyed.add(m.params.targetId); else if (m.method === "Target.targetCrashed") destroyed.add(m.params.targetId); });
  await client.send("Target.setDiscoverTargets", { discover: true });

  async function openPage({ client, port, targetId, width, height }) {
    const t = (await targets(port, "page")).find(x => x.id === targetId);
    if (!t) throw new Error("找不到这个标签页：" + targetId);
    return makePage(await cdp(t.webSocketDebuggerUrl), targetId, { width, height });
  }
  /* 新开标签页：先开 about:blank、接上调试会话（装好记录器），再导航到网址，这样网页一打开的提示消息也能记到 */
  async function newPage(url) {
    const r = await client.send("Target.createTarget", { url: "about:blank" });
    const p = await openPage({ client, port, targetId: r.targetId, width, height });
    if (url) { await p.goto(url); await p.waitFor("document.readyState === 'complete'", 15000); }
    return p;
  }
  return {
    name: browser, exe, port, proc, product: version.product, userAgent: version.userAgent,
    async page() {
      const list = await targets(port, "page");
      if (list.length) return openPage({ client, port, targetId: list[0].id, width, height });
      return newPage("about:blank");
    },
    newPage,
    /* 现在有哪些页面标签（type 为 page 的目标） */
    async listPages() { return (await targets(port, "page")).map(t => ({ id: t.id, url: t.url })); },
    /* 按编号接上一个已经存在的标签页 */
    async openById(targetId) { return openPage({ client, port, targetId, width, height }); },
    /* 关掉一个标签页：发 Target.closeTarget，等 Target.targetDestroyed（最多 10 秒），返回是不是等到了 */
    async closePage(p) {
      destroyed.delete(p.targetId);
      try { await client.send("Target.closeTarget", { targetId: p.targetId }); } catch { /* 已经关了 */ destroyed.add(p.targetId); }
      const t0 = Date.now();
      while (!destroyed.has(p.targetId) && Date.now() - t0 < 10000) await sleep(50);
      const gone = destroyed.has(p.targetId);
      p.close();
      return gone;
    },
    async close() { client.close(); try { proc.kill(); } catch { /* 已经退出 */ } },
    /* 让浏览器正常退出（Browser.close，会跑各页面的 pagehide），等进程结束；和 proc.kill() 的强行结束不同 */
    async closeGracefully() {
      try { await client.send("Browser.close", {}); } catch { /* 已经关了 */ }
      const t0 = Date.now();
      while (proc.exitCode === null && Date.now() - t0 < 10000) await sleep(100);
      if (proc.exitCode === null) { try { proc.kill(); } catch { /* 忽略 */ } }
      client.close();
    },
  };
}

/* 一打开新文档就装上的记录器：把每一条提示消息（#toasts 里的 .toast）记到 window.__toasts */
export const RECORDER_SOURCE = `(() => {
  window.__toasts = [];
  const hook = () => {
    const t = document.getElementById('toasts');
    if (!t) return false;
    new MutationObserver(ms => {
      for (const m of ms) for (const n of m.addedNodes) {
        if (n.nodeType === 1 && n.classList && n.classList.contains('toast')) window.__toasts.push({ text: n.textContent, cls: n.className, at: Date.now() });
      }
    }).observe(t, { childList: true });
    return true;
  };
  if (!hook()) {
    const obs = new MutationObserver(() => { if (hook()) obs.disconnect(); });
    obs.observe(document, { childList: true, subtree: true });
  }
})();`;

function makePage(client, targetId, { width, height }) {
  const logs = [];
  const fileChoosers = [];
  const requests = [];
  let origUa = null;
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
    if (m.method === "Inspector.targetCrashed") logs.push("CRASH 页面崩了");
    if (m.method === "Network.requestWillBeSent") requests.push({ url: m.params.request.url, type: m.params.type, method: m.params.request.method, ts: Date.now() });
  });
  const q = sel => JSON.stringify(sel);
  const page = {
    targetId, logs, fileChoosers, requests,
    async init() {
      await client.send("Page.enable");
      await client.send("Runtime.enable");
      await client.send("DOM.enable");
      await client.send("Log.enable");
      await client.send("Network.enable");
      await client.send("Page.setInterceptFileChooserDialog", { enabled: true });
      await client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await client.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER_SOURCE });
      origUa = (await client.send("Browser.getVersion")).userAgent;
    },
    close() { client.close(); },
    /* 在页面自己的会话上发 Page.close（会跑 beforeunload 一类的钩子）；和浏览器级的 Target.closeTarget 不同 */
    pageClose() { return client.send("Page.close", {}); },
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
      const src = typeof fn === "string" ? "(" + fn + ")" : "(" + fn.toString() + ")()";
      const t0 = Date.now();
      while (Date.now() - t0 < msMax) {
        try { if (await page.eval(src)) return true; } catch { /* 页面还没好 */ }
        await sleep(step);
      }
      return false;
    },
    wait: sleep,
    async waitForReady(ms = 20000) { return page.waitFor("!!(window.fgm && window.fgm.ready)", ms); },
    state() { return page.eval("window.fgm.getState()"); },
    toasts() { return page.eval("window.__toasts || []"); },
    navType() { return page.eval("(performance.getEntriesByType('navigation')[0] || {}).type || null"); },
    text(sel) { return page.eval("(function(){ var el = document.querySelector(" + q(sel) + "); return el ? el.textContent : null; })()"); },
    visible(sel) {
      return page.eval("(function(){ var el = document.querySelector(" + q(sel) + "); if (!el) return false; var r = el.getBoundingClientRect(); var cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; })()");
    },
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
    jsClick(sel) { return page.eval("(function(){ var el = document.querySelector(" + q(sel) + "); if (!el) return false; el.click(); return true; })()"); },
    async clickText(sel, text) {
      return page.eval("(function(){ var els = Array.from(document.querySelectorAll(" + q(sel) + ")); var el = els.find(e => e.textContent.trim() === " + JSON.stringify(text) + "); if (!el) return false; el.click(); return true; })()");
    },
    /* 键入：先点进去，全选删掉，再插进去（触发 input 事件） */
    async type(sel, text) {
      await page.click(sel);
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await client.send("Input.insertText", { text: String(text) });
      await sleep(100);
      return page.eval("document.querySelector(" + q(sel) + ").value");
    },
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
    /* 合成拖放：PDF 文件（bytes 传 base64）、文件夹（dataTransfer.items[0].webkitGetAsEntry() 报告是目录） */
    dropFiles(sel, list) {
      return page.eval(`(function(){
        var d = document.querySelector(${q(sel)}); if (!d) return false;
        var files = ${JSON.stringify(list)}.map(f => new File([Uint8Array.from(atob(f.b64), function(c){ return c.charCodeAt(0); })], f.name, {type: 'application/pdf'}));
        var mk = function(type){ var ev = new DragEvent(type, {bubbles: true, cancelable: true}); Object.defineProperty(ev, 'dataTransfer', {value: {items: [], files: files}}); return ev; };
        d.dispatchEvent(mk('dragover')); d.dispatchEvent(mk('drop')); return true;
      })()`);
    },
    dropFolder(sel) {
      return page.eval(`(function(){
        var d = document.querySelector(${q(sel)}); if (!d) return false;
        var mk = function(type){ var ev = new DragEvent(type, {bubbles: true, cancelable: true}); Object.defineProperty(ev, 'dataTransfer', {value: {items: [{webkitGetAsEntry: function(){ return {isDirectory: true}; }}], files: []}}); return ev; };
        d.dispatchEvent(mk('dragover')); d.dispatchEvent(mk('drop')); return true;
      })()`);
    },
    async shot(name) {
      const r = await client.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(page.shotsDir, name), Buffer.from(r.data, "base64"));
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
        fs.writeFileSync(path.join(page.shotsDir, name), Buffer.from(r.data, "base64"));
        names.push(name);
      }
      return { full, names };
    },
    /* 只截某个元素的范围内 */
    async shotRect(sel, name) {
      const r = await page.rect(sel);
      if (!r) return null;
      await sleep(120);
      const box = await page.eval("(function(){ var b = document.querySelector(" + q(sel) + ").getBoundingClientRect(); return {x: b.left + window.scrollX, y: b.top + window.scrollY, w: b.width, h: b.height}; })()");
      const shot = await client.send("Page.captureScreenshot", { format: "png", clip: { x: box.x, y: box.y, width: Math.min(box.w, width), height: Math.min(box.h, height), scale: 1 }, captureBeyondViewport: true });
      fs.writeFileSync(path.join(page.shotsDir, name), Buffer.from(shot.data, "base64"));
      return name;
    },
    /* UA：改成别的浏览器或旧版本；还原成浏览器自己的 */
    async ua(str) { await client.send("Emulation.setUserAgentOverride", { userAgent: str }); },
    async restoreUa() { await client.send("Emulation.setUserAgentOverride", { userAgent: origUa }); },
    async metrics(w, h) { await client.send("Emulation.setDeviceMetricsOverride", { width: w, height: h || height, deviceScaleFactor: 1, mobile: false }); },
    errors() { return logs.slice(); },
    takeFileChoosers() { const f = fileChoosers.slice(); fileChoosers.length = 0; return f; },
    /* IndexedDB fgm.v1 里 docs、state 两个仓库各有几条 */
    idbCounts() {
      return page.eval(`new Promise((res, rej) => {
        const r = indexedDB.open('fgm.v1');
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const db = r.result; const out = {};
          const names = Array.from(db.objectStoreNames);
          let left = names.length;
          if (!left) { db.close(); res(out); return; }
          for (const n of names) { const tx = db.transaction(n, 'readonly'); const q = tx.objectStore(n).count(); q.onsuccess = () => { out[n] = q.result; if (--left === 0) { db.close(); res(out); } }; q.onerror = () => rej(q.error); }
        };
      })`);
    },
    shotsDir: EVIDENCE_DIR,
  };
  return page.init().then(() => page);
}
