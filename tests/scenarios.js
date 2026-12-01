/* 测试角色（Test）的用例：按 04-PRD.md 第 8 节的验收标准独立设计（第 1 步「本地基础」能验的部分）。
   不引用开发的 scenario.js。每条用例调用 ctx.check(ac, 名字, 通过没有, 信息)；
   和 01 的 9.1 不一致、04 规定要用户裁定的，调用 ctx.pending(ac, 名字, 说明)；
   只记观察、不计通过与否的，调用 ctx.info(ac, 名字, 说明)。
   用法见 run.js。
   v0.2（2026-12-01）：按用户 08:52 的裁定和 04 v0.5 的 P5 改预期——N01 是「需识别」（原因「读出来的文字是乱码」、11 页都要识别），58 篇是 49 篇能读出文字、
   9 篇需识别，要识别的页数 168；N18 的页数以网页 pdf.js 数出的 24 页为准（01 里的 26 是 pdftotext 数的）；「检查中」只是检查过程中的临时显示，不算读取状态；
   多于 60 篇按文件名的字符编码顺序取前 60。加：04 v0.5 的 P5「整篇合计」乱码判定的 7 个小 PDF 用例；上一轮报告第 4 节 4 条轻微缺陷的回归检查。 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { launch, PDFTOTEXT, EVIDENCE_DIR } from "./drive.js";
import { classifyDoc, pageStats } from "./p5.js";

export const READ_STATUSES = ["能读出文字", "需识别", "只有题录", "带密码", "已损坏"];
export const STEP_NAMES = ["设置", "上传", "处理", "确认", "看缺口", "看选题", "初稿和导出"];
/* 04 的 P48 ② 原句 */
export const PRIVACY_SENTENCE = "文献只在你的浏览器里解析，只发送给你选定的模型厂商，不上传到别的服务器；关闭页面后，文献正文和分析结果清除，标签和笔记留在你的浏览器里。";
/* 01 的 9.1：需识别的 9 篇 */
export const OCR9 = ["N01", "N17", "N19", "N20", "N21", "N22", "N23", "N24", "N25"];
const MOCK_KEY = "test-key-step1";
const base = f => path.basename(f);
const pre = f => base(f.name || f).slice(0, 3);
const q = s => JSON.stringify(s);

