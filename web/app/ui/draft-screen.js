/* 第7屏的提纲编辑与初稿。v0.4（TB405、TB406、ER42；显示逐部分/逐段进度）。 */

import { escapeHtml as esc, formatTokens, formatDuration } from "../core/util.js";
import { aiTag, AI_TAG } from "./analysis-view.js";
import { DRAFT_PHASE, DRAFT_AI_NOTE, DRAFT_SCHOOL_NOTE, DRAFT_SECTIONS } from "../core/draft.js";
import { costText, NO_PRICE_TEXT } from "../core/pricing.js";

export function createDraftScreen(ctx, { flow }) {
  const frame = ctx.frame;
  function allowedDocs() {
    const topic = ctx.analysis.state().topics?.find(t => t.id === flow.state().topicId);
    const seen = new Set(), out = [];
    for (const q of topic?.quotes || []) if (!seen.has(q.docId)) { seen.add(q.docId); out.push({ code: q.code || String(q.key).match(/^[A-Za-z]+\d+/)?.[0] || q.key, name: q.key }); }
    return out;
  }
  function paragraphProgress(st) {
    const total = (st.outline?.sections || []).reduce((n, s) => n + s.paragraphs.length, 0);
    const saved = (st.draftParts || []).reduce((n, s) => n + s.paragraphs.length, 0);
    const sections = (st.outline?.sections || []).filter(expected => {
      const savedSection = st.draftParts?.find(s => s.id === expected.id);
      return savedSection?.paragraphs.length === expected.paragraphs.length;
    }).length;
    return { total, saved, sections };
  }
  function outlineHtml() {
    const st = flow.state(); if (!st.outline) return "";
    const valid = flow.canWrite(), estimate = flow.estimate(), allowed = allowedDocs();
    let h = '<section id="draftOutline"><h2 class="sub">初稿提纲 ' + aiTag(AI_TAG) + '</h2><p class="small muted">可以删段、在同一部分内调顺序、换成有已核实摘录的文献；不能加段或改文字。三部分顺序固定。</p>';
    for (const section of st.outline.sections) {
      h += '<section class="outline-section" data-section="' + esc(section.id) + '"><h3>' + esc(section.name) + '</h3>';
      section.paragraphs.forEach((p, i) => {
        h += '<div class="outline-para" data-paragraph="' + esc(p.id) + '"><p>' + esc(p.text) + '</p><div class="row">';
        p.docs.forEach(code => {
          h += '<select data-bind="draftReplace" data-section="' + esc(section.id) + '" data-paragraph="' + esc(p.id) + '" data-old="' + esc(code) + '" aria-label="更换本段文献">' + allowed.map(d => '<option value="' + esc(d.code) + '"' + (d.code === code ? " selected" : "") + '>' + esc(d.code) + '</option>').join("") + '</select>';
        });
        h += '<button type="button" class="tiny" data-act="draftMove" data-section="' + esc(section.id) + '" data-paragraph="' + esc(p.id) + '" data-delta="-1"' + (i === 0 ? " disabled" : "") + '>上移</button><button type="button" class="tiny" data-act="draftMove" data-section="' + esc(section.id) + '" data-paragraph="' + esc(p.id) + '" data-delta="1"' + (i === section.paragraphs.length - 1 ? " disabled" : "") + '>下移</button><button type="button" class="tiny" data-act="draftRemove" data-section="' + esc(section.id) + '" data-paragraph="' + esc(p.id) + '">删除这一段</button></div></div>';
      });
      h += '</section>';
    }
    h += '<div class="box" id="draftEstimate"><b>写全文预计（估算）</b>：约 ' + estimate.words.low + ' 至 ' + estimate.words.high + ' 字；费用约 ' + (estimate.cost ? costText(estimate.cost.low) + ' 至 ' + costText(estimate.cost.high) : NO_PRICE_TEXT) + '；用时约 ' + estimate.minutes.low + ' 至 ' + estimate.minutes.high + ' 分钟。按当前 ' + estimate.paragraphs + ' 段估算。</div>';
    if (!valid.ok) h += '<div class="box amber" id="outlineInvalid">' + esc(valid.reason) + '</div>';
    h += '<button type="button" class="primary" data-act="draftWrite"' + (valid.ok && !ctx.S.readOnly ? "" : " disabled") + '>确认提纲，写全文</button></section>';
    return h;
  }
  function draftHtml() {
    const st = flow.state(); if (!st.draft) return "";
    let h = '<section id="draftResult"><h2 class="sub">开题初稿 ' + aiTag(AI_TAG) + '</h2><div class="box amber"><b>' + esc(DRAFT_AI_NOTE) + '</b><br>' + esc(DRAFT_SCHOOL_NOTE) + (st.draft.simulated ? '<br>本内容为模拟接口生成，仅用于流程测试。' : "") + '</div>';
    for (const section of st.draft.sections) {
      h += '<section class="draft-section" data-section="' + esc(section.id) + '"><h3>' + esc(section.name) + '</h3>';
      for (const p of section.paragraphs) {
        h += '<p class="draft-para" data-paragraph="' + esc(p.id) + '">' + p.sentences.map(s => esc(s.text) + (s.citation ? ' <button type="button" class="tiny citation" data-act="seeAnalysis" data-id="' + esc(s.citation.docId) + '" data-page="' + esc(s.citation.page) + '" data-quote="' + esc(s.citation.text) + '">[' + esc(s.citation.quote) + '] [' + esc(s.citation.doc) + ']</button>' : ' <span class="st bad">未核实</span>')).join(" ") + '</p>';
      }
      h += '</section>';
    }
    const u = flow.usageReport();
    h += '<div class="box green" id="draftUsage">实际用量：输入 ' + formatTokens(u.inputTokens) + '、输出 ' + formatTokens(u.outputTokens) + ' tokens，共 ' + u.requests + ' 次请求（重新请求 ' + u.retries + ' 次）；费用：' + esc(u.costYuan == null ? NO_PRICE_TEXT : costText(u.costYuan)) + '；出提纲约 ' + formatDuration((u.outlineMs || 0) / 1000) + '，写初稿约 ' + formatDuration((u.draftMs || 0) / 1000) + '。</div></section>';
    return h;
  }
  function render() {
    const st = flow.state(), retry = st.fail ? flow.canRetry() : null, progress = paragraphProgress(st);
    let h = '<section id="draftWork"><h2 class="sub">提纲与初稿</h2>';
    if (st.notice) h += '<div class="box blue" id="draftNotice">' + esc(st.notice) + '</div>';
    if (st.phase === DRAFT_PHASE.IDLE) h += '<div class="box gray">还没有选择候选选题。可以回到「看选题」先出提纲；不选题也可以只导出当前报告。</div>';
    if (st.phase === DRAFT_PHASE.OUTLINE_RUNNING) h += '<div class="box blue" id="outlineRunning"><b>正在出提纲</b>；已用时间 ' + formatDuration((Date.now() - (st.phaseStartedAt || Date.now())) / 1000) + '。</div>';
    if (st.phase === DRAFT_PHASE.DRAFT_RUNNING) h += '<div class="box blue" id="draftRunning"><b>正在写初稿</b>；已用时间 ' + formatDuration((Date.now() - (st.phaseStartedAt || Date.now())) / 1000) + '；已完成并保存 ' + progress.sections + ' / 3 部分、' + progress.saved + ' / ' + progress.total + ' 段。提纲已保留。</div>';
    if (st.fail) h += '<div class="box red" id="draftError"><b>' + esc(st.fail.title || "生成失败") + '。</b>' + esc(st.fail.message) + ' 已有提纲和结果保留。<button type="button" data-act="draftRetry"' + (retry?.ok ? "" : " disabled") + '>重试</button>' + (retry && !retry.ok ? '<span class="small">' + esc(retry.reason) + '</span>' : "") + '</div>';
    h += outlineHtml() + draftHtml() + '</section>';
    return h;
  }
  frame.act("draftRetry", () => { const r = flow.retry(); if (!r.ok) frame.toast(r.reason, "warn"); });
  frame.act("draftWrite", async () => { const r = await flow.write(); if (!r.ok) frame.toast(r.reason, "warn"); });
  frame.act("draftRemove", ds => { const r = flow.removeParagraph(ds.section, ds.paragraph); if (!r.ok) frame.toast(r.reason, "warn"); });
  frame.act("draftMove", ds => { const r = flow.moveParagraph(ds.section, ds.paragraph, Number(ds.delta)); if (!r.ok) frame.toast(r.reason, "warn"); });
  frame.bind("draftReplace", (ds, el) => { const r = flow.replaceDocument(ds.section, ds.paragraph, ds.old, el.value); if (!r.ok) frame.toast(r.reason, "warn"); });
  setInterval(() => { if (ctx.S.step === 7 && [DRAFT_PHASE.OUTLINE_RUNNING, DRAFT_PHASE.DRAFT_RUNNING].includes(flow.state().phase)) frame.renderStep(7); }, 1000);
  return { render, topMessage: () => flow.topMessage() };
}
