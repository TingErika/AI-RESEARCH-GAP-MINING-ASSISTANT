/* 第 4 步「确认」（v0.4）：归类把关、重算与 P42 提纲/初稿清除确认。
   页面上有什么：按主题分组的文献清单（主题名称、篇数、代表文献、主要结论带出处），每篇一行：纳入勾选、文献、主题（可换、可新建）、要点卡片入口、提示
   （疑似同一研究的不同版本、因标记为不相关而没有纳入、能用的证据太少）；「我的研究方向」的填写框（选填，带说明和示例）；
   「确认，生成缺口」按钮和旁边的一句话；P39 的顶部提示（可以点「继续」）；「全部恢复纳入」。
   三件事都可以不改：文献默认全部纳入，归类默认用工具给的，研究方向默认空着（AC34）。
   v0.2（2026-12-03）：修复新建主题的取值；题录只显示专用的一行；确认、重算和待重算提示读取分析状态，不读无关的全局字段。 */

import { escapeHtml as esc, formatTokens, formatDuration } from "../core/util.js";
import { costText, NO_PRICE_TEXT } from "../core/pricing.js";
import { $ } from "./frame.js";
import { cardHtml } from "./card-view.js";
import { aiTag, AI_TAG, docLabel, shortName } from "./analysis-view.js";
import { P19_PLACEHOLDER, P19_NOTE, P25_REASON, P31_FEW, MAX_REPS } from "../core/analysis-util.js";
import { MIN_VERIFIED } from "../core/verify.js";
import { term } from "./terms.js";

export const CONFIRM_LEAD = "生成缺口之前，请你把关一次。三件事都可以不改，每一项都有默认值。";
export const CONFIRM_STEPS = ["剔除不想纳入分析的文献：取消勾选就行。", "修改工具给的文献归类：给文献换一个主题。", "填写我的研究方向（选填）：告诉工具你大概想做的方向。"];
export const CONFIRM_BUTTON = "确认，生成缺口";
export const CONFIRM_HINT = "点「确认，生成缺口」。之后缺口和候选选题自动连续生成，中间不再等你操作。";
export const RECALC_NOTE = "这次是重算：只重新生成缺口和选题，要点卡片不重算。";
export const NEW_TOPIC = "新建主题…";