/* ---------- 常用动作 ---------- */
async function toStep2(ctx) {
  const p = ctx.page;
  await p.setSelect('[data-bind="vendor"]', "mock");
  await p.type("#keyIn", MOCK_KEY);
  await p.click('[data-act="test"]');
  const ok = await p.waitFor("document.getElementById('testRes') && document.getElementById('testRes').textContent.indexOf('连接成功') >= 0", 15000);
  if (!ok) throw new Error("测试连接没有成功：" + (await p.text("#testRes")));
  await p.click("#btnNext");
  await p.waitFor("window.fgm.getState().step === 2", 5000);
}
const addFiles = (ctx, list) => ctx.page.files("#fileIn", list);
const waitChecked = (ctx, ms = 240000) => ctx.page.waitFor("window.fgm.getState().checking === 0", ms, 500);
const waitSaved = async ctx => { await ctx.page.waitFor("window.fgm.getState().savePending === false", 5000); await ctx.page.wait(450); };
async function toastsAfter(ctx, n0) { await ctx.page.wait(350); return (await ctx.page.toasts()).slice(n0); }
async function rows(ctx) {
  return ctx.page.eval(`Array.from(document.querySelectorAll('#step2 table tbody tr')).map(tr => ({
    id: tr.dataset.file, name: tr.querySelector('.nm-cell').textContent, title: tr.querySelector('.nm-cell').title,
    size: tr.children[2].textContent, pages: tr.children[3].textContent,
    status: tr.querySelector('.st') ? tr.querySelector('.st').textContent : null,
    reason: tr.querySelector('.st') && tr.querySelector('.st').parentElement.querySelector('.small') ? tr.querySelector('.st').parentElement.querySelector('.small').textContent : '',
    checked: tr.querySelector('input[type=checkbox]').checked, excluded: tr.classList.contains('excluded'),
    buttons: Array.from(tr.querySelectorAll('button')).map(b => b.textContent.trim()) }))`);
}
async function stepper(ctx) {
  return ctx.page.eval("Array.from(document.querySelectorAll('#stepper li')).map(li => ({ text: li.textContent.trim(), cls: li.className }))");
}
async function foot(ctx) {
  return ctx.page.eval("(function(){ var b = document.getElementById('btnNext'); return { text: b.textContent.trim(), disabled: b.disabled, hint: document.getElementById('nextHint').textContent, visible: !b.classList.contains('hidden') }; })()");
}
async function startBtn(ctx) {
  return ctx.page.eval("(function(){ var b = document.querySelector('#step2 [data-act=\"start\"]'); if (!b) return null; var r = b.parentElement; return { text: b.textContent.trim(), disabled: b.disabled, hint: r.querySelector('.small').textContent }; })()");
}
const clickChk = (ctx, id) => ctx.page.click('input[data-bind="chk"][data-id="' + id + '"]');
const fileByPre = (st, prefix) => st.files.find(f => base(f.name).startsWith(prefix));
function parseSize(txt) {
  const m = String(txt).trim().match(/^([\d.]+)\s*(MB|KB|B)$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return m[2] === "MB" ? n * 1048576 : m[2] === "KB" ? n * 1024 : n;
}
function popplerPage(file, n) {
  const r = spawnSync(PDFTOTEXT, ["-enc", "UTF-8", "-f", String(n), "-l", String(n), file, "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return (r.stdout || "").replace(/\f/g, "");
}
const norm = s => String(s || "").replace(/\s+/g, "").toLowerCase();
/* v0.3 的比对方法（主会话 2026-12-01 10:15 定：改方法、门槛 30% 不动、抽页式子不变换页）。
   把 pdftotext 的这一页按每 10 个字符取一段 20 字（不变）。每段分两类：
   正文段——不含数字和数学符号：要在网页这一页的文字里原样找得到（和以前一样）；
   公式段——含数字或数学符号：不要求先后一样，只要网页文字里有连续 20 个字符包含了这一段的 20 个字符中的至少 16 个（按字符和个数算），就算找得到。
   这一页算对得上：① 两类合在一起找得到的比例 ≥ 50%，或 ≥ 3 段且 ≥ 30%（门槛不变）；
                     ② 正文段有 3 段以上的，正文段找得到的比例也要 ≥ 50%（专门用来分辨页码错：换一页，句子就不同了）。
   另有反向对照（block58）：拿网页第 N 页的文字去比相邻页、比别的篇的页，这个方法必须判不过。
   公式段的判定：段里出现数字、运算符、上标、希腊字母、箭头、∑∏∈ 这类数学符号就算。连字符和圆括号不算（英文正文里也有） */
const FORMULA_CHAR = /[0-9\u00b0\u00b2\u00b3\u00b9+=*/^_<>|~$%&@\x5b\x5d{}\u0370-\u03ff\u2032-\u2034\u20d0-\u20ff\u2100-\u214f\u2190-\u2bff\u2300-\u23ff\u25a0-\u25ff]/u;
const BAG_NEED = 16; /* 公式段：网页文字里有一段 20 字包含了这一段 20 个字符中的至少 16 个 */
/* 在 text 里找一个和 chunk 等长的窗口，使它的字符多重集包含 chunk 的字符尽可能多；返回最多包含几个 */
export function bagContainMax(chunk, text) {
  const L = chunk.length; if (!L || text.length < L) return 0;
  const need = new Map(); for (const c of chunk) need.set(c, (need.get(c) || 0) + 1);
  const have = new Map(); let best = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]; have.set(c, (have.get(c) || 0) + 1);
    if (i >= L) { const o = text[i - L]; have.set(o, have.get(o) - 1); }
    if (i >= L - 1) {
      let s = 0; for (const [ch, n] of need) { const h = have.get(ch) || 0; s += h < n ? h : n; }
      if (s > best) { best = s; if (best >= L) break; }
    }
  }
  return best;
}
export function pageMatches(browserText, popplerText) {
  const a = norm(browserText), b = norm(popplerText);
  if (a.length < 20 && b.length < 20) return { ok: true, how: "两边都没有文字（" + a.length + "/" + b.length + "）", detail: null };
  if (a.length < 20 || b.length < 20) return { ok: false, how: "一边几乎没有文字（网页 " + a.length + "，pdftotext " + b.length + "）", detail: null };
  const L = 20;
  let pt = 0, ph = 0, ft = 0, fh = 0, fExact = 0, fBag = 0;
  for (let i = 0; i + L <= b.length; i += 10) {
    const chunk = b.slice(i, i + L);
    if (!/[\p{L}\p{N}]/u.test(chunk)) continue;
    const exact = a.includes(chunk);
    if (FORMULA_CHAR.test(chunk)) {
      ft++;
      if (exact) { fh++; fExact++; } else if (bagContainMax(chunk, a) >= BAG_NEED) { fh++; fBag++; }
    } else { pt++; if (exact) ph++; }
  }
  const total = pt + ft, hit = ph + fh;
  const pct = (x, y) => y ? Math.round(x / y * 100) : 0;
  const detail = { prose: { total: pt, hit: ph }, formula: { total: ft, hit: fh, exact: fExact, bag: fBag }, total, hit, ratio: pct(hit, total), proseRatio: pct(ph, pt) };
  if (total === 0) return { ok: false, how: "pdftotext 这一页没有可比较的文字", detail };
  const proseOk = pt < 3 || ph / pt >= 0.5;
  const ok = (hit / total >= 0.5 || (hit >= 3 && hit / total >= 0.3)) && proseOk;
  const how = "pdftotext 这一页 " + total + " 段 20 字里找到 " + hit + " 段（" + detail.ratio + "%）：正文段 " + ph + "/" + pt + "（" + detail.proseRatio + "%），公式段 " + fh + "/" + ft + "（原样 " + fExact + "、按字符集合 " + fBag + "）" + (proseOk ? "" : "；正文段找到的不到一半，判页码不对");
  return { ok, how, detail };
}
/* 从一页的文字里挑一句（第 1/3 处往后的连续文字）；spanNewline 时挑跨行的一句 */
function pickQuote(text, len, { spanNewline = false } = {}) {
  text = String(text || "");
  const start = Math.floor(text.length / 3);
  if (spanNewline) {
    const idx = text.indexOf("\n", start);
    if (idx > start && idx < text.length - len) { const from = Math.max(0, idx - Math.floor(len / 2)); return text.slice(from, from + len).trim(); }
  }
  for (let i = start; i + len <= text.length; i++) {
    const seg = text.slice(i, i + len);
    if (!seg.includes("\n") && seg.trim().length === len && seg === seg.trim() && /[\p{L}\p{N}]/u.test(seg) && !/[�]/.test(seg)) return seg;
  }
  return text.slice(start, start + len).trim();
}
const pageText = (ctx, id, page) => ctx.page.eval("window.fgm.docText(" + q(id) + "," + page + ")");

/* 独立核对标亮的位置：自己从 IndexedDB 取文件字节、自己用 pdf.js 取文字项坐标、自己找这句话、自己算方块，再和页面上画的 .hl 比 */
async function geometryCheck(ctx, fileId, page, quote) {
  const r = await ctx.page.eval(`(async () => {
    const canvas = document.querySelector('#pageView canvas');
    const cr = canvas.getBoundingClientRect();
    const hls = Array.from(document.querySelectorAll('#pageView .hl')).map(e => { const b = e.getBoundingClientRect(); return { left: b.left - cr.left, top: b.top - cr.top, right: b.right - cr.left, bottom: b.bottom - cr.top }; });
    const idb = await new Promise((res, rej) => { const x = indexedDB.open('fgm.v1'); x.onsuccess = () => res(x.result); x.onerror = () => rej(x.error); });
    const rec = await new Promise((res, rej) => { const g = idb.transaction('docs', 'readonly').objectStore('docs').get(${q(fileId)}); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); });
    const lib = await import('/vendor/pdfjs/pdf.mjs');
    const task = lib.getDocument({ data: rec.bytes.slice(), cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', isEvalSupported: false });
    let boxes = [], found = false, err = null;
    try {
      const doc = await task.promise; const pg = await doc.getPage(${page}); const content = await pg.getTextContent();
      const items = content.items.filter(it => typeof it.str === 'string');
      const base = pg.getViewport({ scale: 1 }); const scale = canvas.width / base.width; const vp = pg.getViewport({ scale });
      let full = ''; const spans = [];
      for (const it of items) { spans.push({ start: full.length, end: full.length + it.str.length, it }); full += it.str + ' '; }
      let nfull = ''; const nmap = [];
      for (let i = 0; i < full.length; i++) { const c = full[i]; if (/\\s/.test(c)) continue; nfull += c.toLowerCase(); nmap.push(i); }
      const nq = ${q(quote)}.replace(/\\s+/g, '').toLowerCase();
      const pos = nfull.indexOf(nq);
      if (pos >= 0) {
        found = true;
        const from = nmap[pos], to = nmap[pos + nq.length - 1] + 1;
        for (const s of spans) {
          if (s.end <= from || s.start >= to || !s.it.str.length) continue;
          const f = Math.max(from, s.start) - s.start, t = Math.min(to, s.end) - s.start;
          const w = s.it.width || 0; const x0 = (s.it.transform[4] || 0) + w * f / s.it.str.length, x1 = (s.it.transform[4] || 0) + w * t / s.it.str.length;
          const y = s.it.transform[5] || 0; const h = s.it.height || Math.hypot(s.it.transform[2] || 0, s.it.transform[3] || 0) || 10;
          const p1 = vp.convertToViewportPoint(x0, y + h), p2 = vp.convertToViewportPoint(x1, y);
          boxes.push({ left: Math.min(p1[0], p2[0]), top: Math.min(p1[1], p2[1]), right: Math.max(p1[0], p2[0]), bottom: Math.max(p1[1], p2[1]) });
        }
      }
    } catch (e) { err = String((e && e.message) || e); }
    try { task.destroy(); } catch (e) {} idb.close();
    return { found, boxes, hls, err, canvas: { w: cr.width, h: cr.height } };
  })()`);
  const tol = 3;
  let matched = 0;
  const unmatched = [];
  for (const h of r.hls) {
    const cx = (h.left + h.right) / 2, cy = (h.top + h.bottom) / 2;
    if (r.boxes.some(b => cx >= b.left - tol && cx <= b.right + tol && cy >= b.top - tol && cy <= b.bottom + tol)) matched++; else unmatched.push(h);
  }
  const allInside = r.hls.every(h => h.left >= -2 && h.top >= -2 && h.right <= r.canvas.w + 2 && h.bottom <= r.canvas.h + 2);
  const linesMine = new Set(r.boxes.map(b => Math.round(b.top))).size, linesHl = new Set(r.hls.map(h => Math.round(h.top))).size;
  const covered = r.boxes.every(b => r.hls.some(h => (h.left + h.right) / 2 >= b.left - tol && (h.left + h.right) / 2 <= b.right + tol && (h.top + h.bottom) / 2 >= b.top - tol && (h.top + h.bottom) / 2 <= b.bottom + tol));
  return { found: r.found, matched, allInside, covered, detail: { mine: r.boxes.length, page: r.hls.length, matched, linesMine, linesHl, covered, err: r.err, canvas: r.canvas } };
}

/* 打开原文栏、等页面画出来 */
async function openReaderWait(ctx, opts, ms = 30000) {
  await ctx.page.eval("window.fgm.openReader(" + q(opts) + ")");
  await ctx.page.waitFor("document.querySelector('#pageView canvas') !== null || document.querySelector('#pageView .page-msg') !== null", ms);
  await ctx.page.wait(450);
}
const readerInfo = ctx => ctx.page.eval("(function(){ return { pg: document.getElementById('pgInfo').textContent, title: document.getElementById('readerTitle').textContent, note: document.getElementById('readerNote').textContent, hl: document.querySelectorAll('#pageView .hl').length, canvas: !!document.querySelector('#pageView canvas'), view: document.getElementById('pageView').textContent.slice(0, 120), prev: document.getElementById('pgPrev').disabled, next: document.getElementById('pgNext').disabled }; })()");

/* 关掉当前标签页、新开一个（关掉时会记「已关闭」，新开的从空清单开始），顺便验 AC49 ③ 和 AC20 前一半 */
async function freshPage(ctx, tag) {
  const old = ctx.page;
  await waitSaved(ctx);
  await ctx.browser.closePage(old);
  await new Promise(r => setTimeout(r, 900));
  /* 无头 Edge 在浏览器崩溃过一次的配置里，关掉唯一的标签页后会自己把刚关的网页再开出来（Chrome 不会）。
     那个页面会把清单接着用下去，所以先把它（们）关掉再开新页面；这是测试环境的怪癖，记一条 INFO */
  let reopened = 0;
  for (let i = 0; i < 6; i++) {
    const extra = (await ctx.browser.listPages()).filter(t => !/^about:blank/.test(t.url));
    if (!extra.length) break;
    reopened += extra.length;
    for (const t of extra) { const pg = await ctx.browser.openById(t.id); await pg.goto("about:blank"); await pg.wait(200); await ctx.browser.closePage(pg); }
    await new Promise(r => setTimeout(r, 900));
  }
  if (reopened) ctx.info("RUN", "关掉标签页以后，无头 " + ctx.name + " 自己又开出了 " + reopened + " 个网页标签（崩溃恢复的配置才有），已经关掉；不影响被测的网页");
  const np = await ctx.browser.newPage(ctx.url + "?mock=1");
  ctx.allPages.push(np);
  await np.waitForReady();
  await np.wait(600);
  ctx.page = np;
  const st = await np.state();
  const counts = await np.idbCounts();
  const flags = await np.eval("JSON.parse(localStorage.getItem('fgm.flags.v1') || '{}')");
  const settings = await np.eval("localStorage.getItem('fgm.settings.v1')");
  if (tag === "first") {
    await np.shot("AC49-" + ctx.name + "-closed-then-reopen.png");
    const drawerText = await np.eval("(document.getElementById('drawerBody') || {}).textContent || ''");
    ctx.check("AC49", "③关掉标签页再打开：回到第 1 步，清单为空（文献清单里写「清单是空的」）", st.step === 1 && st.files.length === 0 && /清单是空的/.test(drawerText), "step=" + st.step + " files=" + st.files.length + "；" + drawerText.slice(0, 40));
    ctx.check("AC49", "③关掉标签页再打开：本机 IndexedDB 里的文献（docs）已清空，剩 " + counts.docs + " 条", counts.docs === 0, JSON.stringify(counts));
    ctx.check("AC20", "关闭页面后再打开：上一次的文献正文已从本机删除、不再出现（docs 为 0、清单为空）", counts.docs === 0 && st.files.length === 0);
    ctx.check("AC49", "③关闭时页面记下了「已关闭」（flags.closed 在新页面里已被复位为 false，说明清除走的是 P14 方案一的分支）", flags.closed === false, JSON.stringify(flags));
    ctx.check("AC20", "关闭后再打开：Key 还在（设置保留，不是正文）", st.settings.hasKey && st.settings.keyLength === MOCK_KEY.length, JSON.stringify(st.settings));
    ctx.info("AC20", "「标签和笔记仍在」要等第四组（文献管理）做完再验；这一步只能验前一半");
    ctx.info("AC20", "设置（Key）留在 localStorage：" + (settings ? "有记录（不打印内容）" : "没有"));
  } else {
    ctx.info("RUN", "新开标签页（" + tag + "）：step=" + st.step + "，files=" + st.files.length + "，docs=" + counts.docs);
  }
  await toStep2(ctx);
}

/* ---------- 1. 第 1 屏「设置」：步骤条、下一步、按钮名、文献数据去向、文献清单 ---------- */
async function blockStep1(ctx) {
  const p = ctx.page;
  await p.goto(ctx.url + "?mock=1");
  await p.waitForReady();
  ctx.info("RUN", "网页版本：" + (await p.eval("window.fgm.version")) + "，导航类型：" + (await p.navType()));
  const steps = await stepper(ctx);
  ctx.check("AC45", "步骤条列出 7 步，名字和 4.1 一致（设置、上传、处理、确认、看缺口、看选题、初稿和导出）", steps.length === 7 && steps.every((s, i) => s.text === (i + 1) + " " + STEP_NAMES[i]), steps.map(s => s.text).join(" / "));
  ctx.check("AC45", "打开网页就在第 1 步：第 1 步标成当前，其它没有标成已完成", steps[0].cls.includes("cur") && steps.slice(1).every(s => !/done|cur/.test(s.cls)), steps.map(s => s.cls).join(","));
  const f0 = await foot(ctx);
  ctx.check("AC45", "「测试连接」没成功时「下一步」不可点，旁边写明还差什么（ER07）", f0.text === "下一步" && f0.disabled && /测试连接/.test(f0.hint), JSON.stringify(f0));
  const btns = await p.eval("Array.from(document.querySelectorAll('#step1 button, #top button, #wizardFoot button')).map(b => b.textContent.trim())");
  for (const n of ["测试连接", "显示", "清除 Key", "下一步", "文献清单"]) ctx.check("AC45", "第 1 屏有按钮「" + n + "」", btns.includes(n), btns.join(" / "));
  ctx.check("AC45", "第 1 屏有「还没有 Key？」", (await p.text("#step1 summary")) === "还没有 Key？", String(await p.text("#step1 summary")));
  ctx.check("AC45", "第 1 屏写明「Key 只保存在你的电脑上，可随时修改或清除」（4.2 ⑤）", /Key 只保存在你的电脑上，可随时修改或清除/.test(await p.text("#step1")));
  ctx.check("AC45", "Key 填写框默认用圆点掩住（P48 ④）", (await p.eval("document.getElementById('keyIn').type")) === "password");
  for (let n = 2; n <= 7; n++) { await p.click("#stepper li:nth-child(" + n + ")"); await p.wait(60); }
  ctx.check("AC45", "还没走到的地方（第 2 至 7 步）点步骤条不会跳过去", (await p.state()).step === 1);
  await p.shot("AC45-" + ctx.name + "-step1-before-test.png");
  /* AC46 文献清单 */
  await p.click("#btnLib"); await p.wait(350);
  const dr = await p.eval("({ on: document.getElementById('drawer').classList.contains('on'), text: document.getElementById('drawerBody').textContent })");
  ctx.check("AC46", "第 1 屏能打开文献清单（空清单时写「清单是空的」）", dr.on && /清单是空的/.test(dr.text), dr.text.slice(0, 60));
  await p.shot("AC46-" + ctx.name + "-drawer-step1.png");
  await p.click("#drawerClose"); await p.wait(300);
  ctx.check("AC46", "文献清单的抽屉能关", !(await p.eval("document.getElementById('drawer').classList.contains('on')")));
  /* AC20 文献数据去向的那句话 */
  const priv = await p.text("#privacy");
  ctx.check("AC20", "页面固定位置（底部）能看到文献数据去向的那句话，和 P48 ② 原句逐字一致", priv.trim() === PRIVACY_SENTENCE && await p.visible("#privacy") && (await p.eval("getComputedStyle(document.getElementById('privacy')).position")) === "fixed", priv);
  await p.shotRect("#privacy", "AC20-" + ctx.name + "-privacy-sentence.png");
  /* AC67 静态：页面里的 script 标签 */
  const scripts = await p.eval("Array.from(document.scripts).map(s => s.src || '(inline)')");
  ctx.check("AC67", "页面源码里的 <script> 只有本仓库的 app/main.js，没有别的", scripts.length === 1 && scripts[0].endsWith("/app/main.js"), scripts.join(","));
  /* 测试连接 → 下一步 */
  await p.setSelect('[data-bind="vendor"]', "mock");
  ctx.info("AC45", "没填 Key 时「测试连接」" + ((await p.eval("document.querySelector('[data-act=\"test\"]').disabled")) ? "不可点" : "可以点") + "（4.2 只规定测试成功后「下一步」才可以点）");
  await p.type("#keyIn", MOCK_KEY);
  const tb = await p.eval("(function(){ var b = document.querySelector('[data-act=\"test\"]'); return { text: b.textContent.trim(), disabled: b.disabled }; })()");
  ctx.check("AC45", "选了模拟接口、填了 Key 以后「测试连接」可以点", tb.text === "测试连接" && !tb.disabled, JSON.stringify(tb));
  await p.click('[data-act="keyShow"]');
  const shown = await p.eval("(function(){ return { type: document.getElementById('keyIn').type, btn: document.querySelector('[data-act=\"keyShow\"]').textContent.trim(), value: document.getElementById('keyIn').value }; })()");
  ctx.check("AC45", "点「显示」后 Key 以文字显示，按钮变成「隐藏」", shown.type === "text" && shown.btn === "隐藏" && shown.value === MOCK_KEY, JSON.stringify(shown));
  await p.click('[data-act="keyShow"]');
  await p.click('[data-act="test"]');
  const okTest = await p.waitFor("document.getElementById('testRes') && document.getElementById('testRes').textContent.indexOf('连接成功') >= 0", 15000);
  ctx.check("AC45", "点「测试连接」成功（显示连接成功）", okTest, await p.text("#testRes"));
  const f1 = await foot(ctx);
  ctx.check("AC45", "测试成功后「下一步」可以点，旁边不再写还差什么", f1.text === "下一步" && !f1.disabled && f1.hint === "", JSON.stringify(f1));
  await p.shot("AC45-" + ctx.name + "-step1-tested.png");
  await p.click("#btnNext");
  await p.waitFor("window.fgm.getState().step === 2", 5000);
  const steps2 = await stepper(ctx);
  ctx.check("AC45", "点「下一步」到第 2 步：步骤条上第 1 步标成已完成、第 2 步是当前", steps2[0].cls.includes("done") && steps2[1].cls.includes("cur") && steps2.slice(2).every(s => !/done|cur/.test(s.cls)), steps2.map(s => s.cls).join(","));
  ctx.check("AC45", "第 2 步的标题是「2 上传」", (await p.text("#step2 h1")) === "2 上传", String(await p.text("#step2 h1")));
  await p.shot("AC45-" + ctx.name + "-step2-stepper.png");
  const btns2 = await p.eval("Array.from(document.querySelectorAll('#step2 button')).map(b => b.textContent.trim())");
  ctx.info("AC45", "清单为空时第 2 屏的按钮只有：" + btns2.join(" / ") + "（「开始分析」要加入文件以后才出现，下面加了文件再核）");
  ctx.check("AC45", "第 2 屏有拖放区和「选择 PDF 文件」按钮（4.3：拖进页面或点选）", await p.visible("#drop") && btns2.includes("选择 PDF 文件"));
  const s0 = await startBtn(ctx);
  ctx.info("AC77", "清单为空时不显示「开始分析」按钮（" + (s0 ? JSON.stringify(s0) : "没有这个按钮") + "）；不足 2 篇时按钮不可点的检查在 AC31、AC77 两段里做");
  const f2 = await foot(ctx);
  ctx.info("AC45", "第 2 步页脚的「下一步」：" + (f2.visible ? "显示（" + f2.text + "）" : "不显示；这一步的出口是「开始分析」（4.3 出口）") + "，旁边写「" + f2.hint + "」");
  /* 往回走 */
  await p.click("#stepper li:nth-child(1)"); await p.wait(200);
  ctx.check("AC45", "做过的步骤可以点回去看（第 2 步 → 第 1 步）", (await p.state()).step === 1);
  ctx.check("AC45", "回到第 1 步时 Key 还在填写框里（圆点掩住）", (await p.state()).settings.hasKey && (await p.eval("document.getElementById('keyIn').type")) === "password");
  await p.click("#stepper li:nth-child(2)"); await p.wait(200);
  ctx.check("AC45", "再点回第 2 步", (await p.state()).step === 2);
  for (let n = 3; n <= 7; n++) { await p.click("#stepper li:nth-child(" + n + ")"); await p.wait(60); }
  ctx.check("AC45", "第 3 至 7 步还没走到，点了不跳", (await p.state()).step === 2);
  ctx.info("AC46", "第 4 至 7 屏在第 1 开发步还走不到（步骤条不可点、没有入口），等第 4 开发步做完再验");
}

/* ---------- 2. 58 篇样本：AC01、AC02、AC79 ---------- */
async function block58(ctx) {
  const p = ctx.page;
  const t0 = Date.now();
  await addFiles(ctx, ctx.samples);
  const listed = await p.waitFor("document.querySelectorAll('#step2 table tbody tr').length === 58", 20000);
  await p.shot("AC02-" + ctx.name + "-58-checking.png");
  const stC = await p.state();
  ctx.check("AC01", "一次选入 58 个 PDF，清单马上列出 58 条（先显示检查中）", listed && stC.files.length === 58, "行数 " + stC.files.length);
  ctx.info("AC79", "检查进行中时读取状态一栏暂时显示「检查中」的行数：" + stC.files.filter(f => f.checking).length + "（用户 2026-12-01 08:52 已裁定：「检查中」只是检查过程中的临时显示，不算第六种读取状态）");
  const done = await waitChecked(ctx, 300000);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  ctx.check("AC01", "58 个 PDF 全部检查完，用时 " + secs + " 秒", done);
  const st = await p.state();
  const r = await rows(ctx);
  ctx.check("AC01", "清单显示 58 条", r.length === 58 && st.files.length === 58 && st.files.every(f => !f.checking), "行数 " + r.length);
  const heads = await p.eval("Array.from(document.querySelectorAll('#step2 table thead th')).map(th => th.textContent.trim())");
  ctx.check("AC01", "清单每条有文件名、大小、页数、读取状态几栏", ["文件名", "大小", "页数", "读取状态"].every(h => heads.includes(h)), heads.join(" / "));
  ctx.check("AC01", "每条前面有勾选框，默认勾选", r.every(x => x.checked));
  ctx.check("AC01", "每条都有文件名（和样本文件名一致）", r.every(x => x.name === x.title) && ctx.samples.every(f => r.some(x => x.name === base(f))));
  const sizeMap = Object.fromEntries(ctx.samples.map(f => [base(f), fs.statSync(f).size]));
  let sizeOk = 0; const sizeBad = [];
  for (const x of r) {
    const real = sizeMap[x.name]; const d = parseSize(x.size);
    const tol = x.size.includes("MB") ? (parseFloat(x.size) >= 10 ? 0.5 * 1048576 : 0.05 * 1048576 + 1) : 513;
    if (d !== null && Math.abs(d - real) <= tol) sizeOk++; else sizeBad.push(x.name.slice(0, 4) + "：" + x.size + " 对 " + real + " 字节");
  }
  ctx.check("AC01", "每条的大小和文件实际大小相符（按显示精度的四舍五入）", sizeOk === 58, sizeOk + "/58" + (sizeBad.length ? "；不符：" + sizeBad.join("; ") : "") + "；例 W09 显示 " + r.find(x => x.name.startsWith("W09")).size);
  ctx.check("AC01", "每条都显示了页数（数字）", r.every(x => /^\d+$/.test(x.pages.trim())), r.filter(x => !/^\d+$/.test(x.pages)).map(x => x.name).join(","));
  const kpi = await p.text("#step2 .kpis");
  ctx.check("AC01", "清单上方显示「58 已加入」", /58\s*已加入/.test(kpi), kpi);
  const vocab = [...new Set(r.map(x => x.status))];
  ctx.check("AC79", "58 篇清单里出现的读取状态用词都在五种之内（" + vocab.join(" / ") + "）", vocab.every(v => READ_STATUSES.includes(v)));
  ctx.check("AC01", "读取状态的用词只有五种", vocab.every(v => READ_STATUSES.includes(v)));
  await p.eval("window.scrollTo(0, 0)"); await p.wait(200);
  await p.shot("AC01-" + ctx.name + "-58-top.png");
  const cl = await p.clips("AC01-" + ctx.name + "-58-list");
  ctx.info("AC01", "58 条清单的长页面分段截图 " + cl.names.length + " 张，整页高 " + cl.full + " 像素");
  /* AC02：状态对照 01 的 9.1。用户 2026-12-01 08:52 裁定 N01「需识别」（04 v0.5 的 P5 加了整篇合计的乱码判定），
     预期 49 篇能读出文字、9 篇需识别（N01、N17、N19 至 N25），要识别的页数 168 */
  const byPre = Object.fromEntries(st.files.map(f => [pre(f), f]));
  const mism = [];
  for (const [k, f] of Object.entries(byPre)) {
    const exp = OCR9.includes(k) ? "需识别" : "能读出文字";
    if (f.status !== exp) mism.push(k + "：01 的 9.1 预期「" + exp + "」，网页判定「" + f.status + "」");
  }
  const ocrFiles = st.files.filter(f => f.status === "需识别");
  const nReadable = st.files.filter(f => f.status === "能读出文字").length;
  ctx.info("AC02", "网页判定：能读出文字 " + nReadable + " 篇，需识别 " + ocrFiles.length + " 篇（" + ocrFiles.map(f => pre(f) + "「" + f.reason + "」").join(",") + "）；01 的 9.1：49 篇 / 9 篇（N01、N17、N19 至 N25）");
  ctx.check("AC02", "58 篇的读取状态都和 01 的 9.1 一致：49 篇能读出文字、9 篇需识别（N01、N17、N19 至 N25）", mism.length === 0 && nReadable === 49 && ocrFiles.length === 9, mism.length + " 处不一致" + (mism.length ? "：" + mism.join("; ") : "") + "；能读出文字 " + nReadable + "，需识别 " + ocrFiles.length);
  ctx.check("AC02", "需识别的每篇都写明原因（P5 的两种写法）", ocrFiles.every(f => ["每一页都是图片", "读出来的文字是乱码"].includes(f.reason)), ocrFiles.map(f => pre(f) + "=" + f.reason).join("; "));
  ctx.check("AC79", "需识别的原因用词只有「每一页都是图片」「读出来的文字是乱码」两种", ocrFiles.every(f => ["每一页都是图片", "读出来的文字是乱码"].includes(f.reason)));
  const scan8 = Object.entries(byPre).filter(([k]) => /^N(17|19|2[0-5])$/.test(k));
  ctx.check("AC02", "8 篇扫描件 N17、N19 至 N25 的原因都是「每一页都是图片」，和 01 一致", scan8.every(([, f]) => f.status === "需识别" && f.reason === "每一页都是图片"), scan8.map(([, f]) => pre(f) + "=" + f.status + "「" + f.reason + "」").join("; "));
  ctx.check("AC02", "N01「需识别」、原因「读出来的文字是乱码」、11 页都按要识别算（用户 08:52 裁定；04 v0.5 的 P5 整篇合计那一条）", byPre.N01.status === "需识别" && byPre.N01.reason === "读出来的文字是乱码" && byPre.N01.ocrPageCount === 11 && byPre.N01.pageCount === 11, "status=" + byPre.N01.status + " reason=" + byPre.N01.reason + " ocrPageCount=" + byPre.N01.ocrPageCount + " pageCount=" + byPre.N01.pageCount);
  const scanPages = scan8.reduce((s, [, f]) => s + f.pageCount, 0);
  const ocrPagesTotal = ocrFiles.reduce((s, f) => s + f.pageCount, 0);
  const ocrPagesSum = ocrFiles.reduce((s, f) => s + f.ocrPageCount, 0);
  ctx.info("AC02", "8 篇扫描件页数合计 " + scanPages + "（01 写的是 157）；9 篇需识别的页数合计 " + ocrPagesTotal + "（157 加 N01 的 11 页 = 168），要识别的页数加总 " + ocrPagesSum);
  ctx.check("AC02", "需识别的页数合计 168（8 篇扫描件 157 页加 N01 的 11 页，每一页都要识别）", scanPages === 157 && ocrPagesTotal === 168 && ocrPagesSum === 168, "scan8=" + scanPages + " ocrPagesTotal=" + ocrPagesTotal + " ocrPageCount 加总=" + ocrPagesSum);
  const kpi58 = await p.text("#step2 .kpis");
  ctx.check("AC01", "清单上方显示「58 已加入 58 已勾选 49 能读出文字 9 需识别」", /58\s*已加入/.test(kpi58) && /49\s*能读出文字/.test(kpi58) && /9\s*需识别/.test(kpi58), kpi58);
  const part = st.files.filter(f => f.status === "能读出文字" && f.ocrPageCount > 0);
  ctx.info("AC02", "能读出文字但只有部分页需识别的：" + (part.length ? part.map(f => pre(f) + " 有 " + f.ocrPageCount + " 页需识别，清单里写「" + (r.find(x => x.id === f.id) || {}).reason + "」").join("; ") : "无") + "（01 没有逐页统计，不算不一致）");
  ctx.check("AC02", "只有一部分页读不出的，清单里写「有 N 页需识别」（P5、ER06）", part.every(f => /有 \d+ 页需识别/.test((r.find(x => x.id === f.id) || {}).reason || "")));
  await p.shotRect("tr[data-file='" + byPre.N01.id + "']", "AC02-" + ctx.name + "-N01-row.png");
  await p.shotRect("tr[data-file='" + byPre.N17.id + "']", "AC02-" + ctx.name + "-N17-row.png");
  await p.shotRect("tr[data-file='" + byPre.W08.id + "']", "AC02-" + ctx.name + "-W08-row.png");
  /* AC02：页数对照 pdftotext（独立参照）和 01 */
  const ref = Object.fromEntries(ctx.poppler.files.map(x => [x.name, x]));
  const pageMis = [];
  let pagesSum = 0, sameAsPoppler = 0;
  for (const f of st.files) {
    pagesSum += f.pageCount;
    const rf = ref[base(f.name)];
    if (rf && rf.pageCount === f.pageCount) sameAsPoppler++; else pageMis.push(pre(f) + "：网页 " + f.pageCount + " 页，pdftotext " + (rf ? rf.pageCount : "?") + " 页");
  }
  ctx.info("AC02", "页数合计：网页 " + pagesSum + "，pdftotext " + ctx.poppler.summary.totalPages + "，01 写的 1949；和 pdftotext 逐篇一致 " + sameAsPoppler + "/58" + (pageMis.length ? "；不同的是：" + pageMis.join("; ") : ""));
  /* 用户 2026-12-01 08:52 裁定：N18 的页数以网页里 pdf.js 数出的 24 页为准（01 的 9.1 写的 26 是 pdftotext 数的），不算缺陷 */
  ctx.check("AC02", "页数合计 1947，N18 是 24 页（用户 08:52 裁定以 pdf.js 为准；pdftotext 数的是 26 页）；和 pdftotext 不同的只有 N18", pagesSum === 1947 && byPre.N18.pageCount === 24 && sameAsPoppler === 57 && pageMis.length === 1 && /^N18：/.test(pageMis[0]), "pagesSum=" + pagesSum + " N18=" + byPre.N18.pageCount + " 和 pdftotext 一致 " + sameAsPoppler + "/58" + (pageMis.length ? "；" + pageMis.join("; ") : ""));
  const longest = [...st.files].sort((a, b) => b.pageCount - a.pageCount).slice(0, 3).map(f => pre(f) + "=" + f.pageCount);
  ctx.check("AC02", "最长的三篇是 W05、W01、W03，页数 157、140、131（01 的 9.1）", longest.join(",") === "W05=157,W01=140,W03=131", longest.join(","));
  /* AC02：对能读出文字的每篇各抽 1 页核对页码（网页第 N 页的文字 对 pdftotext 第 N 页）。v0.3：比对方法见 pageMatches。
     加反向对照：同一段网页文字去比 pdftotext 的相邻页（最后一页比前一页）和另一篇抽的那一页，新方法必须都判不过 */
  const readable = st.files.filter(f => f.status === "能读出文字");
  const samplePage = (f, i) => { const n = f.pageCount; return pre(f) === "W05" ? n : 1 + ((i * 37 + 11) % n); };
  const bad = []; let checked = 0; const detail = []; const reverse = []; const reverseBad = []; const reverseSame = [];
  for (let i = 0; i < readable.length; i++) {
    const f = readable[i];
    const file = ctx.samples.find(x => base(x) === base(f.name));
    const pg = samplePage(f, i);
    const mine = popplerPage(file, pg);
    const web = await pageText(ctx, f.id, pg);
    const m = pageMatches(web, mine);
    checked++;
    detail.push({ file: base(f.name), page: pg, ok: m.ok, how: m.how, detail: m.detail, webChars: (web || "").length, pdftotextChars: mine.replace(/\s/g, "").length });
    if (!m.ok) bad.push(pre(f) + " 第 " + pg + " 页：" + m.how);
    /* 反向对照 */
    const adjPg = pg < f.pageCount ? pg + 1 : pg - 1;
    const rAdj = pageMatches(web, popplerPage(file, adjPg));
    const j = (i + 1) % readable.length; const g = readable[j]; const gFile = ctx.samples.find(x => base(x) === base(g.name)); const gPg = samplePage(g, j);
    const rOther = pageMatches(web, popplerPage(gFile, gPg));
    /* 反向对照里判成了「对得上」的，再用同一方法比 pdftotext 自己的这两页：pdftotext 两页互比也对得上的，说明这两页文字本来就大致相同
       （例如连续两张只差几个数的回归表），这一对对照是退化的，单独记下，不算方法分辨不出页码错；互比判不过的才算方法失败 */
    const degenerate = rAdj.ok && pageMatches(mine, popplerPage(file, adjPg)).ok;
    const degenerateOther = rOther.ok && pageMatches(mine, popplerPage(gFile, gPg)).ok;
    reverse.push({ file: base(f.name), webPage: pg, adjacentPage: adjPg, adjacentOk: rAdj.ok, adjacentHow: rAdj.how, adjacentDegenerate: degenerate, otherFile: base(g.name), otherPage: gPg, otherOk: rOther.ok, otherHow: rOther.how, otherDegenerate: degenerateOther });
    if (rAdj.ok && !degenerate) reverseBad.push(pre(f) + " 网页第 " + pg + " 页 对 pdftotext 第 " + adjPg + " 页：判成了对得上，而 pdftotext 这两页互比是分得开的（" + rAdj.how + "）");
    if (rAdj.ok && degenerate) reverseSame.push(pre(f) + " 第 " + pg + " 页和第 " + adjPg + " 页：" + rAdj.how);
    if (rOther.ok && !degenerateOther) reverseBad.push(pre(f) + " 网页第 " + pg + " 页 对 " + pre(g) + " 第 " + gPg + " 页：判成了对得上（" + rOther.how + "）");
    if (rOther.ok && degenerateOther) reverseSame.push(pre(f) + " 第 " + pg + " 页和 " + pre(g) + " 第 " + gPg + " 页本来就大致相同：" + rOther.how);
  }
  fs.writeFileSync(path.join(ctx.evidence, "AC02-" + ctx.name + "-page-spot-check.json"), JSON.stringify(detail, null, 1), "utf8");
  fs.writeFileSync(path.join(ctx.evidence, "AC02-" + ctx.name + "-page-spot-check-reverse.json"), JSON.stringify(reverse, null, 1), "utf8");
  const ratios = detail.map(d => d.detail ? d.detail.ratio : null).filter(x => x !== null);
  const proseRatios = detail.map(d => d.detail ? d.detail.proseRatio : null).filter(x => x !== null);
  const lowest = [...detail].filter(d => d.detail).sort((x, y) => x.detail.ratio - y.detail.ratio).slice(0, 3).map(d => d.file.slice(0, 3) + " 第 " + d.page + " 页 " + d.detail.ratio + "%（正文段 " + d.detail.proseRatio + "%）");
  ctx.check("AC02", "对能读出文字的 " + readable.length + " 篇各抽 1 页核对页码（v0.3 的比对方法：正文段原样找、公式段按字符集合找，门槛不变）：网页第 N 页和 pdftotext 第 N 页对得上（每页 " + Math.min(...ratios) + "% 至 " + Math.max(...ratios) + "%，中位 " + ratios.sort((x, y) => x - y)[Math.floor(ratios.length / 2)] + "%；正文段最低 " + Math.min(...proseRatios) + "%）", bad.length === 0, checked + " 篇核对，" + (bad.length ? bad.length + " 篇对不上：" + bad.join("; ") : "全部对得上") + "；比例最低的三篇：" + lowest.join("、") + "；明细 AC02-" + ctx.name + "-page-spot-check.json");
  const nAdjOk = reverse.filter(r => r.adjacentOk).length, nOtherOk = reverse.filter(r => r.otherOk).length;
  ctx.check("AC02", "反向对照：拿网页第 N 页的文字去比 pdftotext 的相邻页（" + readable.length + " 次）和另一篇抽的那一页（" + readable.length + " 次），新方法必须都判不过（分辨得出页码错）；判成对得上、但 pdftotext 这两页互比也对得上的（两页本来就大致相同）单独记，不算", reverseBad.length === 0 && reverse.length === readable.length, reverse.length * 2 + " 次对照：相邻页判成对得上 " + nAdjOk + " 次、别的篇 " + nOtherOk + " 次；其中两页本来就近乎相同的 " + (nAdjOk + nOtherOk - reverseBad.length) + " 次，方法分辨不出的 " + reverseBad.length + " 次" + (reverseBad.length ? "：" + reverseBad.join("; ") : "") + (reverseSame.length ? "；本来就大致相同的：" + reverseSame.join("; ") : "") + "；明细 AC02-" + ctx.name + "-page-spot-check-reverse.json");
  /* AC02：N01 按 P5（04 v0.5）的判定规则核对一次（用网页读出来的逐页文字，规则用测试自己写的 p5.js）
     按页看 N01 没有一页乱码（坏字符占非空白不到一半）、汉字 0；按整篇合计，字母数字汉字以外的字符占非空白三成以上 → 整篇乱码 */
  const n01 = byPre.N01;
  const n01pages = [];
  for (let i = 1; i <= n01.pageCount; i++) n01pages.push(await pageText(ctx, n01.id, i));
  const n01c = classifyDoc(n01pages);
  const n01t = n01c.total;
  const n01Info = { 网页状态: n01.status, 网页原因: n01.reason, 网页要识别的页数: n01.ocrPageCount, 网页页数: n01.pageCount, 按P5独立判定: n01c.status + (n01c.reason ? "（" + n01c.reason + "，by=" + n01c.by + "）" : ""), 按页看乱码页数: n01c.nGarbled, 按页看读不出页数: n01c.nNoText + n01c.nFew, 非空白字符: n01t.nonWS, 可读字符: n01t.readable, 汉字: n01t.cjk, 标点符号: n01t.punct, 坏字符: n01t.bad, 替换符: n01pages.reduce((s, t) => s + pageStats(t).repl, 0), 私有区: n01pages.reduce((s, t) => s + pageStats(t).pua, 0), 控制字符: n01pages.reduce((s, t) => s + pageStats(t).ctrl, 0), 坏字符占非空白: (n01t.bad / n01t.nonWS).toFixed(4), 标点占非空白: (n01t.punct / n01t.nonWS).toFixed(4), 整篇符号数: n01t.symbol, 整篇符号占非空白: n01c.symbolRatio.toFixed(4), 依据: "04 v0.5 的 P5：整篇合计，非空白字符里字母、数字、汉字以外的字符占到三成以上，也算乱码；用户 2026-12-01 08:52 裁定" };
  fs.writeFileSync(path.join(ctx.evidence, "AC02-" + ctx.name + "-N01-p5-check.json"), JSON.stringify({ ...n01Info, 每页: n01pages.map(t => pageStats(t)) }, null, 1));
  ctx.check("AC02", "N01 按 P5（04 v0.5）独立核对：网页读出的文字按「整篇合计三成以上」判也是「需识别」（原因「读出来的文字是乱码」，整篇符号占非空白 " + n01c.symbolRatio.toFixed(3) + "，坏字符占 " + (n01t.bad / n01t.nonWS).toFixed(3) + "，汉字 " + n01t.cjk + "；按页看乱码页 " + n01c.nGarbled + "），网页显示「" + n01.status + "」、要识别 " + n01.ocrPageCount + " 页", n01c.status === n01.status && n01c.reason === n01.reason && n01c.by === "whole" && n01.ocrPageCount === 11, JSON.stringify(n01Info));
  /* 8 篇扫描件按 P5 独立核对：每一页都读不出（按页判出来，原因是「每一页都是图片」） */
  let scanOk = 0;
  for (const [k, f] of Object.entries(byPre)) {
    if (!/^N(17|19|2[0-5])$/.test(k)) continue;
    const pages = []; for (let i = 1; i <= f.pageCount; i++) pages.push(await pageText(ctx, f.id, i));
    const c = classifyDoc(pages);
    if (c.status === "需识别" && c.nGarbled === 0 && c.by === "page" && c.reason === "每一页都是图片") scanOk++; else ctx.info("AC02", k + " 按 P5 独立判定：" + c.status + " " + c.reason + " by=" + c.by);
  }
  ctx.check("AC02", "8 篇扫描件按 P5 独立核对：每一页都读不出文字（不到 50 个可读字符），按页判「需识别」、原因「每一页都是图片」", scanOk === 8, scanOk + "/8");
  /* 能读出文字的 49 篇：用网页读出的全部页文字按 P5 重算一遍，整篇符号都不到三成（新规则没有把正常的篇误判成乱码） */
  let under30 = 0; const overList = []; const ratioList = [];
  for (const f of readable) {
    const pages = []; for (let i = 1; i <= f.pageCount; i++) pages.push(await pageText(ctx, f.id, i));
    const c = classifyDoc(pages);
    ratioList.push(pre(f) + "=" + c.symbolRatio.toFixed(3));
    if (c.by === null && c.status === "能读出文字") under30++; else overList.push(pre(f) + " 判成「" + c.status + "」by=" + c.by + " 整篇符号占 " + c.symbolRatio.toFixed(3));
  }
  const ratiosSorted = [...ratioList].sort((a, b) => Number(b.split("=")[1]) - Number(a.split("=")[1]));
  ctx.check("AC02", "能读出文字的 " + readable.length + " 篇按 P5 独立重算：整篇符号都不到三成，没有一篇被判成乱码（新规则没有误报）", readable.length === 49 && under30 === 49, under30 + "/49" + (overList.length ? "；超过的：" + overList.join("; ") : "") + "；整篇符号占比最高的三篇：" + ratiosSorted.slice(0, 3).join(", "));
  /* .docx 拒绝 */
  const n0 = (await p.toasts()).length;
  await addFiles(ctx, [ctx.data.notPdf.docx]);
  await p.wait(900);
  const ts = await toastsAfter(ctx, n0);
  ctx.check("AC01", "选入 1 个 .docx：被拒绝、不进清单，提示「只支持 PDF」", ts.some(t => /只支持 PDF/.test(t.text)) && (await p.state()).files.length === 58, ts.map(t => t.text).join(" | "));
  await p.shot("AC01-" + ctx.name + "-docx-rejected.png");
}

/* ---------- 3. AC31 取消勾选任何文件 ---------- */
async function blockUncheck(ctx) {
  const p = ctx.page;
  const st = await p.state();
  const targets = ["N17_", "A1_", "W05_", "N01_", "W09_"].map(x => fileByPre(st, x));
  const before = st.files.filter(f => f.checked).length;
  for (const f of targets) {
    await clickChk(ctx, f.id); await p.wait(150);
    const row = (await p.state()).files.find(x => x.id === f.id);
    const dom = await p.eval("document.querySelector('input[data-bind=\"chk\"][data-id=\"" + f.id + "\"]').checked");
    ctx.check("AC31", "可以取消勾选「" + pre(f) + "」（" + f.status + "，" + f.pageCount + " 页）：状态和勾选框都是未勾选", row.checked === false && dom === false);
  }
  const kpi = await p.text("#step2 .kpis");
  ctx.check("AC31", "「已勾选」随之从 " + before + " 变成 " + (before - targets.length), new RegExp((before - targets.length) + "\\s*已勾选").test(kpi), kpi);
  ctx.check("AC31", "取消勾选的行标成未勾选（灰显）", (await p.eval("Array.from(document.querySelectorAll('#step2 tbody tr.excluded')).length")) === targets.length);
  await p.shot("AC31-" + ctx.name + "-five-unchecked.png");
  /* 全部取消 */
  for (const f of (await p.state()).files) {
    if ((await p.state()).files.find(x => x.id === f.id).checked) { await clickChk(ctx, f.id); await p.wait(60); }
  }
  let all = (await p.state()).files;
  ctx.check("AC31", "58 篇都能取消勾选（全部取消后已勾选 0）", all.length === 58 && all.every(f => !f.checked) && /0\s*已勾选/.test(await p.text("#step2 .kpis")), (await p.text("#step2 .kpis")));
  const sb = await startBtn(ctx);
  ctx.check("AC77", "一篇都没勾时「开始分析」不可点，写「至少要有 2 篇有全文的文献才能找缺口」", sb.disabled && /至少要有 2 篇有全文的文献才能找缺口/.test(sb.hint), JSON.stringify(sb));
  await p.shot("AC31-" + ctx.name + "-all-unchecked.png");
  /* 刷新后未勾选的状态保留 */
  await waitSaved(ctx);
  await p.reload(); await p.waitForReady(); await p.wait(600);
  const st2 = await p.state();
  ctx.check("AC31", "刷新后取消勾选的状态保留：58 篇都还没勾，还在第 2 步", st2.step === 2 && st2.files.length === 58 && st2.files.every(f => !f.checked), "step=" + st2.step + " files=" + st2.files.length + " checked=" + st2.files.filter(f => f.checked).length);
  /* 全部勾回 */
  for (const f of st2.files) { await clickChk(ctx, f.id); await p.wait(60); }
  const st3 = await p.state();
  ctx.check("AC31", "58 篇都能重新勾上（勾回 58）", st3.files.filter(f => f.checked).length === 58);
  ctx.info("AC31", "「显示预计费用和预计用时；取消勾选扫描件后变小」要等第二组（TB202、TB203）做完再验；这一步只能验「可以取消勾选任何文件」");
  ctx.info("AC31", "预计费用和预计用时这一屏现在写：" + (await p.eval("Array.from(document.querySelectorAll('#step2 .box')).map(b => b.textContent).filter(t => /预计费用/.test(t)).join(' | ').slice(0, 200)")));
}

/* ---------- 4. AC13、AC74：原文栏跳页和标亮 ---------- */
async function highlightCase(ctx, f, page, tag, len, opt) {
  const p = ctx.page;
  const text = await pageText(ctx, f.id, page);
  const quote = pickQuote(text, len, opt);
  await openReaderWait(ctx, { fileId: f.id, page, quote, verified: true });
  const ri = await readerInfo(ctx);
  const rs = (await p.state()).reader;
  const geo = await geometryCheck(ctx, f.id, page, quote);
  const want = "第 " + page + " / " + f.pageCount + " 页";
  ctx.check("AC13", tag + "：用 reader.open 跳到第 " + page + " 页（共 " + f.pageCount + " 页）", ri.pg === want && rs.page === page && ri.title === base(f.name), ri.pg + " | " + ri.title.slice(0, 30));
  ctx.check("AC13", tag + "：文字页的摘录被标亮（页面画了 " + ri.hl + " 块）", ri.hl > 0 && rs.highlights === ri.hl && /黄色标亮的是这句摘录/.test(ri.note), "摘录 " + JSON.stringify(quote.slice(0, 50)) + "；说明「" + ri.note.slice(0, 40) + "」");
  ctx.check("AC13", tag + "：标亮块的位置和测试独立算出的这句话的位置对得上（测试算 " + geo.detail.mine + " 块、" + geo.detail.linesMine + " 行；页面 " + geo.detail.page + " 块、" + geo.detail.linesHl + " 行；对上 " + geo.detail.matched + " 块，测试的每块都被盖到=" + geo.detail.covered + "）", geo.found && geo.detail.matched === geo.detail.page && geo.covered && geo.detail.page > 0, JSON.stringify(geo.detail));
  ctx.check("AC13", tag + "：标亮块都落在画出来的页面范围内", geo.allInside);
  await p.shot("AC13-" + ctx.name + "-" + tag + "-p" + page + "-highlight.png");
  return { quote, ri, geo };
}
async function blockReader(ctx) {
  const p = ctx.page;
  const st = await p.state();
  const a1 = fileByPre(st, "A1_"), w07 = fileByPre(st, "W07_"), b3 = fileByPre(st, "B3_"), w05 = fileByPre(st, "W05_"), n17 = fileByPre(st, "N17_"), n19 = fileByPre(st, "N19_");
  await p.click("tr[data-file='" + a1.id + "'] [data-act='see']");
  await p.waitFor("window.fgm.getState().readerOpen === true && document.querySelector('#pageView canvas') !== null", 30000);
  await p.wait(400);
  let ri = await readerInfo(ctx);
  ctx.check("AC13", "点清单里的「查看原文」：原文栏展开，显示这一篇第 1 页", ri.pg === "第 1 / " + a1.pageCount + " 页" && ri.canvas && ri.title === base(a1.name), ri.pg);
  const rbtns = (await p.eval("Array.from(document.querySelectorAll('#reader button')).map(b => b.textContent.trim())")).join(",");
  ctx.check("AC13", "原文栏有「上一页」「下一页」「放大」「收起」四个按钮", ["上一页", "下一页", "放大", "收起"].every(t => rbtns.split(",").includes(t)), rbtns);
  ctx.check("AC13", "第 1 页时「上一页」不可点、「下一页」可以点、「放大」可以点", ri.prev && !ri.next && !(await p.eval("document.getElementById('readerMaxBtn').disabled")));
  ctx.check("AC46", "原文栏打开时，页眉的「文献清单」按钮还在屏幕上", await p.visible("#btnLib"));
  await p.shot("AC13-" + ctx.name + "-A1-p1-open.png");
  /* 三处标亮：中文页、英文页、跨行的一句 */
  await highlightCase(ctx, a1, 3, "A1", 18);
  await highlightCase(ctx, w07, 1, "W07", 40);
  const multi = await highlightCase(ctx, b3, 1, "B3", 24, { spanNewline: true });
  ctx.check("AC13", "B3：跨两行的一句标出不止一块（" + multi.ri.hl + " 块）", multi.ri.hl >= 2);
  await p.click("#readerMaxBtn"); await p.wait(2500);
  const zoom = await p.eval("(function(){ var c = document.querySelector('#readerMaxPage canvas'); return { on: document.getElementById('readerMax').classList.contains('on'), canvas: !!c, w: c ? c.width : 0, hl: document.querySelectorAll('#readerMaxPage .hl').length }; })()");
  ctx.check("AC13", "「放大」能放大成整屏（画布宽 " + zoom.w + "，放大层里也有标亮 " + zoom.hl + " 块）", zoom.on && zoom.canvas && zoom.w > 800 && zoom.hl > 0, JSON.stringify(zoom));
  await p.shot("AC13-" + ctx.name + "-B3-p1-zoom.png");
  await p.click("#readerMaxClose"); await p.wait(200);
  ctx.check("AC13", "「关闭放大」后回到原文栏", !(await p.eval("document.getElementById('readerMax').classList.contains('on')")));
  /* W05 第 157 页 */
  await openReaderWait(ctx, { fileId: w05.id, page: 157 });
  ri = await readerInfo(ctx);
  ctx.check("AC13", "W05：跳到第 157 页（最长的一篇，共 " + w05.pageCount + " 页）", ri.pg === "第 157 / " + w05.pageCount + " 页", ri.pg);
  ctx.check("AC13", "最后一页「下一页」不可点、「上一页」可以点", ri.next === true && ri.prev === false);
  const painted = await p.eval("(function(){ var c = document.querySelector('#pageView canvas'); var d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; var n = 0, m = 0; for (var i = 0; i < d.length; i += 4 * 97) { m++; if (d[i] < 200) n++; } return { w: c.width, h: c.height, dark: n, sampled: m }; })()");
  ctx.check("AC13", "第 157 页画出来了（画布 " + painted.w + "×" + painted.h + "，抽样 " + painted.sampled + " 个像素里非白的 " + painted.dark + " 个）", painted.w > 300 && painted.dark > 20, JSON.stringify(painted));
  await p.shot("AC13-" + ctx.name + "-W05-p157.png");
  await p.click("#pgPrev"); await p.wait(1800);
  ctx.check("AC13", "「上一页」翻到第 156 页", (await p.text("#pgInfo")) === "第 156 / " + w05.pageCount + " 页");
  await p.click("#pgNext"); await p.wait(1800);
  ctx.check("AC13", "「下一页」翻回第 157 页", (await p.text("#pgInfo")) === "第 157 / " + w05.pageCount + " 页");
  await p.click("#pgNext"); await p.wait(300);
  ctx.check("AC13", "最后一页再点「下一页」不动", (await p.text("#pgInfo")) === "第 157 / " + w05.pageCount + " 页");
  await p.click("#readerClose"); await p.wait(400);
  ctx.check("AC13", "「收起」后原文栏收成窄条", !(await p.state()).readerOpen && await p.visible("#readerStrip"));
  await p.shot("AC13-" + ctx.name + "-reader-collapsed.png");
  /* AC74：未核实 */
  const a1p3 = await pageText(ctx, a1.id, 3);
  const uq = pickQuote(a1p3, 18);
  await openReaderWait(ctx, { fileId: a1.id, page: 3, quote: uq, verified: false });
  ri = await readerInfo(ctx);
  const rs = (await p.state()).reader;
  ctx.check("AC74", "「未核实」的摘录：只跳到所标的第 3 页，不标亮（0 块）", ri.pg === "第 3 / " + a1.pageCount + " 页" && ri.hl === 0 && rs.highlights === 0, ri.pg + " hl=" + ri.hl);
  ctx.check("AC74", "旁边说明「这句话没有在原文里逐字找到（未核实），只跳到所标的页，不标亮」", /没有在原文里逐字找到（未核实），只跳到所标的页，不标亮/.test(ri.note), ri.note);
  await p.shot("AC74-" + ctx.name + "-unverified-no-highlight.png");
  /* AC74：识别出来的扫描件 */
  await openReaderWait(ctx, { fileId: n17.id, page: 5, quote: "any text here", verified: true });
  ri = await readerInfo(ctx);
  const paintedN17 = await p.eval("(function(){ var c = document.querySelector('#pageView canvas'); if (!c) return { w: 0, dark: 0 }; var d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; var n = 0; for (var i = 0; i < d.length; i += 4 * 97) if (d[i] < 200) n++; return { w: c.width, dark: n }; })()");
  ctx.check("AC74", "识别出来的扫描件（N17 第 5 页）：只跳到那一页，不标亮（0 块），页面画出来了", ri.pg === "第 5 / " + n17.pageCount + " 页" && ri.hl === 0 && paintedN17.w > 300 && paintedN17.dark > 20, ri.pg + " hl=" + ri.hl + " 画布 " + paintedN17.w);
  ctx.check("AC74", "说明「识别可能有错，请对照原图」", /识别可能有错，请对照原图/.test(ri.note), ri.note);
  await p.shot("AC74-" + ctx.name + "-N17-p5-no-highlight.png");
  await openReaderWait(ctx, { fileId: n19.id, page: 1 });
  ri = await readerInfo(ctx);
  ctx.check("AC74", "扫描件 N19 不带摘录打开：说明「这一页是扫描图片，识别可能有错，请对照原图」", ri.pg === "第 1 / " + n19.pageCount + " 页" && /扫描图片，识别可能有错，请对照原图/.test(ri.note), ri.note);
  await p.shot("AC74-" + ctx.name + "-N19-p1.png");
  /* 核实过但这一页找不到 */
  await openReaderWait(ctx, { fileId: a1.id, page: 3, quote: "这句话在原文里肯定找不到的了", verified: true });
  ri = await readerInfo(ctx);
  ctx.check("AC13", "标成已核实、但这一页找不到的句子：不标亮，说明「这句话在这一页没有找到（未核实），只跳到所标的页，不标亮」", ri.hl === 0 && /没有找到（未核实），只跳到所标的页，不标亮/.test(ri.note), ri.note);
  await p.shot("AC13-" + ctx.name + "-not-found-no-highlight.png");
  await p.click("#readerClose"); await p.wait(300);
  ctx.info("AC13", "从缺口、选题、要点卡片来的那一部分（随机抽 5 条）要等第 3、4 开发步做完再验；这一步只验 reader.open 跳页和标亮");
  ctx.info("AC74", "「只有题录的文献」要等第四组（联网检索）做完再验");
}

/* ---------- 5. AC49 刷新、重新加载、关闭；AC20 关闭后清除 ---------- */
async function blockReloadClose(ctx) {
  const p = ctx.page;
  await waitSaved(ctx);
  const before = await p.state();
  await p.reload(); await p.waitForReady(); await p.wait(700);
  const nav = await p.navType();
  const after = await p.state();
  const ts = await p.toasts();
  ctx.check("AC49", "①手动刷新：浏览器报告这次是 reload", nav === "reload", String(nav));
  ctx.check("AC49", "①手动刷新：58 条清单都还在、还在第 2 步", after.step === 2 && after.files.length === 58 && before.files.every(b => after.files.some(a => a.id === b.id && a.name === b.name && a.status === b.status)), "step=" + after.step + " files=" + after.files.length);
  const w05 = fileByPre(after, "W05_");
  const t = await pageText(ctx, w05.id, 157);
  ctx.check("AC49", "①手动刷新：已读出的文字还在（W05 第 157 页能取到 " + (t ? t.length : 0) + " 个字符）", !!t && t.length > 20);
  ctx.check("AC49", "①手动刷新：提示「页面被重新加载过」", ts.some(x => /页面被重新加载过/.test(x.text)), ts.map(x => x.text).join(" | "));
  await p.shot("AC49-" + ctx.name + "-reload-toast.png");
  ctx.info("AC49", "①「处理接着做」要等第 3 开发步（处理）做完再验");
  /* ② 浏览器进程被强行结束（页面收不到 pagehide，来不及记「已关闭」）→ 用同一个配置目录再打开 */
  await waitSaved(ctx);
  const flagsBefore = await p.eval("JSON.parse(localStorage.getItem('fgm.flags.v1') || '{}')");
  ctx.info("AC49", "②强行结束浏览器进程前，flags：" + JSON.stringify(flagsBefore));
  const oldBrowser = ctx.browser;
  const killedAt = Date.now();
  oldBrowser.proc.kill();
  /* 等旧进程真的退出（最多 3 秒）就重开，不再固定等 1.5 秒：重开得越快，越能验「崩溃后 6 秒内重开不会被当成第二个窗口」（上一轮报告缺陷 1） */
  for (let i = 0; i < 30 && oldBrowser.proc.exitCode === null; i++) await new Promise(r => setTimeout(r, 100));
  const nb = await launch({ browser: ctx.name, profileDir: ctx.profileDir, relaunch: true, port: 9700 + Math.floor(Math.random() * 200) });
  ctx.browser = nb;
  const np = await nb.page();
  ctx.allPages.push(np);
  await np.goto(ctx.url + "?mock=1");
  await np.waitForReady(); await np.wait(1800);
  ctx.page = np;
  const nav2 = await np.navType();
  const after2 = await np.state();
  const quickSecs = ((Date.now() - killedAt) / 1000).toFixed(1);
  ctx.check("AC49", "②浏览器被强行结束后用同一个配置再打开（导航类型 " + nav2 + "，页面没记过「已关闭」）：清单 58 条都在、还在第 2 步", nav2 === "navigate" && after2.step === 2 && after2.files.length === 58, "step=" + after2.step + " files=" + after2.files.length + " 重新打开用了 " + quickSecs + " 秒");
  /* 上一轮报告缺陷 1 的回归：v0.1 在崩溃后 6 秒内重开，这个窗口会被当成「第二个窗口」（只能看）。
     v0.2 改成新窗口先问一声、800 毫秒没人应答就不算第二个窗口。只有 6 秒内重开才看得出修没修好 */
  const ts2a = await np.toasts();
  if (Number(quickSecs) < 6) {
    ctx.check("AC49", "②崩溃后 " + quickSecs + " 秒就重新打开（不到 6 秒）：这个窗口不是只能看的，提示「页面被重新加载过」（上一轮缺陷 1 的回归）", after2.readOnly === false && ts2a.some(x => /页面被重新加载过/.test(x.text)), "readOnly=" + after2.readOnly + "；提示：" + ts2a.map(x => x.text.slice(0, 40)).join(" | "));
    await np.shot("AC49-" + ctx.name + "-crash-quick-reopen.png");
  } else {
    ctx.info("AC49", "②这次重新打开用了 " + quickSecs + " 秒，超过 6 秒：v0.1 在这种情况下也不会当成第二个窗口，所以这一条验不出缺陷 1 修没修好（要 6 秒内重开才看得出）；状态 readOnly=" + after2.readOnly);
  }
  if (after2.readOnly) {
    const topNow = await np.text("#topMsg");
    ctx.info("AC49", "观察：重新打开的窗口被当成「第二个窗口」（只能看）：提示的是「" + topNow.slice(0, 40) + "…」。等满 6 秒再刷新一次，看能不能恢复，下面验");
    await np.shot("AC49-" + ctx.name + "-crash-quick-reopen-readonly.png");
    const waitMs = Math.max(0, 6500 - (Date.now() - killedAt));
    await np.wait(waitMs);
    await np.reload(); await np.waitForReady(); await np.wait(1800);
  }
  const ts2 = await np.toasts();
  const after2b = await np.state();
  ctx.check("AC49", "②重新打开的窗口不是只能看的，并提示「页面被重新加载过」", after2b.readOnly === false && after2b.files.length === 58 && ts2.some(x => /页面被重新加载过/.test(x.text)), "readOnly=" + after2b.readOnly + " files=" + after2b.files.length + " toasts=" + ts2.map(x => x.text).join(" | "));
  await np.shot("AC49-" + ctx.name + "-crash-restore.png");
  ctx.info("AC49", "②电脑休眠后浏览器重新加载、浏览器崩溃后恢复（带「恢复页面」提示的那种）、浏览器丢弃标签页后再打开：自动化做不了，需要人手验，步骤见报告");
  /* ③ 关掉标签页再打开（freshPage 里验） */
  await freshPage(ctx, "first");
}

/* ---------- 6. AC68 两个窗口 ---------- */
async function blockTwoWindows(ctx) {
  const p = ctx.page;
  await addFiles(ctx, ctx.data.many.slice(0, 5));
  await waitChecked(ctx, 60000);
  await waitSaved(ctx);
  await p.wait(2600);
  const lock = await p.eval("localStorage.getItem('fgm.tab.v1')");
  ctx.info("AC68", "先开的窗口记下的窗口锁（localStorage fgm.tab.v1）：" + lock);
  const p2 = await ctx.browser.newPage(ctx.url + "?mock=1");
  ctx.allPages.push(p2);
  await p2.waitForReady(); await p2.wait(900);
  const s2 = await p2.state();
  const ts2 = await p2.toasts();
  const top2 = await p2.text("#topMsg");
  ctx.check("AC68", "同一个浏览器开第二个窗口：顶部提示「已经有一个窗口在用这批文献，请回到原来的窗口」", s2.readOnly === true && /^已经有一个窗口在用这批文献，请回到原来的窗口/.test(top2.trim()) && ts2.some(x => /已经有一个窗口在用这批文献，请回到原来的窗口/.test(x.text)), top2.slice(0, 80) + " | toasts=" + ts2.map(x => x.text).join(" | "));
  await p2.shot("AC68-" + ctx.name + "-window2-readonly.png");
  const n0 = (await p2.toasts()).length;
  await p2.click('[data-act="start"]'); await p2.wait(500);
  const s2b = await p2.state();
  const tsa = (await p2.toasts()).slice(n0);
  ctx.check("AC68", "第二个窗口试着点「开始分析」：出现提示、不能开始（还在第 2 步、没有 started）", s2b.step === 2 && s2b.started === false && tsa.some(x => /已经有一个窗口在用这批文献/.test(x.text)), "step=" + s2b.step + " started=" + s2b.started + " toasts=" + tsa.map(x => x.text).join(" | "));
  await p2.shot("AC68-" + ctx.name + "-window2-start-blocked.png");
  const n1 = (await p2.toasts()).length;
  const beforeChk = (await p2.state()).files.map(f => f.checked);
  await p2.click('input[data-bind="chk"][data-id="' + s2b.files[0].id + '"]'); await p2.wait(400);
  const afterChk = (await p2.state()).files.map(f => f.checked);
  const tsb = (await p2.toasts()).slice(n1);
  const visualChk = await p2.eval("document.querySelector('input[data-bind=\"chk\"][data-id=\"" + s2b.files[0].id + "\"]').checked");
  ctx.check("AC68", "第二个窗口点勾选框：出现提示、清单状态不变", JSON.stringify(beforeChk) === JSON.stringify(afterChk) && tsb.some(x => /已经有一个窗口在用这批文献/.test(x.text)), "before=" + beforeChk.join("") + " after=" + afterChk.join(""));
  /* 上一轮报告缺陷 2 的回归：v0.1 里只能看的窗口点勾选框，勾选框的样子会变（勾变成不勾），状态没变，页面重画后才恢复 */
  ctx.check("AC68", "只能看的窗口里点勾选框：勾选框的样子和状态一致、没有变（上一轮缺陷 2 的回归）", visualChk === afterChk[0] && afterChk[0] === beforeChk[0], "点以前 " + beforeChk[0] + "，点以后状态 " + afterChk[0] + "、样子 " + visualChk);
  p2.takeFileChoosers();
  const n2 = (await p2.toasts()).length;
  await p2.click('[data-act="pick"]'); await p2.wait(500);
  const tsPick = (await p2.toasts()).slice(n2);
  ctx.check("AC68", "第二个窗口点「选择 PDF 文件」：不弹文件框、提示同一句", p2.takeFileChoosers().length === 0 && tsPick.some(x => /已经有一个窗口在用这批文献/.test(x.text)));
  await p2.eval("window.fgm.addFiles([{ name: 'x.pdf', size: 10 }])"); await p2.wait(300);
  ctx.check("AC68", "第二个窗口用程序接口加文件也被拦（清单仍 5 篇）", (await p2.state()).files.length === 5);
  await p2.click("#btnLib"); await p2.wait(400);
  const rows2 = await p2.eval("document.querySelectorAll('#drawerBody tbody tr').length");
  await p2.shot("AC68-" + ctx.name + "-window2-drawer.png");
  await p2.click("#drawerBody [data-act='see']"); await p2.wait(3000);
  ctx.check("AC68", "第二个窗口只能看：能打开文献清单（" + rows2 + " 条）、能查看原文", rows2 === 5 && (await p2.state()).readerOpen === true);
  await p2.click("#readerClose"); await p2.wait(300);
  const s1 = await p.state();
  ctx.check("AC68", "先开的窗口不是只能看的、清单还是 5 篇、没有提示", s1.readOnly === false && s1.files.length === 5 && !(await p.visible("#topMsg")));
  await clickChk(ctx, s1.files[1].id); await p.wait(400);
  ctx.check("AC68", "先开的窗口仍能改：取消勾选第 2 篇生效", (await p.state()).files[1].checked === false);
  await clickChk(ctx, s1.files[1].id); await p.wait(300);
  await p.shot("AC68-" + ctx.name + "-window1-still-works.png");
  await waitSaved(ctx);
  await ctx.browser.closePage(p);
  await new Promise(r => setTimeout(r, 2600));
  const lockAfter = await p2.eval("localStorage.getItem('fgm.tab.v1')");
  await p2.reload(); await p2.waitForReady(); await p2.wait(800);
  const s2c = await p2.state();
  ctx.check("AC68", "关掉先开的窗口以后：窗口锁清掉（" + lockAfter + "），第二个窗口刷新后不再是只能看的", lockAfter === null && s2c.readOnly === false && s2c.files.length === 5, "readOnly=" + s2c.readOnly + " files=" + s2c.files.length);
  await p2.shot("AC68-" + ctx.name + "-window2-after-window1-closed.png");
  ctx.page = p2;
}

/* ---------- 7. AC76 存储空间不够、浏览器不是受支持的版本 ---------- */
async function blockStorageBrowser(ctx) {
  const p = ctx.page;
  const st = await p.state();
  const id1 = st.files[0].id;
  const t1 = await pageText(ctx, id1, 1);
  await p.check("#mockStorage", true);
  await p.wait(200);
  await addFiles(ctx, [ctx.data.many[5]]);
  await waitChecked(ctx, 60000);
  await p.wait(700);
  const s = await p.state();
  const top = await p.text("#topMsg");
  ctx.check("AC76", "存储空间不够（测试条勾「模拟存储空间不够」，04 的 AC76 允许用模拟）：顶部提示「浏览器存储空间不够，已停止保存新的结果」和「已经保存的结果都还在」", s.storageFull === true && /^浏览器存储空间不够，已停止保存新的结果/.test(top.trim()) && /已经保存的结果都还在/.test(top), top);
  const t2 = await pageText(ctx, id1, 1);
  ctx.check("AC76", "已经保存的文献文字还在（doc-01 第 1 页还能取到 " + (t2 ? t2.length : 0) + " 个字符，和之前一样）", t2 === t1 && t2.length > 20);
  const newF = s.files.find(f => f.name === "doc-06.pdf");
  const t3 = newF ? await pageText(ctx, newF.id, 1) : "no row";
  ctx.check("AC76", "新加的那篇在清单里显示，但没有存进去（取不到它的文字）", !!newF && t3 === null, "清单里有=" + !!newF + " 文字=" + JSON.stringify(t3).slice(0, 30));
  await p.shot("AC76-" + ctx.name + "-storage-full.png");
  await p.check("#mockStorage", false);
  await p.wait(300);
  await p.reload(); await p.waitForReady(); await p.wait(700);
  const s2 = await p.state();
  ctx.check("AC76", "刷新后：存下来的 5 篇都在，没存进去的那篇不在，存储不够的标记不再显示", s2.files.length === 5 && !s2.files.some(f => f.name === "doc-06.pdf") && s2.storageFull === false, "files=" + s2.files.length + " storageFull=" + s2.storageFull);
  ctx.info("AC76", "真的把浏览器存储填到快满再处理：自动化不做，需要人手验，步骤见报告");
  const ua = ctx.browser.userAgent;
  const cases = [
    ["firefox", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"],
    ["chrome139", ua.replace(/Chrome\/\d+/, "Chrome/139").replace(/Edg\/[\d.]+ ?/, "")],
    ["iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"],
  ];
  for (const [tag, u] of cases) {
    await p.ua(u); await p.reload(); await p.waitForReady(); await p.wait(500);
    const note = await p.text("#browserNote");
    const vis = await p.visible("#browserNote");
    ctx.check("AC76", "浏览器标识换成 " + tag + "：页面顶部提示「请用电脑上最新版的 Chrome 或 Edge 打开」", vis && /^请用电脑上最新版的 Chrome 或 Edge 打开/.test(note.trim()), note.slice(0, 120));
    const st3 = await p.state();
    await p.click("#btnLib"); await p.wait(350);
    const drawerOn = await p.eval("document.getElementById('drawer').classList.contains('on')");
    await p.click("#drawerClose"); await p.wait(250);
    ctx.check("AC76", "浏览器标识换成 " + tag + "：不拦着（页面照常打开、清单 5 篇在、文献清单能点开）", st3.files.length === 5 && drawerOn);
    await p.shot("AC76-" + ctx.name + "-ua-" + tag + ".png");
  }
  await p.restoreUa(); await p.reload(); await p.waitForReady(); await p.wait(500);
  ctx.check("AC76", "换回浏览器自己的标识：不再提示", !(await p.visible("#browserNote")));
  await p.shot("AC76-" + ctx.name + "-ua-restored.png");
  await p.click("#stepper li:nth-child(1)"); await p.wait(250);
  const s1Text = await p.text("#step1");
  ctx.check("AC76", "网页里写明了支持的最低版本号（P30 ②）：设置屏写「最低版本 Chrome 140、Edge 140」", /最低版本.*140/.test(s1Text), (s1Text.match(/支持的浏览器[^。]*。/) || [""])[0]);
  await p.click("#stepper li:nth-child(2)"); await p.wait(250);
  await p.metrics(800, 900); await p.reload(); await p.waitForReady(); await p.wait(500);
  ctx.info("AC76", "窄屏幕（窗口宽 800 像素）时的提示：" + JSON.stringify((await p.text("#browserNote")).slice(0, 120)) + "（04 的 P30 只写了浏览器和手机，窄屏幕是开发自己加的）");
  await p.shot("AC76-" + ctx.name + "-narrow-800.png");
  await p.metrics(1366, 900); await p.reload(); await p.waitForReady(); await p.wait(500);
}

/* ---------- 8. AC51 上传时的全部边界 ---------- */
async function blockBoundaries(ctx) {
  const p = ctx.page;
  const count = async () => (await p.state()).files.length;
  /* 少于 20 篇 */
  await addFiles(ctx, ctx.data.many.slice(0, 6));
  await waitChecked(ctx, 60000);
  const hint20 = await p.eval("Array.from(document.querySelectorAll('#step2 p')).map(e => e.textContent).filter(t => /少于 20 篇/.test(t)).join(' | ')");
  const sb = await startBtn(ctx);
  ctx.check("AC51", "少于 20 篇（6 篇）：出现提示「文献少于 20 篇，缺口和选题的依据可能偏少」", /文献少于 20 篇，缺口和选题的依据可能偏少/.test(hint20), hint20);
  ctx.check("AC51", "少于 20 篇：可以继续（「开始分析」可以点）", sb && !sb.disabled, JSON.stringify(sb));
  await p.shot("AC51-" + ctx.name + "-less-than-20.png");
  const btns2b = await p.eval("Array.from(document.querySelectorAll('#step2 button')).map(b => b.textContent.trim())");
  ctx.check("AC45", "加入文件后第 2 屏有「开始分析」（4.3 ⑤）和每一行的「查看原文」（4.9）按钮", btns2b.includes("开始分析") && btns2b.includes("查看原文"), [...new Set(btns2b)].join(" / "));
  /* 内容相同的副本 */
  let n0 = (await p.toasts()).length;
  await addFiles(ctx, [ctx.data.many[0], ctx.data.dupA, ctx.data.dupB]);
  await waitChecked(ctx, 60000);
  let ts = await toastsAfter(ctx, n0);
  let c = await count();
  ctx.check("AC51", "内容相同的文件只算一份：再选 doc-01（已在清单里）和两个字节相同、名字不同的文件，清单从 6 变 7", c === 7, "清单 " + c + " 条");
  ctx.check("AC51", "提示「有 2 个文件重复，只算了一份」", ts.some(t => /有 2 个文件重复，只算了一份/.test(t.text)), ts.map(t => t.text).join(" | "));
  n0 = (await p.toasts()).length;
  await addFiles(ctx, [ctx.data.a1copy, ctx.data.a1copy]);
  await waitChecked(ctx, 120000);
  ts = await toastsAfter(ctx, n0);
  c = await count();
  const a1rows = (await p.state()).files.filter(f => f.name === "A1-copy-same-bytes.pdf");
  ctx.check("AC51", "同一篇样本（A1 的字节副本）选两遍：只进一条，提示「有 1 个文件重复，只算了一份」", c === 8 && a1rows.length === 1 && ts.some(t => /有 1 个文件重复，只算了一份/.test(t.text)), "清单 " + c + " 条；" + ts.map(t => t.text).join(" | "));
  await p.shot("AC51-" + ctx.name + "-duplicate.png");
  /* 超过 50 MB */
  n0 = (await p.toasts()).length;
  await addFiles(ctx, [ctx.data.big.over]);
  await p.wait(900);
  ts = await toastsAfter(ctx, n0);
  c = await count();
  ctx.check("AC51", "单个文件超过 50 MB（50 MB + 1 字节）：不进清单，提示「单个文件不能超过 50 MB」", ts.some(t => /单个文件不能超过 50 MB/.test(t.text)) && c === 8, "清单 " + c + " 条；" + ts.map(t => t.text).join(" | "));
  await p.shot("AC51-" + ctx.name + "-over-50mb.png");
  await addFiles(ctx, [ctx.data.big.exact]);
  const okExact = await waitChecked(ctx, 180000);
  const exact = (await p.state()).files.find(f => f.name === "exactly-50mb.pdf");
  ctx.check("AC51", "正好 50 MB 的文件没有被拒（规则是「超过 50 MB」才拒）：进了清单，状态「已损坏」（文件内容全是零）", okExact && !!exact && exact.status === "已损坏", exact ? exact.status : "不在清单");
  /* 文件夹 */
  n0 = (await p.toasts()).length;
  await p.dropFolder("#drop");
  await p.wait(600);
  ts = await toastsAfter(ctx, n0);
  c = await count();
  ctx.check("AC51", "拖入文件夹：不读取，提示「请拖入 PDF 文件，不是文件夹」", ts.some(t => /请拖入 PDF 文件，不是文件夹/.test(t.text)) && c === 9, "清单 " + c + " 条；" + ts.map(t => t.text).join(" | "));
  ctx.info("AC51", "文件夹是用合成的拖放事件试的（无头浏览器拖不了真文件夹）；真的把文件夹拖进去要人手验，步骤见报告");
  await p.shot("AC51-" + ctx.name + "-folder.png");
  /* 拖进 PDF（合成事件，字节真实） */
  n0 = (await p.toasts()).length;
  await p.dropFiles("#drop", [{ name: "dropped-doc.pdf", b64: fs.readFileSync(ctx.data.many[6]).toString("base64") }]);
  await waitChecked(ctx, 60000);
  const dropped = (await p.state()).files.find(f => f.name === "dropped-doc.pdf");
  ctx.check("AC51", "把 PDF 拖进拖放区（合成拖放事件，文件字节是真的）：进清单、「能读出文字」", !!dropped && dropped.status === "能读出文字", dropped ? dropped.status : "不在清单");
  /* 带密码 */
  await addFiles(ctx, [ctx.data.encrypted]);
  await waitChecked(ctx, 60000);
  let st = await p.state();
  const enc = st.files.find(f => f.name === "encrypted.pdf");
  let r = (await rows(ctx)).find(x => x.id === (enc || {}).id);
  ctx.check("AC51", "带密码的 PDF：进清单，读取状态写「带密码」", !!enc && enc.status === "带密码", enc ? enc.status : "不在清单");
  ctx.check("AC51", "旁边有中文说明「这篇 PDF 设了打开密码，读不出文字」和「重试」按钮", !!r && /设了打开密码，读不出文字/.test(r.reason) && r.buttons.includes("重试"), JSON.stringify(r || {}));
  await p.shotRect("tr[data-file='" + enc.id + "']", "AC51-" + ctx.name + "-password-row.png");
  await p.click("tr[data-file='" + enc.id + "'] [data-act='retryOpen']"); await p.wait(400);
  ctx.check("AC51", "点「重试」弹出填密码的框", await p.visible("#retryPw"));
  await p.shot("AC51-" + ctx.name + "-password-modal.png");
  n0 = (await p.toasts()).length;
  await p.type("#retryPw", "wrong-password");
  await p.click("#modalBox [data-mact='1']");
  await waitChecked(ctx, 60000);
  ts = await toastsAfter(ctx, n0);
  st = await p.state();
  const encW = st.files.find(f => f.name === "encrypted.pdf");
  ctx.check("AC51", "给错密码：还是「带密码」，提示「还是打不开…可以取消勾选，或者不带它继续」", encW.status === "带密码" && ts.some(t => /还是打不开/.test(t.text) && /可以取消勾选，或者不带它继续/.test(t.text)), encW.status + "；" + ts.map(t => t.text).join(" | "));
  await p.click("tr[data-file='" + enc.id + "'] [data-act='retryOpen']"); await p.wait(400);
  n0 = (await p.toasts()).length;
  await p.type("#retryPw", ctx.data.encryptedPassword);
  await p.click("#modalBox [data-mact='1']");
  await waitChecked(ctx, 60000);
  ts = await toastsAfter(ctx, n0);
  st = await p.state();
  const encR = st.files.find(f => f.name === "encrypted.pdf");
  ctx.check("AC51", "给对密码（test）：变成「能读出文字」，提示「这一篇能打开了」", encR.status === "能读出文字" && ts.some(t => /这一篇能打开了/.test(t.text)), encR.status + "；" + ts.map(t => t.text).join(" | "));
  await p.shot("AC51-" + ctx.name + "-password-retried.png");
  /* 已损坏 */
  await addFiles(ctx, [ctx.data.broken.garbage, ctx.data.broken.truncated, ctx.data.broken.fake]);
  await waitChecked(ctx, 60000);
  st = await p.state();
  const rAll = await rows(ctx);
  const badRows = ["garbage.pdf", "truncated.pdf", "fake.pdf"].map(n => ({ n, f: st.files.find(x => x.name === n), r: rAll.find(x => x.name === n) }));
  ctx.check("AC51", "打不开的 3 个（随机字节、截掉 40%、文本改名 .pdf）：都进清单，读取状态「已损坏」", badRows.every(b => b.f && b.f.status === "已损坏"), badRows.map(b => b.n + "=" + (b.f ? b.f.status : "不在")).join("; "));
  ctx.check("AC51", "已损坏的旁边有中文说明「文件不完整，或者不是有效的 PDF，打不开」和「重试」", badRows.every(b => b.r && /文件不完整，或者不是有效的 PDF，打不开/.test(b.r.reason) && b.r.buttons.includes("重试")), JSON.stringify(badRows.map(b => b.r && b.r.reason)));
  const g = badRows[0].f;
  await p.shotRect("tr[data-file='" + g.id + "']", "AC51-" + ctx.name + "-broken-row.png");
  n0 = (await p.toasts()).length;
  await p.click("tr[data-file='" + g.id + "'] [data-act='retryOpen']");
  await waitChecked(ctx, 60000);
  ts = await toastsAfter(ctx, n0);
  st = await p.state();
  ctx.check("AC51", "已损坏的点「重试」仍打不开：提示「还是打不开…可以取消勾选，或者不带它继续」，状态仍「已损坏」", st.files.find(x => x.name === "garbage.pdf").status === "已损坏" && ts.some(t => /还是打不开/.test(t.text) && /可以取消勾选，或者不带它继续/.test(t.text)), ts.map(t => t.text).join(" | "));
  await openReaderWait(ctx, { fileId: g.id, page: 1 });
  const ri = await readerInfo(ctx);
  ctx.check("AC74", "已损坏的文献打开原文栏：写「这篇文献打不开。」和原因，没有页面可看", /这篇文献打不开/.test(ri.view) && /文件不完整/.test(ri.view) && !ri.canvas, ri.view.slice(0, 80));
  await p.shot("AC74-" + ctx.name + "-broken-no-source.png");
  await p.click("#readerClose"); await p.wait(300);
  /* 非 PDF */
  n0 = (await p.toasts()).length;
  const cBefore = await count();
  await addFiles(ctx, [ctx.data.notPdf.docx, ctx.data.notPdf.txt, ctx.data.notPdf.png]);
  await p.wait(900);
  ts = await toastsAfter(ctx, n0);
  c = await count();
  ctx.check("AC51", ".docx、.txt、.png 都被拒绝、不进清单，各提示「只支持 PDF：…」", ts.filter(t => /只支持 PDF/.test(t.text)).length === 3 && c === cBefore, ts.map(t => t.text).join(" | "));
  await p.shot("AC51-" + ctx.name + "-non-pdf.png");
  /* 超长文件名（P4 ⑦） */
  await addFiles(ctx, [ctx.data.longName]);
  await waitChecked(ctx, 60000);
  st = await p.state();
  const ln = st.files.find(f => f.name.startsWith("LLLL"));
  const cell = await p.eval("(function(){ var c = Array.from(document.querySelectorAll('#step2 .nm-cell')).find(e => e.title.indexOf('LLLL') === 0); return c ? { title: c.title, text: c.textContent, truncated: c.scrollWidth > c.clientWidth } : null; })()");
  ctx.check("AC51", "文件名超长（" + base(ctx.data.longName).length + " 个字符）：清单里照常显示，显示不下时截断，鼠标放上去看全名（P4 ⑦）", !!ln && cell && cell.title === ln.name && cell.truncated, JSON.stringify(cell || {}));
  await p.shotRect("tr[data-file='" + (ln || {}).id + "']", "AC51-" + ctx.name + "-long-name.png");
  /* 用词汇总 */
  st = await p.state();
  const vocab = [...new Set(st.files.map(f => f.status))];
  ctx.check("AC79", "边界文件都加入后，清单里的读取状态用词仍只有五种（出现了：" + vocab.join(" / ") + "）", vocab.every(v => READ_STATUSES.includes(v)));
  ctx.info("AC79", "本步没有出现「只有题录」（等第四组联网检索），其它四种都出现了");
  await p.eval("window.scrollTo(0, 0)"); await p.wait(200);
  await p.shot("AC51-" + ctx.name + "-list-with-boundary-files.png");
}

/* ---------- 9. AC77 能用的文献太少；顺便走第 3 屏 ---------- */
async function blockTooFew(ctx) {
  const p = ctx.page;
  await addFiles(ctx, ctx.data.many.slice(0, 3));
  await waitChecked(ctx, 60000);
  let sb = await startBtn(ctx);
  ctx.check("AC77", "勾选 3 篇有全文的文献：出现「文献很少，很可能找不到有 2 篇支撑的缺口」的提示，可以继续", sb && !sb.disabled && /文献很少，很可能找不到有 2 篇支撑的缺口/.test(sb.hint) && /可以继续/.test(sb.hint), JSON.stringify(sb));
  await p.shot("AC77-" + ctx.name + "-three-checked.png");
  let st = await p.state();
  await clickChk(ctx, st.files[2].id); await p.wait(200);
  sb = await startBtn(ctx);
  ctx.check("AC77", "勾 2 篇：同样提示文献很少，可以继续", sb && !sb.disabled && /文献很少/.test(sb.hint), JSON.stringify(sb));
  await clickChk(ctx, st.files[1].id); await p.wait(200);
  sb = await startBtn(ctx);
  ctx.check("AC77", "只勾 1 篇有全文的文献：「开始分析」不可点，写明「至少要有 2 篇有全文的文献才能找缺口」", sb && sb.disabled && sb.hint === "至少要有 2 篇有全文的文献才能找缺口", JSON.stringify(sb));
  await p.shot("AC77-" + ctx.name + "-one-checked.png");
  await addFiles(ctx, [ctx.data.encrypted, ctx.data.broken.garbage]);
  await waitChecked(ctx, 60000);
  sb = await startBtn(ctx);
  ctx.check("AC77", "1 篇有全文 + 1 篇带密码 + 1 篇已损坏都勾着：仍不可点（带密码、已损坏不算有全文）", sb && sb.disabled && /至少要有 2 篇有全文/.test(sb.hint), JSON.stringify(sb));
  st = await p.state();
  await clickChk(ctx, st.files[0].id); await p.wait(200);
  sb = await startBtn(ctx);
  ctx.check("AC77", "有全文的一篇都不勾（只勾带密码、已损坏）：不可点，写同一句", sb && sb.disabled && sb.hint === "至少要有 2 篇有全文的文献才能找缺口", JSON.stringify(sb));
  await clickChk(ctx, st.files[0].id); await clickChk(ctx, st.files[1].id); await p.wait(200);
  sb = await startBtn(ctx);
  ctx.check("AC77", "勾回 2 篇有全文的：可以点了", sb && !sb.disabled, JSON.stringify(sb));
  ctx.info("AC77", "「处理完只留 1 篇，「确认，生成缺口」不可点」要等第 4 开发步（确认这一屏）做完再验");
  /* 走到第 3 屏 */
  await p.click('[data-act="start"]'); await p.wait(400);
  st = await p.state();
  ctx.check("AC45", "点「开始分析」进入第 3 步（4.3 出口）", st.step === 3 && st.started === true, "step=" + st.step + " started=" + st.started);
  const steps3 = await stepper(ctx);
  ctx.check("AC45", "到第 3 步：步骤条上 1、2 已完成，3 当前", steps3[0].cls.includes("done") && steps3[1].cls.includes("done") && steps3[2].cls.includes("cur") && steps3.slice(3).every(s => !/done|cur/.test(s.cls)), steps3.map(s => s.cls).join(","));
  const f3 = await foot(ctx);
  ctx.check("AC45", "第 3 步没做完：「下一步」不可点，旁边写明", f3.disabled && f3.hint.length > 0, JSON.stringify(f3));
  /* 上一轮报告缺陷 4 的回归：v0.1 第 3 步「下一步」旁写的是「处理这一步还没有做（第 3 开发步做）」这类开发口吻的字；04 的 4.1 要求写「还差什么」 */
  const step3Text = (await p.eval("document.body.innerText")).replace(/\s+/g, " ");
  ctx.check("AC45", "第 3 步「下一步」旁写「还差：…」，页面上没有「开发步」这类字（上一轮缺陷 4 的回归）", /^还差[:：]/.test(f3.hint) && !/开发步/.test(f3.hint) && !/开发步/.test(step3Text), "hint=「" + f3.hint + "」；第 3 屏上和「处理」「这一步」有关的字：" + (step3Text.match(/.{0,30}这一步.{0,30}/g) || []).slice(0, 2).join(" ‖ "));
  await p.shot("AC45-" + ctx.name + "-step3-placeholder.png");
  /* AC46 第 3 屏 */
  await p.click("#btnLib"); await p.wait(400);
  const rows3 = await p.eval("document.querySelectorAll('#drawerBody tbody tr').length");
  await p.shot("AC46-" + ctx.name + "-drawer-step3.png");
  await p.click("#drawerBody [data-act='see']"); await p.wait(3000);
  ctx.check("AC46", "第 3 屏能打开文献清单（" + rows3 + " 条），点「查看」能打开原文", rows3 === 5 && (await p.state()).readerOpen === true);
  await p.click("#readerClose"); await p.wait(300);
  await p.click("#btnLib"); await p.wait(350);
  const rows2b = await p.eval("document.querySelectorAll('#drawerBody tbody tr').length");
  await p.shot("AC46-" + ctx.name + "-drawer-step2.png");
  await p.click("#drawerClose"); await p.wait(300);
  ctx.check("AC46", "第 2 屏能打开文献清单（" + rows2b + " 条）", rows2b === 5);
  /* 第 3 步往回走 */
  await p.click("#stepper li:nth-child(2)"); await p.wait(250);
  const back2 = (await p.state()).step === 2;
  await p.click("#stepper li:nth-child(3)"); await p.wait(250);
  const back3 = (await p.state()).step === 3;
  for (let n = 4; n <= 7; n++) { await p.click("#stepper li:nth-child(" + n + ")"); await p.wait(60); }
  ctx.check("AC45", "第 3 步可以点回第 2 步、再回到第 3 步；第 4 至 7 步点了不跳", back2 && back3 && (await p.state()).step === 3);
  await p.click("#stepper li:nth-child(2)"); await p.wait(250);
  ctx.check("AC46", "回到第 2 屏后仍能打开文献清单", (await p.click("#btnLib"), await p.wait(350), await p.eval("document.getElementById('drawer').classList.contains('on')")) && (await p.click("#drawerClose"), true));
}

/* ---------- 10. AC51 多于 60 篇 ---------- */
async function blockOver60(ctx) {
  const p = ctx.page;
  const all = [...ctx.data.many, ctx.data.dup61];
  const n0 = (await p.toasts()).length;
  const t0 = Date.now();
  await addFiles(ctx, all);
  /* 上一轮报告缺陷 3 的回归：v0.1 先把 62 条全列出来、全部检查完才截到 60。这里从选入开始每 100 毫秒看一次清单条数（最多看 4 秒），记最大值 */
  let maxListed = 0; const seen = [];
  for (let i = 0; i < 100; i++) {
    const n = await p.eval("window.fgm.getState().files.length");
    if (n > maxListed) maxListed = n;
    if (!seen.length || seen[seen.length - 1] !== n) seen.push(n);
    if (n >= 60) break;
    await p.wait(100);
  }
  const listed = maxListed >= 60;
  ctx.check("AC51", "一次选 62 个：清单从一开始就不超过 60 条（条数变化 " + seen.join("→") + "；上一轮缺陷 3 的回归，v0.1 是先列 62 条再截）", maxListed <= 60 && listed, "最多列出 " + maxListed + " 条");
  await waitChecked(ctx, 180000);
  await p.wait(700);
  const st = await p.state();
  const ts = (await p.toasts()).slice(n0);
  ctx.check("AC51", "62 个文件（61 个内容不同 + 1 个重复）检查完，用时 " + ((Date.now() - t0) / 1000).toFixed(1) + " 秒", listed);
  ctx.check("AC51", "清单正好 60 条", st.files.length === 60, "清单 " + st.files.length + " 条");
  const names = ctx.data.many.map(base);
  const sorted = [...names].sort();
  const shouldDrop = sorted.slice(60);
  const inList = st.files.map(f => f.name);
  ctx.check("AC51", "去掉重复的以后按文件名的字符编码顺序排（用户 08:52 裁定），排在前面的 60 个进了清单；没进的是「" + shouldDrop.join(",") + "」；doc-61-copy.pdf 不在", sorted.slice(0, 60).every(n => inList.includes(n)) && shouldDrop.every(n => !inList.includes(n)) && !inList.includes("doc-61-copy.pdf"), "清单最后几个：" + inList.slice(-3).join(","));
  ctx.check("AC51", "提示「一次最多 60 篇，有 1 篇没有加入」", ts.some(t => /一次最多 60 篇，有 1 篇没有加入/.test(t.text)), ts.map(t => t.text).join(" | "));
  ctx.check("AC51", "提示「有 1 个文件重复，只算了一份」", ts.some(t => /有 1 个文件重复，只算了一份/.test(t.text)));
  const kpi = await p.text("#step2 .kpis");
  ctx.check("AC51", "顶部显示「60 已加入」", /60\s*已加入/.test(kpi), kpi);
  await p.eval("window.scrollTo(0, 0)"); await p.wait(200);
  await p.shot("AC51-" + ctx.name + "-over-60.png");
  /* 代定 ③（主会话 2026-12-01 08:58，待用户确认）：清单里已有的篇数算在 60 篇里，多于 60 时放得下的 = 60 减去已有篇数，已有的不挤出去。
     清单已满 60 条时再加 1 篇内容新的 PDF，只记观察，不计通过不过 */
  {
    const n1 = (await p.toasts()).length;
    await addFiles(ctx, [ctx.data.dupA]); await waitChecked(ctx, 60000); await p.wait(500);
    const st61 = await p.state(); const inList61 = st61.files.map(f => f.name); const ts61 = (await p.toasts()).slice(n1);
    ctx.info("AC51", "观察（代定 ③）：清单已满 60 条时再加 1 篇新的 same-content-one.pdf → 清单 " + st61.files.length + " 条，原来的 60 篇都还在：" + inList.every(n => inList61.includes(n)) + "，新加的进了：" + inList61.includes("same-content-one.pdf") + "；提示：" + ts61.map(t => t.text).join(" | "));
  }
  /* AC49 ③ 的另一种：关闭整个浏览器。无头浏览器里用 CDP 的 Browser.close 退出不会跑 pagehide（Chrome、Edge 都一样，
     测试前用最简单的页面试过），所以这里只记观察，不算通过不过；真的关掉浏览器窗口再打开要人手验 */
  await waitSaved(ctx);
  await ctx.browser.closeGracefully();
  await new Promise(r => setTimeout(r, 1200));
  const nb = await launch({ browser: ctx.name, profileDir: ctx.profileDir, relaunch: true, port: 9750 + Math.floor(Math.random() * 200) });
  ctx.browser = nb;
  const np = await nb.page();
  ctx.allPages.push(np);
  await np.goto(ctx.url + "?mock=1");
  await np.waitForReady(); await np.wait(700);
  ctx.page = np;
  const s = await np.state();
  const counts = await np.idbCounts();
  ctx.info("AC49", "用 CDP 让无头浏览器正常退出（Browser.close）再打开：step=" + s.step + " files=" + s.files.length + " docs=" + counts.docs + "。无头浏览器的 Browser.close 不跑 pagehide（页面收不到关闭通知，按 P14 方案一的结果会留到下一次），这和真的关掉浏览器窗口不同，要人手验");
  await np.shot("AC49-" + ctx.name + "-cdp-browser-close-then-reopen.png");
}

/* ---------- 10b. AC02 / AC79：04 v0.5 的 P5「整篇合计」乱码判定（7 个小 PDF，make-data.js 的 garbled/） ----------
   预期来自 04 v0.5 的 P5 和测试对它的理解（p5.js 文件头的说明），不看实现。 */
const GARBLE_EXPECT = {
  "whole-garbled-pages-fine.pdf": { status: "需识别", reason: "读出来的文字是乱码", ocrPages: 2, note: "按页看每页都正常（可读 ≥ 50、坏字符 0），整篇符号 60/190 = 31.6% 过了三成 → 整篇乱码，2 页都要识别" },
  "whole-exactly-30.pdf": { status: "需识别", reason: "读出来的文字是乱码", ocrPages: 1, note: "70 个字母加 30 个符号，整篇刚好三成；「三成以上」含三成 → 整篇乱码" },
  "whole-under-30.pdf": { status: "能读出文字", reason: null, ocrPages: 0, note: "72 个字母加 28 个符号 = 28%，不到三成 → 能读出文字" },
  "scan-page-numbers-only.pdf": { status: "需识别", reason: "每一页都是图片", ocrPages: 2, note: "文字层只有页码「- 1 -」「- 2 -」（扫描件常见）：每页可读 1 个不到 50 → 读不出；整篇符号占 2/3，但 P5 先写逐页判定，原因应是「每一页都是图片」不是「乱码」" },
  "normal-text-control.pdf": { status: "能读出文字", reason: null, ocrPages: 0, note: "对照组：100 个字母加 10 个符号 = 9% → 能读出文字" },
  "partial-one-short-page.pdf": { status: "能读出文字", reason: null, ocrPages: 1, note: "第 1 页正常、第 2 页只有 10 个字母 → 能读出文字，有 1 页需识别" },
  "replacement-40-percent.pdf": { status: "需识别", reason: "读出来的文字是乱码", ocrPages: 1, note: "60 个字母加 40 个替换符：按页坏字符 40% 不到一半，不按页判乱码；整篇符号过三成 → 整篇乱码（替换符属于「字母、数字、汉字以外的字符」）" },
};
async function blockGarbledRule(ctx) {
  const p = ctx.page;
  const files = Object.values(ctx.data.garbled);
  const n0 = (await p.toasts()).length;
  const t0 = Date.now();
  await addFiles(ctx, files);
  await waitChecked(ctx, 60000); await p.wait(500);
  const st = await p.state();
  const rowsNow = await rows(ctx);
  const detail = []; let okWeb = 0, okP5 = 0, okRow = 0;
  for (const f of st.files) {
    const name = base(f.name), exp = GARBLE_EXPECT[name];
    const pages = []; for (let i = 1; i <= f.pageCount; i++) pages.push(await pageText(ctx, f.id, i));
    const c = classifyDoc(pages);
    const row = rowsNow.find(r => r.id === f.id) || {};
    const webOk = !!exp && f.status === exp.status && (f.reason || null) === exp.reason && f.ocrPageCount === exp.ocrPages && f.pageCount === (pages.length);
    const p5Ok = c.status === f.status && (c.reason || null) === (f.reason || null) && c.ocrPages.length === f.ocrPageCount;
    const rowOk = !!exp && row.status === exp.status && (exp.status === "需识别" ? String(row.reason || "").includes(exp.reason) : (exp.ocrPages ? /有 \d+ 页需识别/.test(row.reason || "") : !/需识别/.test(row.reason || "")));
    if (webOk) okWeb++; if (p5Ok) okP5++; if (rowOk) okRow++;
    detail.push({ name, expect: exp, web: { status: f.status, reason: f.reason, pageCount: f.pageCount, ocrPageCount: f.ocrPageCount }, rowText: { status: row.status, reason: row.reason }, p5: { status: c.status, reason: c.reason, by: c.by, ocrPages: c.ocrPages, symbolRatio: Number(c.symbolRatio.toFixed(4)), total: c.total }, page1: (pages[0] || "").slice(0, 60), repl: pages.reduce((s, t) => s + pageStats(t).repl, 0) });
  }
  fs.writeFileSync(path.join(ctx.evidence, "AC02-" + ctx.name + "-garbled-rule.json"), JSON.stringify(detail, null, 1), "utf8");
  ctx.check("AC02", "7 个新规则用的小 PDF 一次选入，" + ((Date.now() - t0) / 1000).toFixed(1) + " 秒检查完，清单 " + st.files.length + " 条", st.files.length === 7, "清单 " + st.files.length + " 条");
  for (const d of detail) ctx.check("AC02", "新规则「" + d.name + "」：" + (d.expect ? d.expect.note : "没有预期") + " → 网页「" + d.web.status + "」「" + (d.web.reason || "") + "」要识别 " + d.web.ocrPageCount + "/" + d.web.pageCount + " 页；独立重算 by=" + d.p5.by + " 整篇符号占 " + d.p5.symbolRatio + "，网页读出的替换符 " + d.repl + " 个", !!(d.expect && d.web.status === d.expect.status && (d.web.reason || null) === d.expect.reason && d.web.ocrPageCount === d.expect.ocrPages), d.expect ? "预期「" + d.expect.status + "」「" + (d.expect.reason || "") + "」要识别 " + d.expect.ocrPages + " 页" : "没有预期");
  ctx.check("AC02", "7 个新规则用例按 P5 独立重算（p5.js），状态、原因、要识别的页数都和网页一致", okP5 === 7 && st.files.length === 7, okP5 + "/7；明细 AC02-" + ctx.name + "-garbled-rule.json");
  ctx.check("AC02", "7 个新规则用例清单上写的都对（需识别的写原因，只有部分页的写「有 N 页需识别」，其余不带「需识别」）", okRow === 7, okRow + "/7；" + detail.map(d => d.name.slice(0, 12) + "=" + d.rowText.status + "「" + d.rowText.reason + "」").join("; "));
  ctx.check("AC79", "新规则用例里出现的原因用词仍只有「每一页都是图片」「读出来的文字是乱码」两种、「有 N 页需识别」", st.files.every(f => f.status !== "需识别" || ["每一页都是图片", "读出来的文字是乱码"].includes(f.reason)) && rowsNow.every(r => r.status === "需识别" ? /^(每一页都是图片|读出来的文字是乱码)$/.test((r.reason || "").trim()) : !/每一页都是图片|读出来的文字是乱码/.test(r.reason || "")), rowsNow.map(r => r.status + "「" + r.reason + "」").join("; "));
  const kpi = await p.text("#step2 .kpis");
  ctx.check("AC01", "清单上方显示「7 已加入 7 已勾选 3 能读出文字 4 需识别」", /7\s*已加入/.test(kpi) && /3\s*能读出文字/.test(kpi) && /4\s*需识别/.test(kpi), kpi);
  await p.eval("window.scrollTo(0, 0)"); await p.wait(200);
  await p.shot("AC02-" + ctx.name + "-garbled-rule.png");
}

/* ---------- 11. AC67 网络请求汇总 ---------- */
async function blockNetwork(ctx) {
  const all = ctx.allPages.flatMap(pg => pg.requests.map(r => ({ ...r, page: pg.targetId })));
  const origin = new URL(ctx.url).origin;
  const isLocal = u => u.startsWith(origin + "/");
  const isInline = u => /^(data|blob|about):/.test(u);
  const inline = all.filter(r => isInline(r.url));
  const ext = all.filter(r => !isLocal(r.url) && !isInline(r.url));
  ctx.check("AC67", "整个测试过程里网页只向 " + origin + " 发过请求（共 " + all.length + " 个请求" + (inline.length ? "，其中 " + inline.length + " 个是内嵌的 data: 图标、不联网" : "") + "）", ext.length === 0, ext.map(r => r.url).join(", "));
  if (inline.length) ctx.info("AC67", inline.length + " 个 data: 地址是 Edge 给 type=password 的输入框加的「显示密码」眼睛图标（解码后是 16×16 的 SVG，浏览器自己的界面，不是网页加载的，也不联网）；Chrome 没有这项");
  const scripts = all.filter(r => r.type === "Script").map(r => r.url.replace(origin, ""));
  ctx.check("AC67", "加载的脚本（Script 类请求 " + scripts.length + " 个）全部来自本机服务器的 web/ 目录", scripts.every(s => s.startsWith("/app/") || s.startsWith("/vendor/")), scripts.join(", "));
  const others = all.filter(r => r.type !== "Script" && !isInline(r.url)).map(r => r.url.replace(origin, ""));
  ctx.check("AC67", "其它请求（页面、样式、字体、cmap、worker 等 " + others.length + " 个）也全部来自本机服务器", others.every(s => s.startsWith("/")), [...new Set(others.map(s => s.replace(/[0-9a-f]{32,}/g, "*").slice(0, 40)))].slice(0, 12).join(", "));
  ctx.check("AC67", "没有任何请求发往别的网站（第三方脚本、统计代码都没有）", ext.length === 0 && scripts.length > 0);
  fs.writeFileSync(path.join(ctx.evidence, "AC67-" + ctx.name + "-requests.txt"), all.map(r => r.type.padEnd(12) + r.method.padEnd(5) + r.url).join("\n") + "\n");
  ctx.info("AC67", "请求清单写在 AC67-" + ctx.name + "-requests.txt（" + all.length + " 条）");
  ctx.info("AC67", "「模型返回的文字按纯文本显示」要等第 3 开发步（要点卡片）做完再验；这一步只验「网页没有加载任何第三方的脚本」");
}

/* ---------- 总入口 ---------- */
export async function runAll(ctx) {
  ctx.evidence = ctx.evidence || EVIDENCE_DIR;
  const blocks = [blockStep1, block58, blockUncheck, blockReader, blockReloadClose, blockTwoWindows, blockStorageBrowser,
    async c => { await freshPage(c, "boundaries"); await blockBoundaries(c); },
    async c => { await freshPage(c, "toofew"); await blockTooFew(c); },
    async c => { await freshPage(c, "over60"); await blockOver60(c); },
    async c => { await freshPage(c, "garbled"); await blockGarbledRule(c); },
    blockNetwork];
  for (const b of blocks) { await b(ctx); }
}
