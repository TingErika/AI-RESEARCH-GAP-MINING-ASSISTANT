/* 上传屏的 OpenAlex 检索与题录选择。v0.1（TB403、TB404）。 */

import { escapeHtml as esc } from "../core/util.js";
import { READ_STATUS } from "../core/pdf-text.js";
import { searchOpenAlex, safeHttps } from "../core/openalex.js";
import { UPLOAD_LOCKED } from "./upload.js";

export function createSearchScreen(ctx) {
  let query = "", status = "idle", results = [], error = "", selected = new Set();
  const locked = () => !!ctx.analysis?.gapsGenerated();
  const busy = () => status === "running";
  function render() {
    const lock = locked(), mock = !!ctx.mock;
    let h = '<section id="onlineSearch"><h2 class="sub">联网找文献</h2><p class="small muted">只从 OpenAlex 获取题录，不下载全文；不带模型 Key。' + (mock ? "当前为模拟检索，模拟题录不是真实检索结果。" : "") + '</p><div class="row"><input type="text" id="searchQuery" data-live="searchQuery" value="' + esc(query) + '" placeholder="例如：artificial intelligence employment" style="min-width:320px"' + ((busy() || lock || ctx.S.readOnly) ? " disabled" : "") + '><button type="button" data-act="searchOpenAlex"' + ((busy() || lock || ctx.S.readOnly) ? " disabled" : "") + '>' + (busy() ? "正在检索" : "联网找文献") + '</button></div>';
    if (lock) h += '<p class="small muted">缺口已经生成，不能借检索增加文献；要增减请回到「确认」。</p>';
    if (error) h += '<div class="box ' + (status === "empty" ? "gray" : "red") + '" id="searchError">' + esc(error) + '</div>';
    if (results.length) {
      h += '<p class="small">共 ' + results.length + ' 条，保持检索相关度顺序。勾选题录后加入清单。</p><div class="search-results">' + results.map((r, i) => '<article class="search-item"><label><input type="checkbox" data-bind="searchPick" data-id="' + esc(r.id) + '"' + (selected.has(r.id) ? " checked" : "") + ((lock || ctx.S.readOnly) ? " disabled" : "") + '> 选择</label><h3>' + esc(r.title) + '</h3><p class="small">' + esc(r.authors || "作者未列出") + '；' + esc(r.year || "年份未列出") + '；' + esc(r.source || "来源未列出") + '</p><p class="small">' + esc(r.abstract || "没有摘要") + '</p><a href="' + esc(safeHttps(r.link)) + '" target="_blank" rel="noopener noreferrer">打开安全题录链接</a></article>').join("") + '</div><button type="button" class="primary" data-act="addTitles"' + ((!selected.size || lock || ctx.S.readOnly) ? " disabled" : "") + '>加入所选 ' + selected.size + ' 篇题录</button>';
    }
    return h + "</section>";
  }
  async function search() {
    if (busy()) return;
    if (locked()) { ctx.frame.toast(UPLOAD_LOCKED, "warn"); return; }
    query = document.getElementById("searchQuery")?.value.trim() || query;
    if (!query) { error = "请先输入检索关键词"; status = "failed"; ctx.changed(); return; }
    status = "running"; error = ""; results = []; selected.clear(); ctx.changed();
    try {
      results = await searchOpenAlex(query, { fetchImpl: ctx.searchFetch });
      status = results.length ? "done" : "empty";
      if (!results.length) error = "没有找到，请换一个关键词";
    } catch (e) { results = []; status = "failed"; error = String(e?.message || e); }
    finally { ctx.changed(); }
  }
  function addTitles() {
    if (locked() || ctx.S.readOnly) { ctx.frame.toast(UPLOAD_LOCKED, "warn"); return; }
    const chosen = results.filter(r => selected.has(r.id));
    if (!chosen.length) return;
    const existing = new Set(ctx.S.files.map(f => f.sourceId));
    const additions = chosen.filter(r => !existing.has(r.id)).map(r => ({
      id: "openalex:" + r.id, sourceId: r.id, sha256: "openalex:" + r.id, name: r.title, size: 0,
      title: r.title, authors: r.authors, year: r.year, source: r.source, abstract: r.abstract, link: safeHttps(r.link), simulated: r.simulated,
      status: READ_STATUS.TITLE_ONLY, reason: "联网检索题录，没有全文", why: "", pageCount: 0, ocrPages: [], ocrPageCount: 0,
      checked: true, checking: false, proc: "wait", password: null, chars: 0,
    }));
    ctx.S.files.push(...additions); selected.clear(); ctx.changed(); ctx.frame.toast("已加入 " + additions.length + " 篇题录；它们没有全文，不当证据", "ok");
  }
  ctx.frame.act("searchOpenAlex", search); ctx.frame.act("addTitles", addTitles);
  ctx.frame.live("searchQuery", (ds, el) => { query = el.value; });
  ctx.frame.bind("searchPick", (ds, el) => { if (el.checked) selected.add(ds.id); else selected.delete(ds.id); ctx.frame.renderStep(2); });
  return { render, search, addTitles, snapshot() { return { query, status, error, selected: [...selected], results: structuredClone(results), simulated: !!ctx.mock }; }, reset() { query = ""; status = "idle"; results = []; error = ""; selected.clear(); } };
}
