/* 导出中心的状态、真实文件字节与下载适配器。v0.2（TB303 至 TB306、TB406）。 */

import { docxFromBlocks } from "./docx.js";
import { buildReportData, reportBlocks, blocksToMarkdown, draftOnlyBlocks } from "./report.js";
import { buildReferenceRequest, parseReferences, referenceBlocks } from "./references.js";
import { mergeOcrDoc } from "./ocr.js";
import { createRunner } from "./runner.js";
import { failureFromError } from "./failures.js";

export async function browserDownload({ name, data, mime }) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = name; a.style.display = "none";
  document.body.appendChild(a);
  a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function createExportCenter(ctx, { a, pipeline, draftFlow = null, download = browserDownload, retryDelaysMs, timeoutMs, now = () => new Date() } = {}) {
  const S = ctx.S;
  const runner = createRunner({ concurrency: 1, retryDelaysMs, timeoutMs });
  let revision = 0, seq = 0, busy = "", lastKind = "report", error = "", references = [], referenceStatus = "idle", referenceError = "", referenceUsage = null;

  function markDirty(quiet = false) {
    revision++;
    S.exported = false; S.exportedAt = 0;
    if (quiet) { ctx.save(); ctx.frame.renderTop(); } else ctx.changed();
  }
  function available() { return a.state().gaps !== null; }
  function shouldWarn() { return available() && !S.exported; }
  function currentReport() { return buildReportData({ a, files: S.files, now: now(), draft: draftFlow?.state().draft || null }); }
  function currentBlocks() { return reportBlocks(currentReport()); }

  async function deliver(files, mime) {
    for (const file of files) await download({ ...file, mime: file.mime || mime });
  }
  async function run(kind) {
    if (busy) return { ok: false, reason: "正在导出，请稍等" };
    if (!available()) return { ok: false, reason: "还没有可导出的分析结果" };
    if (kind === "references" && !references.length) return { ok: false, needPreview: true, reason: "请先生成并核对参考文献预览" };
    if (kind === "draft" && !draftFlow?.state().draft) return { ok: false, reason: "还没有可单独导出的初稿" };
    busy = kind; lastKind = kind; error = "";
    const atRevision = revision;
    try {
      let blocks, stem;
      if (kind === "references") { blocks = referenceBlocks(references); stem = "参考文献表"; }
      else if (kind === "draft") { blocks = draftOnlyBlocks(draftFlow.state().draft); stem = "开题初稿"; }
      else { blocks = currentBlocks(); stem = "文献分析报告"; }
      const files = [
        { name: stem + ".docx", data: docxFromBlocks(blocks), mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
        { name: stem + ".md", data: new TextEncoder().encode(blocksToMarkdown(blocks)), mime: "text/markdown;charset=utf-8" },
      ];
      await deliver(files);
      if (revision === atRevision) { S.exported = true; S.exportedAt = Date.now(); }
      else { S.exported = false; S.exportedAt = 0; }
      error = "";
      return { ok: true, current: revision === atRevision, files: files.map(f => f.name) };
    } catch (e) {
      error = String(e?.message || e || "下载失败");
      return { ok: false, reason: error };
    } finally {
      busy = ""; ctx.changed();
    }
  }

  async function generateReferences() {
    if (busy || referenceStatus === "running") return { ok: false, reason: "正在读取题录，请稍等" };
    if (!available()) return { ok: false, reason: "还没有可读取题录的分析结果" };
    referenceStatus = "running"; referenceError = "";
    ctx.changed();
    try {
      const input = [];
      for (const d of a.includedDocs().filter(d => d.card && !d.titleOnly)) {
        const raw = await ctx.loadDoc(d.id), it = pipeline.item(d.id);
        const doc = raw && it?.ocr ? mergeOcrDoc(raw, it) : raw;
        input.push({ id: d.id, name: d.name, firstPage: doc?.pages?.find(p => p.page === 1)?.text || "" });
      }
      const req = buildReferenceRequest(input);
      const taskId = "references:" + (++seq);
      const r = await runner.add({ id: taskId, kind: "card", run: () => ctx.model.chat(req), validate: res => {
        const parsed = parseReferences(res?.content, input);
        return parsed.ok ? true : { ok: false, reason: parsed.reason };
      } });
      if (!r.ok) throw r.error;
      const parsed = parseReferences(r.result.content, input);
      if (!parsed.ok) throw Object.assign(new Error(parsed.reason), { kind: "invalid" });
      references = parsed.items.map(item => {
        const old = references.find(x => x.id === item.id);
        return old ? { ...item, title: old.title, authors: old.authors, year: old.year, source: old.source } : item;
      });
      referenceUsage = r.result.usage || null;
      referenceStatus = "done";
      markDirty();
      return { ok: true, items: references };
    } catch (e) {
      referenceStatus = references.length ? "done" : "failed";
      referenceError = failureFromError(e).message;
      return { ok: false, reason: referenceError };
    } finally {
      if (referenceStatus === "running") referenceStatus = references.length ? "done" : "failed";
      ctx.changed();
    }
  }

  function editReference(id, field, value) {
    if (!["title", "authors", "year", "source"].includes(field)) return false;
    const item = references.find(r => r.id === id || r.key === id);
    if (!item) return false;
    item[field] = String(value ?? "");
    markDirty(true);
    return true;
  }

  a.on(e => { if (["confirmed", "topic-done"].includes(e.type)) markDirty(); });
  draftFlow?.on(e => { if (["selected", "outline-done", "outline-edited", "draft-done", "reset"].includes(e.type)) markDirty(); });
  return {
    open() { S.maxStep = Math.max(S.maxStep, 7); ctx.frame.go(7); },
    available, shouldWarn, currentReport, currentBlocks,
    exportReport: () => run("report"), exportReferences: () => run("references"), exportDraft: () => run("draft"),
    retry: () => run(lastKind), generateReferences, editReference,
    topMessage() { return error ? '<b>导出没有成功。</b> <span class="small">' + String(error).replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c])) + '</span> <button type="button" class="tiny" data-act="exportRetry">重试</button>' : ""; },
    snapshot() { return { available: available(), exported: !!S.exported, exportedAt: S.exportedAt || 0, shouldWarn: shouldWarn(), busy, error, lastKind, referenceStatus, referenceError, referenceUsage, references: structuredClone(references) }; },
    get references() { return references; },
    get busy() { return busy; },
  };
}