export function createConfirmScreen(ctx, { a }) {
  const { S, frame } = ctx;
  const nameOf = id => (a.docName(id) || "");
  let renderTimer = null;
  const refresh = () => { frame.renderStep(4); frame.renderFoot(); frame.renderTop(); };
  const dirty = () => { if (renderTimer) return; renderTimer = setTimeout(() => { renderTimer = null; refresh(); }, 60); };

  function render() {
    let h = "<h1>4 确认</h1><p class=\"lead\">" + CONFIRM_LEAD + "</p>";
    const g = a.state().grouping;
    if (!S.started) return h + '<div class="box gray">还没有开始分析。回到「上传」点「开始分析」。</div>';
    if (g.status === "idle") return h + '<div class="box blue"><b>正在归类</b>，请稍等。按要点卡片把文献分成几个主题。</div>';
    if (g.status === "running") return h + '<div class="box blue"><b>正在归类</b>，请稍等。按要点卡片把文献分成几个主题。</div>';
    if (g.status === "failed") return h + '<div class="box red"><b>归类失败。</b>' + esc(g.fail.message) + ' 要点卡片都在。<div class="row" style="margin-top:6px"><button type="button" data-act="analysisRetry">重试</button></div></div>';
    h += lowNoticeHtml() + '<div class="box gray"><ol>' + CONFIRM_STEPS.map(s => "<li>" + esc(s) + "</li>").join("") + "</ol></div>";
    h += irrelevantHtml();
    if (a.busy() && a.state().confirmed) h += '<div class="box blue" id="recalcBox"><b>正在重算</b>缺口和选题，请稍等。要点卡片不重算。</div>';
    h += topicsHtml();
    h += directionHtml();
    h += recalcHtml();
    h += confirmBoxHtml();
    return h;
  }

  /* P39、ER50：已核实不到 3 条的文献超过纳入的四成，顶部提示，可以点「继续」 */
  function lowNoticeHtml() {
    const inc = a.includedDocs();
    const low = inc.filter(d => (d.card?.items || []).filter(x => x.verified && !x.notFound).length < MIN_VERIFIED).length;
    if (!inc.length || low / inc.length <= 0.4) return "";
    if (a.state().lowDismissed) return "";
    return '<div class="box amber" id="lowBox"><b>有 ' + low + " 篇文献可信证据太少，建议换模型后再试。</b> <button type=\"button\" class=\"small\" data-act=\"lowOk\">继续</button></div>";
  }
  /* P25：标记为不相关的默认剔除，标出原因，可以「全部恢复纳入」 */
  function irrelevantHtml() {
    const marked = Object.keys(a.state().irrelevantMark);
    const excluded = marked.filter(id => !a.isIncluded(id));
    if (!excluded.length) return "";
    return '<div class="box amber" id="irrelevantBox">有 ' + excluded.length + ' 篇因为标记了「不相关」没有纳入。<button type="button" class="small" data-act="restoreAll">全部恢复纳入</button></div>';
  }

  function topicsHtml() {
    const topics = a.effectiveTopics();
    const titles = a.titleOnlyDocs();
    const pairs = a.versions();
    let h = '<h2 class="sub">按' + term("主题") + '分组的文献</h2><div class="row">' + aiTag(AI_TAG) + '<span class="small muted">主题名称、主要结论的概括由模型生成；可以把文献移到别的主题，或者新建主题；不能改主题名称。</span></div>';
    if (!topics.length && !titles.length) h += '<p class="muted">还没有出了要点卡片的文献。</p>';
    for (const t of topics) {
      const inc = t.docs.filter(id => a.isIncluded(id));
      const reps = t.reps.filter(r => inc.includes(r.id)).slice(0, MAX_REPS);
      h += '<div class="theme" id="topic-' + esc(t.id) + '"><div class="th"><b>' + esc(t.name) + '</b><span class="st">篇数 ' + inc.length + "</span>" + (reps.length ? '<span class="small muted">代表文献：' + reps.map(r => esc(shortName(r.name))).join("、") + "</span>" : '<span class="small muted">（这一主题没有纳入的文献）</span>') + (t.userMade ? '<span class="st title">你新建的主题</span>' : "") + "</div>";
      if (t.conclusions.length) h += '<div class="concl"><b>主要结论</b> ' + aiTag(AI_TAG) + '<ul>' + t.conclusions.map(c => '<li>' + esc(c.text) + '<div class="small">' + docLabel(nameOf(c.docId)) + ' <span class="ex">' + esc(c.quote) + '</span> <span class="meta">第 ' + esc(c.page) + ' 页 · <button type="button" class="tiny" data-act="seeAnalysis" data-id="' + esc(c.docId) + '" data-page="' + esc(c.page) + '" data-quote="' + esc(c.quote) + '">查看原文</button></span></div></li>').join("") + "</ul></div>";
      h += '<table><thead><tr><th>纳入</th><th>文献</th><th>主题</th><th>要点卡片</th><th>提示</th></tr></thead><tbody>';
      h += dupAdjacent(t.docs.filter(id => !a.doc(id)?.titleOnly), pairs).map(id => rowHtml(id, t, topics, pairs)).join("");
      /* 只有题录的文献也列在这里，但没有全文，不当支撑文献 */
      const tl = titles.filter(x => t.docs.includes(x.id));
      h += tl.map(d => '<tr class="excluded"><td class="center"><input type="checkbox" disabled></td><td class="nm-cell" title="' + esc(d.name) + '">' + esc(d.name) + '</td><td>' + esc(t.name) + '</td><td><span class="muted small">没有</span></td><td><span class="st title">只有题录</span> <span class="small muted">只有题录，没有全文，不当缺口和选题的支撑文献。</span></td></tr>').join("");
      h += "</tbody></table></div>";
    }
    return h;
  }
  /* 疑似同一研究的不同版本并排列出（P12） */
  function dupAdjacent(list, pairs) {
    const out = [], seen = new Set();
    for (const id of list) {
      if (seen.has(id)) continue;
      out.push(id); seen.add(id);
      const p = partner(pairs, id);
      if (p && list.includes(p) && !seen.has(p)) { out.push(p); seen.add(p); }
    }
    return out;
  }
  const partner = (pairs, id) => { for (const p of pairs) { if (p.a.id === id) return p.b.id; if (p.b.id === id) return p.a.id; } return null; };
  function rowHtml(id, t, topics, pairs) {
    const d = a.doc(id);
    if (!d) return "";
    const inc = a.isIncluded(id);
    const code = shortName(d.name);
    const verified = (d.card?.items || []).filter(x => x.verified && !x.notFound).length;
    const p = partner(pairs, id);
    let tips = "";
    if (p && a.isIncluded(p) && inc) tips += '<div><span class="st ocr">疑似同一研究的不同版本</span> <span class="small muted">和 [' + esc(shortName(nameOf(p))) + "] 是同一项研究。两项都留着，算支撑篇数时只算 1 篇。</span> <button type=\"button\" class=\"tiny\" data-act=\"seeDoc\" data-id=\"" + esc(p) + '">看另一篇</button></div>';
    if (a.state().irrelevantMark[id] && !inc) tips += '<div class="small muted">' + esc(P25_REASON) + "</div>";
    if (verified < MIN_VERIFIED) tips += '<div class="small">能用的证据太少，不当支撑文献</div>';
    return '<tr' + (inc ? "" : ' class="excluded"') + ' data-doc="' + esc(id) + '"><td class="center"><label><input type="checkbox" data-bind="analysisExclude" data-id="' + esc(id) + '"' + (inc ? " checked" : "") + "> " + '<span class="st ' + (inc ? "ok" : "wait") + '">' + (inc ? "纳入" : "已剔除") + "</span></label></td>" +
      '<td class="nm-cell" title="' + esc(d.name) + '">' + esc(d.name) + "</td>" +
      '<td><select data-bind="analysisMove" data-id="' + esc(id) + '" aria-label="给 ' + esc(code) + ' 换主题">' + topics.map(x => '<option value="' + esc(x.id) + '"' + (x.id === t.id ? " selected" : "") + ">" + esc(x.name) + "</option>").join("") + '<option value="__new">' + esc(NEW_TOPIC) + "</option></select></td>" +
      '<td><details class="card-pop"><summary>查看</summary>' + cardHtml({ name: d.name, proc: "已完成", verifiedCount: verified }, d.card, { fileId: id }) + "</details></td>" +
      "<td>" + tips + "</td></tr>";
  }

  function directionHtml() {
    return '<div class="box"><label class="fld"><span class="t">我的研究方向（选填）</span><input type="text" data-live="analysisDirection" id="directionIn" value="' + esc(a.state().direction) + '" placeholder="' + esc(P19_PLACEHOLDER) + '" style="min-width:420px"><span class="exp">' + esc(P19_NOTE) + "</span></label></div>";
  }

  function recalcHtml() {
    if (!a.state().confirmed) return "";
    const est = a.recalcEstimate(), actual = a.lastRunReport();
    let h = '<div class="box" id="recalcEstimate"><b>重算预计（估算）</b>：';
    h += est.ok ? '费用约 ' + est.cost.low + ' 至 ' + est.cost.high + ' 元；用时约 ' + est.minutes.low + ' 至 ' + est.minutes.high + ' 分钟。只重算缺口和选题，不重新请求要点卡片。' : '费用和用时暂时估不出来：' + esc(est.reasons.join("、"));
    h += '</div>';
    if (actual.durationMs != null) h += '<div class="box green" id="recalcActual"><b>最近一次生成的实际结果</b>：输入 ' + formatTokens(actual.inputTokens) + '、输出 ' + formatTokens(actual.outputTokens) + ' tokens；费用：' + esc(actual.costYuan == null ? NO_PRICE_TEXT : costText(actual.costYuan)) + '；用时约 ' + formatDuration(actual.durationMs / 1000) + '。</div>';
    return h;
  }

  function confirmBoxHtml() {
    const c = a.canConfirm();
    const n = a.includedDocs().length;
    const few = n < 5;
    let hint = c.reason || CONFIRM_HINT;
    if (c.ok) {
      hint = (a.state().confirmed ? RECALC_NOTE + " " : "") + CONFIRM_HINT;
      if (few) hint = P31_FEW + "。" + hint;
    }
    let h = '<div class="box' + (few ? " amber" : "") + '" id="confirmBox"><div class="row"><button type="button" class="primary" data-act="analysisConfirm"' + (c.ok ? "" : " disabled") + ">" + CONFIRM_BUTTON + "</button>" + (a.busy() && a.state().confirmed ? '<span class="st run">正在重算</span>' : "") + '<span class="small muted">' + esc(hint) + "</span></div>";
    if (a.state().confirmed && a.state().dirty) h += '<p class="small" style="margin:8px 0 0">确认内容改过，还没重算：点「' + CONFIRM_BUTTON + '」只重算缺口和选题。</p>';
    return h + "</div>";
  }

  /* ---------- 动作 ---------- */
  function doConfirm() {
    const r0 = a.canConfirm();
    if (!r0.ok) { frame.toast(r0.reason, "warn"); return; }
    const go = () => {
      const r = a.confirm({ confirm: true });
      if (r.needConfirm) { frame.confirmBox(r.message, "确定", () => a.confirm({ confirm: true }), "重新生成以前请确认"); return; }
      if (!r.ok) { frame.toast(r.reason, "warn"); return; }
      ctx.draftFlow?.reset("确认内容已改，已有提纲和初稿已清除，请重新选择题");
      S.maxStep = Math.max(S.maxStep, 5);
      frame.go(5);
    };
    /* P42：已有提纲或初稿时先弹确认（第 7 步做好以前 hasOutline 一直是假） */
    if (a.hasOutline()) { frame.confirmBox("已有的提纲和初稿将被清除，重新生成要再花一次费用。确定吗？", "确定", go, "重新生成以前请确认"); return; }
    go();
  }
  function doMove(ds, el) {
    if (el.value === "__new") {
      frame.modal("新建主题", '<p>给新的主题起个名字（用中文，不超过 15 个字）。</p><input type="text" id="newTopicName" maxlength="15" style="width:320px" placeholder="例如：人工智能与就业质量">', [{ label: "取消", act: () => refresh() }, { label: "确定", primary: true, act: () => {
        const nm = ($("newTopicName") || {}).value || "";
        const r = a.createTopic(nm);
        if (!r.ok) { frame.toast(r.reason, "warn"); return; }
        a.move(ds.id, r.id);
        frame.toast("已新建主题「" + r.name + "」", "ok");
      } }]);
      return;
    }
    const r = a.move(ds.id, el.value);
    if (!r.ok) frame.toast(r.reason, "warn");
  }
  frame.act("analysisConfirm", doConfirm);
  frame.act("analysisRetry", () => { const r = a.retry(); if (!r.ok) frame.toast(r.reason, "warn"); });
  frame.act("lowOk", () => a.dismissLow());
  frame.act("restoreAll", () => { a.restoreAll(); frame.toast("已全部恢复纳入", "ok"); });
  frame.act("seeAnalysis", ds => ctx.openEvidence({ id: ds.id, page: +ds.page, quote: ds.quote, verified: !ds.unverified }, ds.id, { list: ds.list, index: Number(ds.i) }));
  frame.act("seeDoc", ds => { ctx.reader.open({ fileId: ds.id, page: 1 }); });
  frame.bind("analysisExclude", (ds, el) => { a.exclude(ds.id, !el.checked); refresh(); });
  frame.bind("analysisMove", (ds, el) => doMove(ds, el));
  frame.live("analysisDirection", (ds, el) => a.setDirection(el.value));
  a.on(e => { if (S.step === 4) dirty(); });

  return { render, refresh };
}
