/* 文献进清单（v0.3；题录不占 PDF 上限）：04 的 P4 全部规则（非 PDF、篇数、重复、大小、文件夹、带密码、已损坏）。
   顺序：每个文件先读一遍字节算指纹 → 去掉内容重复的 → 按文件名排序，清单里放得下的进清单（最多 60 篇）→
   只对进清单的那些在本机解析（抽文字、判定读取状态），解析完一篇存一篇（文件字节、每页文字、状态进 IndexedDB）。 */

import { sha256Hex } from "../core/fingerprint.js";
import { extractPdfText, classifyDocument, READ_STATUS, PROBLEM_TEXT } from "../core/pdf-text.js";
import { uid } from "../core/util.js";
import { READONLY_MSG } from "./state.js";

export const MAX_FILES = 60;
export const MAX_BYTES = 50 * 1048576;

function byName(a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); }

export function newFileSummary(x) {
  return {
    id: uid(), name: x.name, size: x.size, sha256: "", pageCount: 0, status: "", reason: "", ocrPages: [], ocrPageCount: 0,
    why: "", checked: true, proc: "wait", checking: true, password: null, chars: 0,
  };
}

export function createIntake(ctx) {
  const { S, frame } = ctx;
  let prepQ = Promise.resolve();     /* 排队：算指纹、去重、截到 60 篇、进清单（快） */
  let parseQ = Promise.resolve();    /* 排队：解析进清单的那几篇（慢，和下一批的进清单不互相等） */

  /* list: [{ name, size, file }]，或者 [{ dir: true }] 表示拖进来的是文件夹。
     返回的 Promise 在这一批解析完以后才结束 */
  function addFiles(list) {
    if (S.readOnly) { frame.toast(READONLY_MSG, "err"); return Promise.resolve(); }
    const msgs = [];
    const accepted = [];
    for (const x of list || []) {
      if (x.dir) { msgs.push("请拖入 PDF 文件，不是文件夹"); continue; }
      if (!/\.pdf$/i.test(x.name || "")) { msgs.push("只支持 PDF：" + x.name + " 没有加入"); continue; }
      if (x.size > MAX_BYTES) { msgs.push("单个文件不能超过 50 MB：" + x.name + " 没有加入"); continue; }
      accepted.push(x);
    }
    msgs.forEach(m => frame.toast(m, "warn"));
    let parsed = Promise.resolve();
    prepQ = prepQ.then(() => prepareBatch(accepted)).then(r => { parsed = r.done; }, e => { console.error("读取文件时出错：", e); });
    return prepQ.then(() => parsed);
  }

  /* 去重和截断都在解析以前做（04 的 P4 ②③）：不进清单的文件不解析，省掉白检查的那一遍。
     算指纹要读一遍字节，读完就放掉，不放着占内存；进清单的在解析时再读一次。
     「放得下」= 60 减去清单里已有的篇数：已有的一直留着，只在这批新的里面按文件名取前面的 */
  async function prepareBatch(accepted) {
    const uniq = [];
    let dups = 0;
    for (const x of accepted) {
      let sha256 = "";
      try { sha256 = await sha256Hex(await x.file.arrayBuffer()); } catch { /* 读不出字节的照常进清单，解析时会标成「已损坏」 */ }
      if (sha256 && (S.files.some(f => f.sha256 === sha256) || uniq.some(u => u.sha256 === sha256))) { dups++; continue; }
      uniq.push({ name: x.name, size: x.size, file: x.file, sha256 });
    }
    uniq.sort(byName);
    const room = Math.max(0, MAX_FILES - S.files.filter(f => f.status !== READ_STATUS.TITLE_ONLY).length);
    const enter = uniq.slice(0, room), drop = uniq.slice(room);
    if (drop.length) frame.toast("一次最多 60 篇，有 " + drop.length + " 篇没有加入", "warn");
    if (dups > 0) frame.toast("有 " + dups + " 个文件重复，只算了一份", "warn");
    const pending = enter.map(x => { const f = newFileSummary(x); f.sha256 = x.sha256; f._file = x.file; return f; });
    S.files.push(...pending);
    ctx.changed();
    const done = parseQ.then(() => parseBatch(pending)).catch(e => { console.error("解析文件时出错：", e); });
    parseQ = done;
    return { done };
  }

  async function parseBatch(pending) {
    for (const f of pending) {
      if (!ctx.fileById(f.id)) continue;   /* 中途被清空了 */
      try { await parseOne(f, f._file); }
      catch (e) {
        console.error("解析 " + f.name + " 出错：", e);
        Object.assign(f, { checking: false, status: READ_STATUS.BROKEN, why: PROBLEM_TEXT.broken });
        ctx.changed();
      }
      f._file = null;
    }
  }

  /* 解析一篇（去重和截断在前面做过了，这里不再判重复） */
  async function parseOne(f, file) {
    const buf = await file.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    Object.assign(f, { sha256 });
    const r = await extractPdfText(buf, { password: f.password || undefined });
    if (!r.ok) {
      /* 打不开的也把文件字节存下来，「重试」时才能重新读（04 的 ER04） */
      Object.assign(f, { checking: false, status: r.kind === "password" ? READ_STATUS.LOCKED : READ_STATUS.BROKEN, why: PROBLEM_TEXT[r.kind] || PROBLEM_TEXT.broken, pageCount: 0 });
      await ctx.saveDoc({ id: f.id, name: f.name, size: f.size, sha256, pageCount: 0, status: f.status, reason: "", ocrPages: [], why: f.why, password: f.password || null, bytes: buf, pages: [] });
      ctx.changed();
      return true;
    }
    const c = classifyDocument(r.pages);
    const chars = r.pages.reduce((s, p) => s + (p.text || "").length, 0);
    Object.assign(f, {
      checking: false, status: c.status, reason: c.reason, pageCount: r.pageCount,
      ocrPages: c.ocrPages, ocrPageCount: c.ocrPageCount, why: "", chars,
      pageErrors: r.pageErrors.length,
    });
    await ctx.saveDoc({
      id: f.id, name: f.name, size: f.size, sha256, pageCount: r.pageCount, status: c.status, reason: c.reason,
      ocrPages: c.ocrPages, why: "", password: f.password || null, bytes: buf, pages: r.pages,
    });
    ctx.changed();
    return true;
  }

  /* 「重试」：已损坏的重新读一遍；带密码的先问密码 */
  async function retry(id, password) {
    const f = ctx.fileById(id);
    if (!f) return;
    const doc = await ctx.loadDoc(id);
    const bytes = doc ? doc.bytes : null;
    if (!bytes) { frame.toast("这一篇的文件内容没有存下来，请去掉它重新加入", "warn"); return; }
    Object.assign(f, { checking: true, password: password || null });
    ctx.changed();
    try {
      const r = await extractPdfText(bytes, { password: f.password || undefined });
      if (!r.ok) {
        Object.assign(f, { checking: false, status: r.kind === "password" ? READ_STATUS.LOCKED : READ_STATUS.BROKEN, why: PROBLEM_TEXT[r.kind] || PROBLEM_TEXT.broken });
        ctx.changed();
        frame.toast("还是打不开。" + f.why + "。可以取消勾选，或者不带它继续", "warn");
        return;
      }
      const c = classifyDocument(r.pages);
      Object.assign(f, { checking: false, status: c.status, reason: c.reason, pageCount: r.pageCount, ocrPages: c.ocrPages, ocrPageCount: c.ocrPageCount, why: "" });
      const d = { ...(doc || {}), pageCount: r.pageCount, status: c.status, reason: c.reason, ocrPages: c.ocrPages, why: "", password: f.password || null, pages: r.pages };
      await ctx.saveDoc(d);
      ctx.changed();
      frame.toast("这一篇能打开了", "ok");
    } catch (e) {
      Object.assign(f, { checking: false, status: READ_STATUS.BROKEN, why: PROBLEM_TEXT.broken });
      ctx.changed();
      frame.toast("还是打不开。" + PROBLEM_TEXT.broken + "。可以取消勾选，或者不带它继续", "warn");
    }
  }

  return { addFiles, retry };
}
