/* 第 6 步「看选题」（v0.4；04 的 4.7、TB114、TB301、TB302、TB306、TB405、AC64）。
   页面上有什么：3 至 5 个候选选题按总分从高到低；对比表（三项分数、总分、排序理由，旁边「AI 评分」和评分规则）；每个选题的 7 项内容、研究思路提示
   （「来自某篇文献的做法」附出处，或「AI 的推测」）；「查看原文」；「选这个，生成初稿」先出提纲，确认后才写全文。
   合格的候选不足 3 个时写明原因和三个办法；一个也没有时指回步骤 5。 */

import { escapeHtml as esc } from "../core/util.js";
import { aiTag, AI_TAG, AI_SCORE_TAG, AI_SCORE_NOTE, evidenceHtml, ideaTag, scoringRuleHtml, docLabel, shortName } from "./analysis-view.js";
import { P15_WAYS, IDEA_PARTS, IDEA_FROM_DOC, IDEA_AI, MIN_TOPICS } from "../core/analysis-util.js";
import { resolveIdeas } from "../core/analysis-prompt.js";
import { GEN } from "../core/analysis.js";
import { ER42_NO_KEY } from "../core/analysis-util.js";
import { term } from "./terms.js";

export const TOPICS_LEAD = "给出 3 至 5 个带证据的候选选题，并排比较、排序。";
export const PICK_BUTTON = "选这个，生成初稿";

