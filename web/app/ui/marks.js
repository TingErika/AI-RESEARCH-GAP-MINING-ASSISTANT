/* 文献清单的标签、笔记、筛选与备份控制。v0.1（TB401、TB402）。 */

import { escapeHtml as esc } from "../core/util.js";
import { makeMarksBackup, restoreMarksBackup, clearMarks } from "../core/marks.js";
import { browserDownload } from "../core/export.js";

const empty = { tags: [], note: "", irrelevant: false };
export function createMarksController(ctx) {
  const store = ctx.store;
  const keyOf = f => f.sha256 || f.sourceId || f.id;
  function get(f) { try { return store?.marks.get(keyOf(f)) || { ...empty }; } catch { return { ...empty }; } }
  function syncAnalysis() { if (ctx.analysis) for (const f of ctx.S.files) ctx.analysis.setIrrelevant(f.id, get(f).irrelevant); }
  async function update(id, patch) {
    if (ctx.S.readOnly || !store) return false;
    const f = ctx.fileById(id); if (!f) return false;
    try {
      await store.marks.set(keyOf(f), patch);
      if (Object.hasOwn(patch, "irrelevant")) { ctx.analysis?.setIrrelevant(id, !!patch.irrelevant); ctx.frame.renderDrawer(); }
      return true;
    } catch { ctx.frame.toast("标签或笔记保存失败，请检查浏览器存储空间", "err"); return false; }
  }
  function toolbar() {
    return '<div class="marks-tools"><label>按标签筛选 <input id="markFilter" type="text" value="' + esc(ctx.markFilter || "") + '" placeholder="输入标签的一部分"></label><button type="button" class="tiny" data-act="markFilterApply">筛选</button><button type="button" class="tiny" data-act="markFilterClear">清空筛选</button> <button type="button" class="tiny" data-act="marksExport">导出标签笔记备份</button><button type="button" class="tiny" data-act="marksImport">导入备份</button><input type="file" id="marksImport" class="hidden" accept=".json,application/json"><button type="button" class="tiny" data-act="marksClear"' + (ctx.S.readOnly ? " disabled" : "") + '>清空标签笔记</button><p class="small muted">标签和笔记只保存在本机；按 PDF 内容指纹对回。备份不含 Key、正文或分析结果。</p></div>';
  }
  function row(f) {
    const mark = get(f), disabled = ctx.S.readOnly ? " disabled" : "";
    return '<details class="mark-editor"><summary>标签/笔记</summary><div data-mark-for="' + esc(f.id) + '"><label class="small">标签（用逗号分开）<input type="text" data-live="markTags" data-id="' + esc(f.id) + '" value="' + esc(mark.tags.join(", ")) + '"' + disabled + '></label><label class="small">笔记<textarea data-live="markNote" data-id="' + esc(f.id) + '" rows="2"' + disabled + '>' + esc(mark.note) + '</textarea></label><label class="small"><input type="checkbox" data-live="markIrrelevant" data-id="' + esc(f.id) + '"' + (mark.irrelevant ? " checked" : "") + disabled + '> 不相关</label></div></details>';
  }
  async function exportBackup() {
    const names = Object.fromEntries(ctx.S.files.map(f => [keyOf(f), f.name]));
    const data = new TextEncoder().encode(JSON.stringify(makeMarksBackup(store?.marks.all() || {}, names), null, 2));
    try { await (ctx.downloadMarks || browserDownload)({ name: "标签笔记备份.json", data, mime: "application/json;charset=utf-8" }); ctx.frame.toast("标签笔记备份已导出", "ok"); }
    catch { ctx.frame.toast("备份导出没有成功，已有标签和笔记仍在，请重试", "err"); }
  }
  ctx.frame.act("markFilterApply", () => { ctx.markFilter = document.getElementById("markFilter")?.value.trim() || ""; ctx.frame.renderDrawer(); });
  ctx.frame.act("markFilterClear", () => { ctx.markFilter = ""; ctx.frame.renderDrawer(); });
  ctx.frame.act("marksExport", exportBackup);
  ctx.frame.act("marksImport", () => { if (!ctx.S.readOnly) document.getElementById("marksImport")?.click(); });
  ctx.frame.act("marksClear", () => ctx.frame.confirmBox("会清空本机保存的全部标签、笔记和不相关标记，文献正文不受影响。确定吗？", "清空", async () => {
    try { const n = await clearMarks(store); ctx.analysis?.restoreAll(); ctx.frame.renderAll(); ctx.frame.toast("已清空 " + n + " 篇的标签笔记", "ok"); } catch { ctx.frame.toast("清空失败，原有标签笔记没有删除", "err"); }
  }));
  ctx.frame.live("markTags", (ds, el) => update(ds.id, { tags: el.value.split(/[,，]/).map(x => x.trim()).filter(Boolean) }));
  ctx.frame.live("markNote", (ds, el) => update(ds.id, { note: el.value }));
  ctx.frame.live("markIrrelevant", (ds, el) => update(ds.id, { irrelevant: el.checked }));
  document.addEventListener("change", async e => {
    if (e.target.id !== "marksImport" || ctx.S.readOnly) return;
    const file = e.target.files?.[0]; e.target.value = ""; if (!file) return;
    try { const n = await restoreMarksBackup(store, await file.text()); syncAnalysis(); ctx.frame.renderAll(); ctx.frame.toast("已恢复 " + n + " 篇的标签笔记", "ok"); }
    catch (error) { ctx.frame.toast("导入失败：" + String(error?.message || error), "err"); }
  });
  return {
    toolbar, row, get,
    matches(f, filter) { const q = String(filter || "").trim().toLowerCase(); return !q || get(f).tags.some(tag => tag.toLowerCase().includes(q)); },
    snapshot() { return store ? structuredClone(store.marks.all()) : {}; },
  };
}
