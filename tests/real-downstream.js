/* v0.5（2026-12-04）：对 step7-v0.6 做本轮最后一次真实复验；核验必要重试携带上次真实校验原因，独立保存 v0.5 证据。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { startServer, launch, PROJECT_DIR } from "./drive.js";
import { readKeyFile, scrub } from "../tools/vendor-check/check.js";
import { inspectDocx } from "./step6-docx-check.js";

const OUT = path.join(PROJECT_DIR, "tests", "evidence", "real-downstream-v0.5");
const SOURCE = path.join(PROJECT_DIR, "tests", "evidence", "real-e2e-v0.2", "run-01", "summary.json");
const HISTORY = [
  path.join(PROJECT_DIR, "tests", "evidence", "real-e2e-v0.1", "summary.json"),
  path.join(PROJECT_DIR, "tests", "evidence", "real-e2e-v0.2", "run-01", "summary.json"),
  path.join(PROJECT_DIR, "tests", "evidence", "real-e2e-v0.2", "run-02", "summary.json"),
  path.join(PROJECT_DIR, "tests", "evidence", "real-downstream-v0.1", "summary.json"),
  path.join(PROJECT_DIR, "tests", "evidence", "real-downstream-v0.2", "summary.json"),
  path.join(PROJECT_DIR, "tests", "evidence", "real-downstream-v0.3", "summary.json"),
  path.join(PROJECT_DIR, "tests", "evidence", "real-downstream-v0.4", "summary.json"),
];
const TOTAL_LIMIT = 0.8;
const PRIOR_SPENT = HISTORY.reduce((sum, file) => sum + Number(JSON.parse(fs.readFileSync(file, "utf8")).actualUsage?.spentYuan || 0), 0);
const LIMIT = TOTAL_LIMIT - PRIOR_SPENT;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function summarizeDraftParts(state) {
  return (state.draftParts || []).map(part => {
    const sectionIndex = (state.outline?.sections || []).findIndex(x => x.id === part.id), expected = state.outline?.sections?.[sectionIndex];
    const paragraphs = part.paragraphs || [];
    const details = paragraphs.map((p, paragraphIndex) => {
      const sentences = p.sentences || [], characters = Array.from(sentences.map(s => s.text).join("")).length, wanted = expected?.paragraphs?.[paragraphIndex];
      return { sectionIndex, paragraphIndex, id: p.id, characters, sentences: sentences.length, citations: sentences.filter(s => s.citation).length, unverified: sentences.filter(s => !s.verified).length, matchesOutline: !!wanted && p.id === wanted.id, lengthValid: characters >= 200 && characters <= 400, referencesValid: sentences.length > 0 && sentences.every(s => s.text && ((s.verified && s.citation?.doc && s.citation?.quote) || (!s.verified && s.citation === null))) };
    });
    const sentences = paragraphs.flatMap(p => p.sentences || []), counts = details.map(x => x.characters), complete = !!expected && paragraphs.length === expected.paragraphs.length;
    return { sectionIndex, id: part.id, name: part.name, complete, paragraphs: paragraphs.length, paragraphCharacters: counts, paragraphDetails: details, characterRange: counts.length ? { min: Math.min(...counts), max: Math.max(...counts) } : null, sentences: sentences.length, citations: sentences.filter(s => s.citation).length, unverified: sentences.filter(s => !s.verified).length, matchesOutline: !!expected && paragraphs.length <= expected.paragraphs.length && details.every(x => x.matchesOutline), lengthsValid: details.every(x => x.lengthValid), referencesValid: details.every(x => x.referencesValid), minimumCitations: !!expected && (!complete || sentences.length >= 3) };
  });
}

const METER_SOURCE = `(() => {
  const nativeFetch = window.fetch.bind(window);
  const meter = window.__realDownstreamMeter = { limitYuan: ${LIMIT}, priorSpentYuan: ${PRIOR_SPENT}, totalLimitYuan: ${TOTAL_LIMIT}, stage: 'not-started', spentRaw: 0, exhausted: false, blockedAttempts: 0, outOfScopeAttempts: 0, requests: [], totalInputTokens: 0, totalOutputTokens: 0 };
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (new URL(url).origin !== 'https://api.deepseek.com') return nativeFetch(input, init);
    if (!['outline', 'draft'].includes(meter.stage)) {
      meter.outOfScopeAttempts++;
      const e = new Error('真实下游验证只允许提纲与初稿请求'); e.retryable = false; throw e;
    }
    if (meter.exhausted) {
      meter.blockedAttempts++;
      const e = new Error('本轮费用已到剩余上限 ${LIMIT.toFixed(8)} 元，不再发请求'); e.retryable = false; throw e;
    }
    const body = init.body ? JSON.parse(init.body) : {};
    const rec = { index: meter.requests.length + 1, stage: meter.stage, at: new Date().toISOString(), model: body.model || '', startedMs: performance.now(), ok: null };
    if (meter.stage === 'draft') {
      try {
        const messages = body.messages || [], marker = '（JSON）：', sourceMessage = [...messages].reverse().find(x => x.role === 'user' && String(x.content).includes(marker));
        const content = String(sourceMessage?.content || ''), at = content.lastIndexOf(marker);
        if (at < 0) throw new Error('初稿请求没有JSON输入标记');
        const input = JSON.parse(content.slice(at + marker.length));
        rec.sectionIndex = Number.isInteger(input.sectionIndex) ? input.sectionIndex : null;
        rec.paragraphIndex = Number.isInteger(input.paragraphIndex) ? input.paragraphIndex : null;
        rec.paragraphId = input.paragraphId || input.paragraph?.id || null;
        rec.sectionName = input.section?.name || null;
        rec.requestedParagraphIds = input.paragraph ? [input.paragraph.id] : (input.section?.paragraphs || []).map(x => x.id);
        rec.evidenceQuoteIds = (input.evidence || []).map(x => x.quote);
        rec.paragraphKey = rec.sectionIndex + ':' + rec.paragraphIndex + ':' + rec.paragraphId;
        const previous = meter.requests.filter(x => x.paragraphKey === rec.paragraphKey).at(-1) || null;
        rec.attemptWithinParagraph = previous ? previous.attemptWithinParagraph + 1 : 1;
        const prefix = '上一次输出未采用，校验失败原因：', suffix = '。请重新输出完整这一段，并满足上述全部规则。';
        const feedback = messages.filter(x => x.role === 'user' && String(x.content).startsWith(prefix));
        rec.messageCount = messages.length; rec.feedbackCount = feedback.length;
        rec.feedbackMessages = feedback.map(x => String(x.content));
        rec.feedbackShapeValid = feedback.every(x => String(x.content).endsWith(suffix));
        rec.feedbackReason = feedback.length === 1 && rec.feedbackShapeValid ? String(feedback[0].content).slice(prefix.length, -suffix.length) : null;
        rec.expectedFeedbackReason = rec.attemptWithinParagraph > 1 && previous?.validationOk === false ? String(previous.validationReason || '') : '';
        rec.baseMessagesPreserved = rec.attemptWithinParagraph === 1 || JSON.stringify(messages.slice(0, 2)) === previous?._baseMessages;
        Object.defineProperty(rec, '_baseMessages', { value: JSON.stringify(messages.slice(0, 2)), enumerable: false });
        rec.feedbackMatchesExpectation = rec.attemptWithinParagraph === 1
          ? rec.messageCount === 2 && rec.feedbackCount === 0
          : rec.expectedFeedbackReason
            ? rec.messageCount === 3 && rec.feedbackCount === 1 && rec.feedbackReason === rec.expectedFeedbackReason && rec.baseMessagesPreserved
            : rec.messageCount === 2 && rec.feedbackCount === 0 && rec.baseMessagesPreserved;
      } catch (e) { rec.sectionProtocolReadError = String(e?.message || e); }
    }
    meter.requests.push(rec);
    try {
      const response = await nativeFetch(input, init);
      rec.status = response.status; rec.headersMs = Math.round(performance.now() - rec.startedMs);
      let data = null;
      try { data = await response.clone().json(); } catch (e) { rec.responseReadError = String(e?.message || e); }
      rec.elapsedMs = Math.round(performance.now() - rec.startedMs);
      const usage = data?.usage || null, content = data?.choices?.[0]?.message?.content;
      rec.usage = usage;
      if (typeof content === 'string') {
        rec.contentSummary = { chars: content.length, head: content.slice(0, 500) };
        if (meter.stage === 'draft' && Number.isInteger(rec.sectionIndex) && Number.isInteger(rec.paragraphIndex) && window.__realDownstream?.flow) {
          try {
            const { parseDraftParagraph } = await import('./app/core/draft.js');
            const state = window.__realDownstream.flow.state(), expected = state.outline.sections[rec.sectionIndex], saved = state.draftParts.find(x => x.id === expected.id);
            const priorCitations = saved?.paragraphs.reduce((n, p) => n + p.sentences.length, 0) || 0;
            const parsed = parseDraftParagraph(content, state.outline, window.__realDownstream.topic, window.__realDownstream.topic.quotes, rec.sectionIndex, rec.paragraphIndex, priorCitations);
            rec.validationOk = parsed.ok;
            if (!parsed.ok) rec.validationReason = String(parsed.reason || '未说明原因');
          } catch (e) { rec.validationReadError = String(e?.message || e); }
        }
      }
      if (data?.error) rec.responseError = { message: String(data.error.message || data.error).slice(0, 500), code: data.error.code || null };
      rec.ok = response.ok;
      if (usage) {
        const { costOf } = await import('./app/core/pricing.js');
        const { priceTableFor, isPeakTime } = await import('./app/core/vendors.js');
        const prices = priceTableFor('deepseek', rec.model || 'deepseek-flash', { peak: isPeakTime('deepseek') });
        rec.priceLabel = prices?.label || '';
        rec.costYuan = costOf(usage.prompt_tokens, usage.completion_tokens, prices, usage.prompt_cache_hit_tokens) || 0;
        meter.spentRaw += rec.costYuan;
        meter.totalInputTokens += Number(usage.prompt_tokens) || 0;
        meter.totalOutputTokens += Number(usage.completion_tokens) || 0;
        if (meter.spentRaw >= meter.limitYuan) meter.exhausted = true;
      }
      return response;
    } catch (e) {
      rec.ok = false; rec.elapsedMs = Math.round(performance.now() - rec.startedMs); rec.error = String(e?.message || e).slice(0, 500); throw e;
    }
  };
})();`;

async function main() {
  if (fs.existsSync(OUT)) throw new Error("真实下游证据目录已存在，拒绝覆盖");
  fs.mkdirSync(OUT, { recursive: true });
  const key = readKeyFile(path.join(PROJECT_DIR, "密钥.local.json"));
  const safeText = value => scrub(typeof value === "string" ? value : JSON.stringify(value, null, 2), key);
  const writeSafe = (file, value) => {
    const text = safeText(value);
    if (key && text.includes(key)) throw new Error("脱敏自检失败");
    fs.writeFileSync(file, text, "utf8");
  };
  const sourceBytes = fs.readFileSync(SOURCE), source = JSON.parse(sourceBytes.toString("utf8"));
  const topicList = source.stages?.generation?.analysis?.topicList;
  if (!Array.isArray(topicList) || topicList.length !== 5) throw new Error("真实 run-01 候选不是已保存的 5 个完整对象");
  const topic = topicList[0], topicCompact = JSON.stringify(topic), topicPretty = JSON.stringify(topic, null, 2) + "\n";
  if (!topic?.id || !topic.title || !Array.isArray(topic.quotes) || !topic.quotes.length) throw new Error("真实候选缺 quotes 或必填字段");
  const previousTopics = ["real-downstream-v0.1", "real-downstream-v0.2", "real-downstream-v0.3", "real-downstream-v0.4"].map(name => JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, "tests", "evidence", name, "selected-topic.json"), "utf8")));
  if (previousTopics.some(x => JSON.stringify(x) !== topicCompact)) throw new Error("本次候选与真实下游历史 c1 不一致");
  writeSafe(path.join(OUT, "selected-topic.json"), topicPretty);
  const result = {
    version: "real-downstream-test-v0.5", startedAt: new Date().toISOString(), implementation: "a446f51e04f75019b1cc29f32f387503c7465dc2", implementationVersion: "step7-v0.6",
    scope: "真实下游核心流程：复用已保存真实 run-01 候选，直接调用产品 createDraft；不是第7屏UI，也不是同一次不中断完整E2E",
    sameUninterruptedE2E: false, actualSeventhScreenUI: false,
    source: { file: "tests/evidence/real-e2e-v0.2/run-01/summary.json", sha256: sha256(sourceBytes), candidateIndex: 0, candidateId: topic.id, title: topic.title, compactSha256: sha256(topicCompact), quoteIds: topic.quotes.map(q => q.id), quoteVerified: topic.quotes.map(q => q.verified), sameAsRealDownstreamV01V02V03V04: true },
    budget: { priorSpentYuan: PRIOR_SPENT, runLimitYuan: LIMIT, totalLimitYuan: TOTAL_LIMIT }, stages: {}, outcome: "not-run",
  };
  let server = null, browser = null, p = null, cdp = null;
  const downloadEvents = [], logLines = [], generatedFiles = [];
  const log = text => { logLines.push(text); console.log(text); };
  try {
    log(`真实下游核心流程开始：复用 ${topic.id}；历史 ${PRIOR_SPENT.toFixed(8)} 元，本轮剩余上限 ${LIMIT.toFixed(8)} 元；不重跑卡片/归类/缺口/选题`);
    server = await startServer(8183);
    browser = await launch({ browser: "chrome", profileDir: path.join(os.tmpdir(), `fgm-real-downstream-${Date.now()}`) });
    p = await browser.newPage(); cdp = await rawCdp(browser.port, p.targetId);
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: METER_SOURCE });
    cdp.on(message => { if (message.method.startsWith("Browser.download")) downloadEvents.push(message); });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path.join(OUT, "downloads"), eventsEnabled: true });
    await p.goto(server.url);
    if (!(await p.waitForReady(20000))) throw new Error("真实应用页面未就绪");

    const outlineStarted = Date.now();
    const selected = await p.eval(`(async()=>{
      const {createModel}=await import('./app/core/model.js');
      const {createDraft}=await import('./app/core/draft.js');
      const {priceTableFor,isPeakTime}=await import('./app/core/vendors.js');
      const key=${JSON.stringify(key)}, topic=JSON.parse(${JSON.stringify(topicCompact)}), sourceCompact=${JSON.stringify(topicCompact)};
      const model=createModel({provider:'deepseek',apiKey:()=>key});
      const flow=createDraft({model,hasKey:()=>!!key.trim(),getTopic:id=>id===topic.id?topic:null,getQuotes:()=>topic.quotes,prices:()=>priceTableFor('deepseek',model.model,{peak:isPeakTime('deepseek')})});
      const events=[]; flow.on(e=>events.push({type:e.type,sectionIndex:Number.isInteger(e.sectionIndex)?e.sectionIndex:null,paragraphIndex:Number.isInteger(e.paragraphIndex)?e.paragraphIndex:null,completed:e.completed??null,at:new Date().toISOString()}));
      window.__realDownstream={flow,model,topic,sourceCompact,events};
      window.__realDownstreamMeter.stage='outline';
      const selectResult=flow.select(topic);
      return {selectResult,state:flow.snapshot(),topicUnchanged:JSON.stringify(topic)===sourceCompact,modelProvider:model.provider,modelName:model.model,appVersion:window.fgm.version};
    })()`);
    result.stages.select = { ...selected, driverStartedAt: new Date(outlineStarted).toISOString() };
    if (!selected?.selectResult?.ok || !selected.topicUnchanged || selected.modelProvider !== "deepseek" || selected.appVersion !== "step7-v0.6") throw new Error("真实候选 select 未成功、候选被改变或被测页面版本不符");
    log("已原样 select 真实候选；只启动提纲请求");
    const outlined = await p.waitFor("['outline-ready','outline-failed'].includes(window.__realDownstream.flow.state().phase)", 900000);
    const outlineState = await p.eval("window.__realDownstream.flow.snapshot()");
    result.stages.outline = { waited: outlined, elapsedMs: Date.now() - outlineStarted, state: outlineState, usage: await p.eval("window.__realDownstream.flow.usageReport()") };
    log(`提纲阶段：${outlineState.phase}；段落 ${(outlineState.outline?.sections || []).reduce((n, s) => n + s.paragraphs.length, 0)}`);
    if (outlineState.phase !== "outline-ready") {
      result.productFailure = { stage: "outline", phase: outlineState.phase, fail: outlineState.fail };
      throw new Error("真实提纲失败：" + safeText(outlineState.fail?.message || "见原始状态"));
    }
    writeSafe(path.join(OUT, "outline.json"), outlineState.outline);
    const canWrite = await p.eval("window.__realDownstream.flow.canWrite()");
    if (!canWrite?.ok) throw new Error("真实提纲确认时不可写：" + safeText(canWrite?.reason || "未知原因"));

    const draftStarted = Date.now();
    await p.eval("window.__realDownstreamMeter.stage='draft'");
    const writeResult = await p.eval("(async()=>window.__realDownstream.flow.write())()");
    const draftState = await p.eval("window.__realDownstream.flow.snapshot()");
    result.stages.draft = { elapsedMs: Date.now() - draftStarted, writeResult, state: draftState, usage: await p.eval("window.__realDownstream.flow.usageReport()") };
    const parts = summarizeDraftParts(draftState), requestSteps = await p.eval("window.__realDownstreamMeter.requests.filter(x=>x.stage==='draft').map(x=>({sectionIndex:Number.isInteger(x.sectionIndex)?x.sectionIndex:null,paragraphIndex:Number.isInteger(x.paragraphIndex)?x.paragraphIndex:null,paragraphId:x.paragraphId||null}))");
    const requestOrder = requestSteps.map(x => x.sectionIndex), firstOccurrenceOrder = requestOrder.filter((x, i) => i === 0 || x !== requestOrder[i - 1]);
    const expectedSteps = draftState.outline.sections.flatMap((s, sectionIndex) => s.paragraphs.map((p, paragraphIndex) => `${sectionIndex}:${paragraphIndex}:${p.id}`));
    const requestStepKeys = requestSteps.map(x => `${x.sectionIndex}:${x.paragraphIndex}:${x.paragraphId}`), paragraphChangeOrder = requestStepKeys.filter((x, i) => i === 0 || x !== requestStepKeys[i - 1]);
    const sequenceValid = requestSteps.length > 0 && paragraphChangeOrder.every((x, i) => x === expectedSteps[i]);
    const paragraphDoneOrder = await p.eval("window.__realDownstream.events.filter(x=>x.type==='draft-paragraph-done').map(x=>({sectionIndex:x.sectionIndex,paragraphIndex:x.paragraphIndex,key:x.sectionIndex+':'+x.paragraphIndex}))");
    const partDoneOrder = await p.eval("window.__realDownstream.events.filter(x=>x.type==='draft-part-done').map(x=>x.sectionIndex)");
    const completedParagraphs = parts.reduce((n, x) => n + x.paragraphs, 0), completedParts = parts.filter(x => x.complete).length;
    const paragraphDoneValid = paragraphDoneOrder.length === completedParagraphs && paragraphDoneOrder.every((x, i) => x.key === expectedSteps[i]?.split(":").slice(0, 2).join(":"));
    const allPartsComplete = completedParagraphs === expectedSteps.length && completedParts === 3 && partDoneOrder.length === 3 && partDoneOrder.every((x, i) => x === i) && paragraphDoneValid && draftState.draft?.sections?.length === 3 && draftState.draft.sections.every((x, i) => x.id === draftState.outline.sections[i].id && x.paragraphs.length === draftState.outline.sections[i].paragraphs.length);
    result.partialResults = { completedParts, completedParagraphs, expectedParagraphs: expectedSteps.length, parts };
    result.stages.sectionProtocol = { requestOrder, firstOccurrenceOrder, paragraphRequestOrder: requestSteps, paragraphChangeOrder, paragraphDoneOrder, partDoneOrder, sequenceValid, paragraphDoneValid, individualValidation: parts.every(x => x.matchesOutline && x.lengthsValid && x.referencesValid && x.minimumCitations), allPartsComplete, doneOnlyAfterComplete: draftState.phase !== "done" || allPartsComplete, failedWithPartialPreserved: draftState.phase !== "draft-failed" || (draftState.draft === null && completedParagraphs === (draftState.draftParts || []).reduce((n, x) => n + x.paragraphs.length, 0)) };
    const feedbackRequests = await p.eval("window.__realDownstreamMeter.requests.filter(x=>x.stage==='draft').map(x=>({index:x.index,paragraphKey:x.paragraphKey,attemptWithinParagraph:x.attemptWithinParagraph,messageCount:x.messageCount,feedbackCount:x.feedbackCount,feedbackReason:x.feedbackReason,expectedFeedbackReason:x.expectedFeedbackReason,feedbackMatchesExpectation:x.feedbackMatchesExpectation,baseMessagesPreserved:x.baseMessagesPreserved,validationOk:x.validationOk,validationReason:x.validationReason||null}))");
    const firstRequests = feedbackRequests.filter(x => x.attemptWithinParagraph === 1), retryRequests = feedbackRequests.filter(x => x.attemptWithinParagraph > 1), contentFeedbackRetries = retryRequests.filter(x => x.expectedFeedbackReason);
    const retryFeedbackValid = firstRequests.every(x => x.feedbackMatchesExpectation && x.feedbackCount === 0) && retryRequests.every(x => x.feedbackMatchesExpectation) && feedbackRequests.every(x => x.baseMessagesPreserved) && contentFeedbackRetries.every(x => x.feedbackReason === x.expectedFeedbackReason);
    result.stages.retryFeedback = { requests: feedbackRequests, firstRequestCount: firstRequests.length, retryRequestCount: retryRequests.length, feedbackRetryCount: contentFeedbackRetries.length, observedRetryFeedback: contentFeedbackRetries.length > 0, allFirstRequestsWithoutFeedback: firstRequests.every(x => x.feedbackMatchesExpectation && x.feedbackCount === 0), allRetriesMatched: retryRequests.every(x => x.feedbackMatchesExpectation), allRealReasonsMatched: contentFeedbackRetries.every(x => x.feedbackReason === x.expectedFeedbackReason), allBaseMessagesPreserved: feedbackRequests.every(x => x.baseMessagesPreserved), retryFeedbackValid, feedbackEvents: contentFeedbackRetries.map(x => ({ index: x.index, paragraphKey: x.paragraphKey, attempt: x.attemptWithinParagraph, reason: x.feedbackReason })) };
    log(`初稿阶段：${draftState.phase}；已完成部分 ${completedParts}/3、段 ${completedParagraphs}/${expectedSteps.length}；逐段请求 ${JSON.stringify(paragraphChangeOrder)}；反馈重试 ${contentFeedbackRetries.length}；未核实 ${draftState.draft?.unverifiedCount ?? "不适用"}`);
    if (draftState.phase === "done" && (!allPartsComplete || !sequenceValid || !paragraphDoneValid || !result.stages.sectionProtocol.individualValidation || !retryFeedbackValid)) {
      result.productFailure = { stage: "paragraph-or-feedback-protocol", phase: draftState.phase, protocol: result.stages.sectionProtocol, retryFeedback: result.stages.retryFeedback };
      throw new Error("真实初稿 done 前的逐段顺序、完整性或重试反馈校验异常，停止导出");
    }
    if (draftState.phase !== "done" || !draftState.draft) {
      result.productFailure = { stage: "draft", phase: draftState.phase, fail: draftState.fail, writeResult, completedParts: parts, completedParagraphs, lastRequest: requestSteps.at(-1) || null };
      throw new Error("真实初稿失败：" + safeText(draftState.fail?.message || writeResult?.reason || "见原始状态"));
    }
    writeSafe(path.join(OUT, "draft.json"), draftState.draft);

    const generated = await p.eval(`(async()=>{
      const {flow,topic,sourceCompact}=window.__realDownstream;
      const {draftOnlyBlocks,blocksToMarkdown}=await import('./app/core/report.js');
      const {docxFromBlocks}=await import('./app/core/docx.js');
      const {browserDownload}=await import('./app/core/export.js');
      const blocks=draftOnlyBlocks(flow.state().draft), md=blocksToMarkdown(blocks), docx=docxFromBlocks(blocks), mdBytes=new TextEncoder().encode(md);
      await browserDownload({name:'开题初稿.docx',data:docx,mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
      await browserDownload({name:'开题初稿.md',data:mdBytes,mime:'text/markdown;charset=utf-8'});
      let binary=''; for(const b of docx)binary+=String.fromCharCode(b);
      return {blocks,md,docxBase64:btoa(binary),topicUnchanged:JSON.stringify(topic)===sourceCompact};
    })()`);
    if (!generated.topicUnchanged) throw new Error("真实下游处理后候选对象发生变化");
    const docxBytes = Buffer.from(generated.docxBase64, "base64"), mdBytes = Buffer.from(generated.md, "utf8");
    for (const [name, bytes] of [["real-draft.docx", docxBytes], ["real-draft.md", mdBytes]]) {
      if (key && bytes.includes(Buffer.from(key))) throw new Error("真实初稿文件发现 Key，未写盘");
      fs.writeFileSync(path.join(OUT, name), bytes); generatedFiles.push(name);
    }
    const browserDownloads = await waitDownloads(downloadEvents, path.join(OUT, "downloads"));
    const doc = inspectDocx(docxBytes), draft = draftState.draft;
    const paragraphs = draft.sections.flatMap(section => section.paragraphs), sentences = paragraphs.flatMap(p => p.sentences);
    const citationChecks = sentences.filter(s => s.citation).map(s => {
      const plain = `[${s.citation.quote}] [${s.citation.doc}]`, markdown = plain.replace(/([\\`*_\[\]|])/g, "\\$1");
      return { quote: s.citation.quote, doc: s.citation.doc, docx: doc.text.includes(plain), markdown: generated.md.includes(markdown) };
    });
    const record = {
      blocks: generated.blocks.length, topicUnchangedAfter: generated.topicUnchanged,
      files: [
        { file: "real-draft.docx", bytes: docxBytes.length, sha256: sha256(docxBytes), structure: { entries: doc.entries.length, xmlParts: doc.xmlParts.length, tables: doc.tables.length, textLength: doc.text.length } },
        { file: "real-draft.md", bytes: mdBytes.length, sha256: sha256(mdBytes), utf8: Buffer.from(mdBytes.toString("utf8"), "utf8").equals(mdBytes) },
      ], browserDownloads,
      checks: {
        onlyDraft: generated.md.includes("开题初稿") && doc.text.includes("开题初稿") && !["主题概览", "研究缺口清单", "证据表"].some(x => generated.md.includes(x) || doc.text.includes(x)),
        fixedReminders: ["含 AI 生成内容", "AI 生成草稿，仅供参考，须经作者核实与改写", "初稿能否用于提交，以所在学校的规定为准"].every(x => generated.md.includes(x) && doc.text.includes(x)),
        doubleNumbering: citationChecks.length > 0 && citationChecks.every(x => x.docx && x.markdown),
        unverifiedMarkers: sentences.filter(s => !s.citation).every(() => generated.md.includes("【未核实】") && doc.text.includes("【未核实】")),
        noSimulation: draft.simulated === false && !generated.md.includes("（模拟"),
        paragraphLengths: paragraphs.every(p => { const n = Array.from(p.sentences.map(s => s.text).join("")).length; return n >= 200 && n <= 400; }),
        unverifiedCountMatches: sentences.filter(s => !s.citation).length === draft.unverifiedCount,
        sectionOrder: result.stages.sectionProtocol.sequenceValid && result.stages.sectionProtocol.paragraphDoneValid && JSON.stringify(result.stages.sectionProtocol.firstOccurrenceOrder) === "[0,1,2]" && JSON.stringify(result.stages.sectionProtocol.partDoneOrder) === "[0,1,2]",
        completeAfterAllParts: result.stages.sectionProtocol.allPartsComplete && result.stages.sectionProtocol.doneOnlyAfterComplete && result.stages.sectionProtocol.individualValidation,
        retryFeedback: result.stages.retryFeedback.retryFeedbackValid,
      }, citationChecks,
    };
    result.stages.export = record;
    result.actualResults = {
      outlineSections: outlineState.outline.sections.length,
      outlineParagraphs: outlineState.outline.sections.reduce((n, s) => n + s.paragraphs.length, 0),
      outlineParagraphsBySection: outlineState.outline.sections.map(s => ({ name: s.name, paragraphs: s.paragraphs.length })),
      draftSections: draft.sections.length, draftParagraphs: paragraphs.length, sentences: sentences.length,
      citations: sentences.filter(s => s.citation).length, unverified: draft.unverifiedCount,
      paragraphCharacters: paragraphs.map(p => ({ id: p.id, characters: Array.from(p.sentences.map(s => s.text).join("")).length })),
      paragraphCharacterRange: paragraphs.length ? { min: Math.min(...paragraphs.map(p => Array.from(p.sentences.map(s => s.text).join("")).length)), max: Math.max(...paragraphs.map(p => Array.from(p.sentences.map(s => s.text).join("")).length)) } : null,
      sectionRequestOrder: result.stages.sectionProtocol.requestOrder, completedSectionIndexes: result.stages.sectionProtocol.partDoneOrder,
      paragraphRequestOrder: result.stages.sectionProtocol.paragraphRequestOrder, paragraphDoneOrder: result.stages.sectionProtocol.paragraphDoneOrder,
      citationsBySection: draft.sections.map(s => ({ name: s.name, sentences: s.paragraphs.flatMap(p => p.sentences).length, verifiedCitations: s.paragraphs.flatMap(p => p.sentences).filter(x => x.citation).length, unverified: s.paragraphs.flatMap(p => p.sentences).filter(x => !x.verified).length, paragraphCharacters: s.paragraphs.map(p => Array.from(p.sentences.map(x => x.text).join("")).length) })),
    };
    result.outcome = Object.values(record.checks).every(Boolean) && browserDownloads.length === 2 ? "complete" : "partial";
  } catch (error) {
    result.outcome = "failed"; result.error = String(error?.message || error); log("真实下游停止：" + scrub(result.error, key));
    if (p) try { result.failureState = await p.eval("window.__realDownstream?.flow?.snapshot() || null"); } catch {}
  } finally {
    if (p) {
      try {
        const meter = await p.eval("window.__realDownstreamMeter"), productUsage = await p.eval("window.__realDownstream?.flow?.usageReport() || null");
        result.meter = meter; result.productUsage = productUsage;
        if (meter) {
          const cumulativeSpentYuan = PRIOR_SPENT + meter.spentRaw;
          result.actualUsage = { requests: meter.requests.length, inputTokens: meter.totalInputTokens, outputTokens: meter.totalOutputTokens, spentYuan: meter.spentRaw, priorSpentYuan: PRIOR_SPENT, cumulativeSpentYuan, totalLimitYuan: TOTAL_LIMIT, exhausted: meter.exhausted, blockedAttempts: meter.blockedAttempts, outOfScopeAttempts: meter.outOfScopeAttempts, requestElapsedSumMs: meter.requests.reduce((n, x) => n + Number(x.elapsedMs || 0), 0), modelElapsedSumMs: Number(productUsage?.elapsedMs || 0), outlineMs: productUsage?.outlineMs ?? null, draftMs: productUsage?.draftMs ?? null, stageWallMs: { outline: result.stages.outline?.elapsedMs ?? null, draft: result.stages.draft?.elapsedMs ?? null }, note: "请求 elapsedMs 在响应体克隆读取后记录；产品 modelElapsedSumMs 是真实模型完整响应耗时之和，阶段 outlineMs/draftMs 含产品必要重试与等待；费用按实际 usage×请求时单价，不等同厂商账单" };
          log(`真实请求 ${meter.requests.length} 次；本轮 ${meter.spentRaw.toFixed(8)} 元；历史累计 ${cumulativeSpentYuan.toFixed(8)} / ${TOTAL_LIMIT} 元；模型完整响应累计 ${Number(productUsage?.elapsedMs || 0) / 1000} 秒`);
        }
      } catch (error) { result.meterError = String(error?.message || error); }
      try {
        await p.eval("window.__realDownstream=null");
        result.cleanup = await p.eval(`(async()=>{
          localStorage.clear();sessionStorage.clear();
          const db=await new Promise((res,rej)=>{const q=indexedDB.open('fgm.v1');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
          const names=[...db.objectStoreNames],before={};
          for(const n of names){before[n]=await new Promise((res,rej)=>{const q=db.transaction(n,'readonly').objectStore(n).count();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});}
          if(names.length)await new Promise((res,rej)=>{const tx=db.transaction(names,'readwrite');for(const n of names)tx.objectStore(n).clear();tx.oncomplete=()=>res(true);tx.onerror=()=>rej(tx.error)});
          db.close();return {localStorageKeys:localStorage.length,sessionStorageKeys:sessionStorage.length,storesBefore:before,storesCleared:names};
        })()`);
      } catch (error) { result.cleanup = { ok: false, error: String(error?.message || error) }; }
      result.console = p.logs || [];
    }
    try { if (p && browser) await browser.closePage(p); } catch {} try { cdp?.close(); } catch {} try { await browser?.close(); } catch {} try { server?.stop(); } catch {}
    result.finishedAt = new Date().toISOString(); result.elapsedMs = Date.now() - Date.parse(result.startedAt);
    result.generatedFiles = generatedFiles;
    writeSafe(path.join(OUT, "summary.json"), result);
    writeSafe(path.join(OUT, "run.log"), logLines.join("\n") + "\n");
    const unsafe = [];
    const walk = dir => { for (const name of fs.readdirSync(dir)) { const file = path.join(dir, name), stat = fs.statSync(file); if (stat.isDirectory()) walk(file); else if (key && fs.readFileSync(file).includes(Buffer.from(key))) unsafe.push(file); } };
    walk(OUT); if (unsafe.length) { for (const file of unsafe) fs.rmSync(file, { force: true }); throw new Error("证据安全扫描发现 Key，已删除相关文件"); }
  }
  console.log(`真实下游结论：${result.outcome}；总墙钟 ${Math.round(result.elapsedMs / 1000)} 秒`);
  const checksOk = result.stages.export?.checks && Object.values(result.stages.export.checks).every(Boolean);
  if (result.outcome !== "complete" || !checksOk || result.actualUsage?.cumulativeSpentYuan >= TOTAL_LIMIT || result.actualUsage?.outOfScopeAttempts !== 0 || !result.cleanup || result.cleanup.localStorageKeys !== 0) process.exitCode = 1;
}

async function rawCdp(port, targetId) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(), target = list.find(x => x.id === targetId);
  if (!target) throw new Error("找不到 CDP 页面");
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0; const pending = new Map(), listeners = [];
  ws.onmessage = event => { const message = JSON.parse(event.data); if (message.id && pending.has(message.id)) { const task = pending.get(message.id); pending.delete(message.id); if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result); } else for (const fn of listeners) fn(message); };
  return { send: (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }), on: fn => listeners.push(fn), close: () => ws.close() };
}

async function waitDownloads(events, dir) {
  const started = Date.now(), found = [], seen = new Set();
  while (Date.now() - started < 30000) {
    for (const message of events) {
      const d = message.params; if (message.method !== "Browser.downloadProgress" || d.state !== "completed" || !d.filePath || seen.has(d.guid)) continue;
      seen.add(d.guid); if (fs.existsSync(d.filePath) && fs.statSync(d.filePath).size === d.totalBytes) found.push(d);
    }
    if (["docx", "md"].every(ext => found.some(x => x.filePath.endsWith("." + ext)))) break;
    await sleep(100);
  }
  return ["docx", "md"].flatMap(ext => {
    const event = found.find(x => x.filePath.endsWith("." + ext)); if (!event) return [];
    const bytes = fs.readFileSync(event.filePath), expected = fs.readFileSync(path.join(dir, "..", "real-draft." + ext));
    return [{ file: path.basename(event.filePath), bytes: bytes.length, sha256: sha256(bytes), identicalToGenerated: bytes.equals(expected) }];
  });
}

main().catch(error => { console.error("真实下游驱动失败：" + String(error?.message || error).replace(/sk-[A-Za-z0-9_-]+/g, "***")); process.exitCode = 1; });