export function createTopicsScreen(ctx, { a }) {
  const { S, frame } = ctx;
  let renderTimer = null;
  const refresh = () => { if (S.step === 6) frame.renderStep(6); frame.renderFoot(); frame.renderTop(); };
  const dirty = () => { if (renderTimer) return; renderTimer = setTimeout(() => { renderTimer = null; refresh(); }, 60); };

  function render() {
    let h = "<h1>6 看选题</h1><p class=\"lead\">" + TOPICS_LEAD.replace("候选选题", term("候选选题")) + "</p>";
    if (!S.started) return h + '<div class="box gray">还没有开始分析。回到「上传」点「开始分析」。</div>';
    const st = a.state();
    if (st.phase === GEN.TOPIC_FAILED) return h + '<div class="box red"><b>生成候选选题失败。</b>' + esc(st.fail.info.message) + ' 缺口清单还在。<div class="row" style="margin-top:6px"><button type="button" data-act="analysisRetry">重试</button><button type="button" data-act="nav" data-n="5">回到看缺口</button></div></div>';
    if (st.phase !== GEN.DONE || !st.topics) return h + '<div class="box blue">候选选题还没生成完，请稍等。生成完「下一步」才可以点。<button type="button" class="small" data-act="nav" data-n="5">回到看缺口</button></div>';
    const T = st.topics;
    if (!T.length) return h + '<div class="box amber"><b>这次一个候选选题也没有生成。</b>合格的缺口太少，或者支撑证据不够 3 条。可以回到「看缺口」看看现有的缺口。</div><div class="row"><button type="button" data-act="nav" data-n="5">回到看缺口</button><button type="button" data-act="exportOnly">直接去导出</button></div>';
    /* 合格的候选不足 3 个：有几个显示几个，写明原因和可以怎么做（P18） */
    if (T.length < MIN_TOPICS) h += '<div class="box amber" id="fewTopics"><b>这次只生成了 ' + T.length + " 个候选选题。</b>原因：合格的缺口少，或者支撑证据不够 3 条。可以试：" + P15_WAYS.map(esc).join("；") + "。</div>";
    /* 对比表 */
    h += '<h2 class="sub">对比表</h2><div class="row">' + aiTag(AI_SCORE_TAG) + '<span class="small muted">' + esc(AI_SCORE_NOTE) + "</span></div>" +
      '<table id="topicTable"><thead><tr><th>排序</th><th>候选选题</th><th class="num">有新意</th><th class="num">有价值</th><th class="num">文献支撑</th><th class="num">总分</th><th>排序理由</th></tr></thead><tbody>' +
      T.map(t => "<tr><td>" + t.rank + "</td><td>" + esc(t.title) + '</td><td class="num">' + t.novelty + '</td><td class="num">' + t.value + '</td><td class="num">' + t.support + '</td><td class="num"><b>' + t.total.toFixed(1) + "</b></td><td>" + esc(t.rankReason) + "</td></tr>").join("") + "</tbody></table>";
    h += scoringRuleHtml();
    /* 每个选题的详情 */
    h += '<h2 class="sub">每个选题的详情</h2><div class="row">' + aiTag(AI_TAG) + '<span class="small muted">点题目展开，看每个选题的 7 项内容。</span></div>';
    const noKey = !a.hasKey();
    T.forEach((t, i) => {
      const ideas = resolveIdeas(t, st.quotes || []);
      const dl = [
        ["题目", esc(t.title)],
        ["要回答的研究问题", esc(t.question)],
        ["对应的缺口", esc(t.gap ? t.gap.text : "") + "（" + esc(t.gap ? t.gap.type : "") + "，支撑文献 " + (t.gap ? t.gap.supportCount : 0) + " 篇）"],
        ["新意在哪里", esc(t.noveltyText) + "（" + t.novelty + " 分：" + esc(t.noveltyReason) + "）"],
        ["价值在哪里", esc(t.valueText) + "（" + t.value + " 分：" + esc(t.valueReason) + "）"],
        ["支撑文献及原文摘录", t.quotes.map((q, k) => evidenceHtml(q, { fileId: q.docId, list: "topic:" + t.id, i: k })).join("") + (t.dupGroups.length ? '<div class="small muted">其中 ' + t.dupGroups.map(gr => gr.map(id => "[" + esc(shortName(a.docName(id))) + "]").join(" 和 ")).join("；") + " 是同一研究的不同版本，只算 1 篇。</div>" : "")],
        ["难点与风险", esc(t.risks)],
      ];
      h += '<details class="topic" id="topic-' + esc(t.id) + '"' + (i === 0 ? " open" : "") + '><summary>' + (i + 1) + ". " + esc(t.title) + ' <span class="small muted">总分 ' + t.total.toFixed(1) + "</span></summary>" +
        '<dl class="kv">' + dl.map(([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + v + "</dd>").join("") + "</dl>";
      h += '<h4 style="margin:8px 0 4px">研究思路提示</h4><div class="row">' + aiTag(AI_TAG) + '<span class="small muted">标「' + esc(IDEA_FROM_DOC) + '」的附出处；标「' + esc(IDEA_AI) + '」的是模型的推测。</span></div>' + ideas.map(x => '<div class="it"><b>' + esc(x.name) + "</b>：" + esc(x.text) + " " + ideaTag(x.from) + (x.quote ? ' <span class="small">出处：[' + esc(x.quote.id) + '] ' + docLabel(x.quote.key) + " 第 " + esc(x.quote.page) + ' 页 <button type="button" class="tiny" data-act="seeAnalysis" data-id="' + esc(x.quote.docId) + '" data-page="' + esc(x.quote.page) + '" data-quote="' + esc(x.quote.quote) + '">查看原文</button></span>' : "") + "</div>").join("");
      h += '<div class="row" style="margin-top:8px"><button type="button" class="primary" data-act="pickTopic" data-id="' + esc(t.id) + '"' + ((noKey || !ctx.draftFlow) ? " disabled" : "") + '>' + PICK_BUTTON + "</button><span class=\"small muted\">先出提纲，确认后才写全文；也可以只导出报告。</span>" + (noKey ? '<span class="small muted">' + esc(ER42_NO_KEY) + "</span>" : "") + "</div></details>";
    });
    h += '<div class="row"><button type="button" data-act="exportOnly">直接去导出</button></div>';
    return h;
  }

  frame.act("pickTopic", ds => {
    const topic = a.state().topics?.find(t => t.id === ds.id);
    const start = confirm => {
      const r = ctx.draftFlow?.select(topic, { confirm });
      if (!r) return;
      if (r.needConfirm) { frame.confirmBox(r.message, "确定", () => start(true), "改选选题以前请确认"); return; }
      if (!r.ok) { frame.toast(r.reason, "warn"); return; }
      S.maxStep = Math.max(S.maxStep, 7); frame.go(7);
    };
    start(false);
  });
  a.on(e => { if (S.step === 6) dirty(); });

  return { render, refresh };
}
