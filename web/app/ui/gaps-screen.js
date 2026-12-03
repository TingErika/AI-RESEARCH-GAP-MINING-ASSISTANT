/* 第 5 步「看缺口」（v0.4；新增 TB306 导出入口与 TB308 对比表证据导航）。
   页面上有什么：生成期间「正在生成缺口」和预计要等多久；缺口出来后自动生成候选选题，这期间仍停在这一屏，显示「正在生成候选选题」；
   主题概览（名称、篇数、代表文献、主要结论带出处；每个主题一张对比表，超过 10 篇默认收起）；研究缺口清单（描述、类型、支撑文献及摘录和页码、
   核实状态、「基于本次 N 篇文献」、支撑篇数，按支撑从多到少）；空结果的说明和三个办法；出错时的原因和「重试」；这两步的实际用量。
   v0.2（2026-12-03）：是否确认过读取分析状态 st.confirmed。 */

import { escapeHtml as esc, formatTokens } from "../core/util.js";
import { costText, NO_PRICE_TEXT } from "../core/pricing.js";
import { cardHtml } from "./card-view.js";
import { aiTag, AI_TAG, evidenceHtml, VERIFY_NOTE, docLabel, shortName } from "./analysis-view.js";
import { GAP_TYPES, P15_EMPTY, P15_WAYS, FIRST_WAIT_GAP, etaText, MAX_CONCLUSIONS } from "../core/analysis-util.js";
import { GEN } from "../core/analysis.js";
import { CARD_ITEMS, NOT_FOUND } from "../core/card-parse.js";
import { vf } from "./card-view.js";
import { term } from "./terms.js";

export const GAPS_LEAD = "这批文献讲了什么、留下了哪些研究缺口。每一条都能点回原文核对证据。";
export const comparisonDefaultOpen = count => count <= 10;

