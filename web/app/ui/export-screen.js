/* 第 7 屏提纲、初稿与导出中心。v0.2（TB303 至 TB306、TB405、TB406）。 */

import { escapeHtml as esc } from "../core/util.js";
import { blocksToHtml } from "../core/report.js";
import { formatReference } from "../core/references.js";
import { aiTag, AI_TAG } from "./analysis-view.js";

export function createExportScreen(ctx, { center }) {
  const { S, frame } = ctx;
  function render() {
    let h = '<h1>7 初稿和导出</h1><p class="lead">不选题也可以直接导出。这里提供真实报告和参考文献文件。</p>';
    if (!center.available()) return h + '<div class="box gray">还没有可导出的分析结果。先回到「确认」生成缺口和候选选题。</div><button type="button" data-act="nav" data-n="4">回到确认</button>';
    const st = center.snapshot(), hasDraft = !!ctx.draftFlow?.state().draft;
    h += ctx.draftScreen.render();
    h += '<div class="box ' + (st.exported ? "green" : "amber") + '" id="exportStatus">' + (st.exported ? "当前结果已导出。" : "还有结果没有导出。") + (st.busy ? " 正在导出，请稍等。" : "") + '</div>';
    h += '<section id="reportPreview"><h2 class="sub">报告预览 ' + aiTag(AI_TAG) + '</h2><p class="small muted">下面是即将写入 Word 和 Markdown 的同一份内容；模型文字按纯文本显示。</p><div class="row"><button type="button" class="primary" data-act="exportReport"' + (st.busy ? " disabled" : "") + '>导出报告（Word + Markdown）</button> <button type="button" data-act="exportDraft"' + ((!hasDraft || st.busy) ? " disabled" : "") + '>单独导出初稿（Word + Markdown）</button></div><details open><summary>展开/收起报告内容</summary><div class="report-preview">' + blocksToHtml(center.currentBlocks()) + '</div></details></section>';
    h += '<section id="referencesPreview"><h2 class="sub">参考文献表（GB/T 7714—2015）</h2><p class="small muted">从本次纳入且已出卡片文献的第一页读取；题名、作者、年份、来源可编辑，只影响导出文件，不改变分析结果。</p>';
    if (st.referenceError) h += '<div class="box red"><b>读取题录失败。</b>' + esc(st.referenceError) + ' 已有分析结果和已有题录都保留。</div>';
    h += '<div class="row"><button type="button" data-act="referencePreview"' + (st.referenceStatus === "running" || S.readOnly ? " disabled" : "") + '>' + (st.references.length ? "重新读取题录" : "生成参考文献预览") + '</button><button type="button" data-act="exportReferences"' + (!st.references.length || st.busy ? " disabled" : "") + '>导出参考文献（Word + Markdown）</button></div>';
    if (st.referenceStatus === "running") h += '<p class="small">正在从各篇第一页读取题录，请稍等。</p>';
    if (st.references.length) {
      if (st.references.some(r => r.simulated)) h += '<p class="small"><span class="st ocr">模拟题录</span> 这些条目来自模拟接口，仅供流程测试，不是真实出版信息核验。</p>';
      h += '<div class="ref-list">' + st.references.map((r, i) => '<div class="card" data-ref="' + esc(r.id) + '"><div class="small muted">[' + (i + 1) + '] ' + esc(r.key) + '</div>' + ["title", "authors", "year", "source"].map(field => '<label class="fld"><span class="t">' + ({ title: "题名", authors: "作者", year: "年份", source: "来源" }[field]) + '</span><input type="text" data-live="refField" data-id="' + esc(r.id) + '" data-field="' + field + '" value="' + esc(r[field]) + '"' + (S.readOnly ? " disabled" : "") + '></label>').join("") + '<p class="small">导出格式：' + esc(formatReference(r, i)) + '</p></div>').join("") + '</div>';
    }
    return h + "</section>";
  }

  async function toastResult(r, success) {
    if (r?.ok) frame.toast(success + (r.current === false ? "；导出期间结果变了，请重新导出当前结果" : ""), r.current === false ? "warn" : "ok");
    else if (r?.reason) frame.toast(r.reason, r.needPreview ? "" : "warn");
  }
  frame.act("exportReport", async () => toastResult(await center.exportReport(), "报告已导出 Word 和 Markdown"));
  frame.act("exportReferences", async () => toastResult(await center.exportReferences(), "参考文献已导出 Word 和 Markdown"));
  frame.act("exportDraft", async () => toastResult(await center.exportDraft(), "初稿已单独导出 Word 和 Markdown"));
  frame.act("exportRetry", async () => toastResult(await center.retry(), "重试导出成功"));
  frame.act("referencePreview", async () => toastResult(await center.generateReferences(), "参考文献预览已生成，请核对"));
  frame.live("refField", (ds, el) => {
    if (!center.editReference(ds.id, ds.field, el.value)) return;
    const status = document.getElementById("exportStatus");
    if (status) { status.className = "box amber"; status.textContent = "还有结果没有导出。"; }
  });
  return { render };
}
