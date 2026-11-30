/* 文献进清单：04 的 P4 全部规则（非 PDF、篇数、重复、大小、文件夹、带密码、已损坏），
   每个文件在本机解析（抽文字、判定读取状态），解析完一篇存一篇（文件字节、每页文字、状态进 IndexedDB）。 */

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
  let queue = Promise.resolve();

  /* list: [{ name, size, file }]，或者 [{ dir: true }] 表示拖进来的是文件夹 */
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
    const pending = accepted.map(x => { const f = newFileSummary(x); f._file = x.file; return f; });
    S.files.push(...pending);
    ctx.changed();
    msgs.forEach(m => frame.toast(m, "warn"));
    queue = queue.then(() => processBatch(pending)).catch(e => { console.error("解析文件时出错：", e); });
    return queue;
  }

  async function processBatch(pending) {
    let dups = 0;
    for (const f of pending) {
      if (!ctx.fileById(f.id)) continue;   /* 中途被清空了 */
      try { dups += (await parseOne(f, f._file)) ? 0 : 1; }
      catch (e) {
        console.error("解析 " + f.name + " 出错：", e);
        Object.assign(f, { checking: false, status: READ_STATUS.BROKEN, why: PROBLEM_TEXT.broken });
        ctx.changed();
      }
      f._file = null;
    }
    /* 多于 60 篇：去掉重复的以后，按文件名排序，排在前面的 60 个进清单（04 的 P4 第②条） */
    if (S.files.length > MAX_FILES) {
      const sorted = [...S.files].sort(byName);
      const drop = sorted.slice(MAX_FILES);
      for (const d of drop) { await ctx.removeDoc(d.id); S.files.splice(S.files.indexOf(d), 1); }
      frame.toast("一次最多 60 篇，有 " + drop.length + " 篇没有加入", "warn");
    }
    if (dups > 0) frame.toast("有 " + dups + " 个文件重复，只算了一份", "warn");
    ctx.changed();
  }

  /* 解析一篇。返回 false 表示它是重复的，已经从清单里去掉 */
  async function parseOne(f, file) {
    const buf = await file.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const dup = S.files.find(x => x !== f && x.sha256 && x.sha256 === sha256);
    if (dup) { S.files.splice(S.files.indexOf(f), 1); ctx.changed(); return false; }
    Object.assign(f, { sha256 });
    ctx.changed();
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