export function createGapsScreen(ctx, { a }) {
  const { S, frame } = ctx;
  let renderTimer = null;
  const refresh = () => { if (S.step === 5) frame.renderStep(5); frame.renderFoot(); frame.renderTop(); };
  const dirty = () => { if (renderTimer) return; renderTimer = setTimeout(() => { renderTimer = null; refresh(); }, 60); };
  const $ = id => document.getElementById(id);

  function render() {
    let h = "<h1>5 看缺口</h1><p class=\"lead\">" + GAPS_LEAD.replace("研究缺口", term("研究缺口")) + '</p><p class="small muted">' + term("证据") + "</p>";
    if (!S.started) return h + '<div class="box gray">还没有开始分析。回到「上传」点「开始分析」。</div>';
    const st = a.state();
    if (!st.confirmed && st.phase === GEN.IDLE) return h + '<div class="box gray">还没有生成缺口。回到「确认」点「确认，生成缺口」。</div>';
    if (st.phase === GEN.GAP) return h + '<div class="box blue" id="genGapBox"><b>正在生成缺口</b>，请稍等。' + esc(etaText(a.eta("gap"))) + "。" + esc(FIRST_WAIT_GAP) + "</div>";
    if (st.phase === GEN.GAP_FAILED) return h + failBox("生成缺口失败", st, "要点卡片和归类都在。", st.gaps != null ? "下面是上一次的结果。" : "") + overviewHtml(st) + gapsHtml(st);
    /* 缺口出来了：主题概览 + 缺口清单，然后自动生成候选选题 */
    h += overviewHtml(st) + gapsHtml(st);
    if (st.phase === GEN.TOPIC) h += '<div class="box blue" id="genTopicBox"><b>正在生成' + (st.confirmedCount > 1 ? "重新生成" : "") + '候选选题</b>，请稍等。' + esc(etaText(a.eta("topic"))) + "。生成完「下一步」才可以点，这一屏仍然可以看。</div>";
    else if (st.phase === GEN.TOPIC_FAILED) h += failBox((st.confirmedCount > 1 ? "重算候选选题失败" : "生成候选选题失败") + "。", st, "缺口清单还在。");
    else if (st.phase === GEN.DONE) h += usageHtml(st);
    if (st.gaps !== null) h += '<div class="row" id="gapsExport"><button type="button" class="primary" data-act="exportOnly">导出</button><span class="small muted">进入导出中心，可下载 Word 和 Markdown。</span></div>';
    return h;
  }

  function failBox(title, st, keep, extra = "") {
    const f = st.fail;
    return '<div class="box red" id="genFailBox"><b>' + esc(title) + "</b>" + esc(f ? f.info.message : "自动重新请求 3 次仍失败。") + " " + esc(keep) + (extra ? " " + esc(extra) : "") + '<div class="row" style="margin-top:6px"><button type="button" data-act="analysisRetry">重试</button><span class="small muted">重试从失败的那一步接着做，不重复已经成功的那一步。</span></div></div>';
  }
  function usageHtml(st) {
    const u = a.usageReport();
    const t = u;
    const cost = t.costYuan == null ? NO_PRICE_TEXT : costText(t.costYuan);
    return '<div class="box green" id="genUsageBox"><b>缺口和选题已生成。</b>这两步的实际用量：输入 ' + formatTokens(t.inputTokens) + "、输出 " + formatTokens(t.outputTokens) + " tokens，共 " + t.requests + " 次请求（重新请求 " + t.retries + " 次）；费用：" + esc(cost) + (u.priceText && t.costYuan != null ? "（" + esc(u.priceText) + "）" : "") + "。</div>";
  }

  /* ---------- 主题概览（P16、P24） ---------- */
  function overviewHtml(st) {
    const topics = a.effectiveTopics().filter(t => t.docs.some(id => a.isIncluded(id)));
    let h = '<h2 class="sub">主题概览</h2><div class="row">' + aiTag(AI_TAG) + '<span class="small muted">每个主题的名称、篇数、代表文献、主要结论（带出处）。</span></div>';
    h += '<div class="row"><span class="small">按主题筛选文献：</span><select data-bind="themeFilter" id="themeFilter"><option value="">全部主题</option>' + topics.map(t => '<option value="' + esc(t.id) + '"' + (ctx.themeFilter === t.id ? " selected" : "") + '>' + esc(t.name) + "</option>").join("") + "</select></div>";
    for (const t of topics) {
      const list = t.docs.filter(id => a.isIncluded(id) && !a.doc(id)?.titleOnly);
      if (!list.length) continue;
      const reps = t.reps.filter(r => list.includes(r.id)).slice(0, 3);
      const big = !comparisonDefaultOpen(list.length);
      h += '<div class="theme"><div class="th"><b>' + esc(t.name) + '</b><span class="st">篇数 ' + list.length + "</span>" + (reps.length ? '<span class="small muted">代表文献：' + reps.map(r => esc(shortName(r.name))).join("、") + "</span>" : "") + "</div>";
      const concl = t.conclusions.filter(c => list.includes(c.docId)).slice(0, MAX_CONCLUSIONS);
      h += '<div class="concl"><b>主要结论</b> ' + aiTag(AI_TAG) + (concl.length ? "<ul>" + concl.map(c => '<li>' + esc(c.text) + '<div class="small">' + docLabel(a.docName(c.docId)) + ' <span class="ex">' + esc(c.quote) + '</span> <span class="meta">' + vf(true, c.verifyBy === "ocr") + ' · 第 ' + esc(c.page) + ' 页 · <button type="button" class="tiny" data-act="seeAnalysis" data-id="' + esc(c.docId) + '" data-page="' + esc(c.page) + '" data-quote="' + esc(c.quote) + '">查看原文</button></span></div></li>').join("") + "</ul>" : '<span class="small muted">这一主题没有带出处的主要结论。</span>') + "</div>";
      h += '<details class="tb"' + (big ? "" : " open") + '><summary>对比表（' + list.length + " 篇，每篇一行）" + (big ? "：篇数多，默认收起，点开查看" : "") + '</summary><div class="tb">' + cmpTable(list, t.id) + "</div></details></div>";
    }
    return h;
  }
  /* 对比表：每篇一行，列是研究问题、数据或材料、方法、主要结论，每格带页码和「查看原文」；「文中未找到」照写 */
  function cmpTable(list, topicId) {
    const positions = new Map();
    let cursor = 0;
    for (const id of list) for (const [i, it] of (a.doc(id)?.card?.items || []).slice(0, 4).entries()) if (!it.notFound && it.quote !== NOT_FOUND) positions.set(id + ":" + i, cursor++);
    return '<table><thead><tr><th>文献</th>' + [0, 1, 2, 3].map(i => "<th>" + CARD_ITEMS[i] + "</th>").join("") + "</tr></thead><tbody>" + list.map(id => {
      const d = a.doc(id);
      const it0 = d?.card?.items || [];
      return "<tr><td>" + docLabel(d.name) + "</td>" + [0, 1, 2, 3].map(i => {
        const it = it0[i];
        if (!it || it.notFound || it.quote === NOT_FOUND) return '<td><span class="muted">文中未找到</span></td>';
        return "<td>" + esc(it.text) + ' <span class="small muted">(' + AI_TAG + ")</span>" + '<div class="small">' + vf(it.verified, it.verifyBy === "ocr") + " · 第 " + esc(it.page) + ' 页 <button type="button" class="tiny" data-act="seeAnalysis" data-id="' + esc(id) + '" data-page="' + esc(it.page) + '" data-quote="' + esc(it.quote) + '" data-unverified="' + (it.verified ? "" : "1") + '" data-list="compare:' + esc(topicId) + '" data-i="' + positions.get(id + ":" + i) + '">查看原文</button></div></td>';
      }).join("") + "</tr>";
    }).join("") + "</tbody></table>";
  }

  /* ---------- 缺口清单（P15） ---------- */
  function gapsHtml(st) {
    const gaps = st.gaps;
    let h = '<h2 class="sub">研究缺口清单 <span class="small muted">' + (gaps && gaps.length ? "共 " + gaps.length + " 条，按支撑文献从多到少排" : "") + "</span></h2>" + aiTag(AI_TAG);
    h += '<p class="small muted">' + esc(VERIFY_NOTE) + "</p>";
    if (!gaps) return h;
    if (!gaps.length) return h + '<div class="box amber" id="gapsEmpty"><b>' + esc(P15_EMPTY(st.N)) + "</b><br>可以试三个办法：" + P15_WAYS.map(esc).join("；") + "。</div>";
    gaps.forEach((g, gi) => {
      h += '<div class="gap" id="gap-' + esc(g.id) + '"><div class="gt"><b>缺口 ' + (gi + 1) + "</b>" + '<span class="st title">' + esc(g.type) + '</span><span class="st">支撑文献 ' + g.supportCount + ' 篇</span><span class="st ok">基于本次 ' + g.N + " 篇文献</span></div>" +
        '<p style="margin:6px 0">' + esc(g.text) + " " + aiTag(AI_TAG) + "</p>" +
        g.quotes.map((q, i) => evidenceHtml(q, { fileId: q.docId, list: "gap:" + gi, i })).join("") +
        (g.dupGroups.length ? '<div class="small muted">其中 ' + g.dupGroups.map(gr => gr.map(id => "[" + esc(shortName(a.docName(id))) + "]").join(" 和 ")).join("；") + " 是同一研究的不同版本，只算 1 篇。</div>" : "") + "</div>";
    });
    return h;
  }

  /* ---------- 动作 ---------- */
  frame.act("analysisRetry", () => { const r = a.retry(); if (!r.ok) frame.toast(r.reason, "warn"); });
  frame.act("seeAnalysis", ds => ctx.openEvidence({ id: ds.id, page: +ds.page, quote: ds.quote, verified: !ds.unverified }, ds.id, { list: ds.list, index: Number(ds.i) }));
  /* 按主题筛选文献：设了以后文献清单抽屉只列这个主题里的 */
  frame.bind("themeFilter", (ds, el) => { ctx.themeFilter = el.value; frame.renderDrawer(); $("drawer").classList.add("on"); });
  a.on(e => { if (S.step === 5) dirty(); });

  return { render, refresh };
}
