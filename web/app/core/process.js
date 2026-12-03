/* 逐篇处理的流程（04 的 TB107 至 TB110、TB118、TB120、TB201；P2、P3、P8 至 P10、P32、P34、P37 至 P39、P48）。 v0.9。
   这一段只有核心逻辑，没有界面：页面第二段按这里的接口画第 3 屏。

   createPipeline({ model, getDoc, clock?, concurrency?, prices?, store?, ocr? }) 返回 p：
     prices 可以是单价表，也可以是每次调用再取单价表的函数（v0.4，第 2 步）
     p.enqueue(list)                 加进要处理的清单（{ id, name, pageCount, status, ocrPages }）。处理中追加的自动接着处理；
                                      处理已结束的记成「新增」，点了 p.processNew() 才处理（P32）
     p.start(settings)               开始（从等待中的篇开始，页数少的先，超过 50 页的排最后，P37）；settings 用来记指纹
     p.stop()                        停止：不再发新的请求，发出去的等它返回、结果照常保存（P3）
     p.resume({ confirm })           继续：从没做完的那一篇接着做。停止后改过 Key 或模型的，confirm 不为真时不继续，返回 needConfirm（P2）
     p.retry(id)                     只重做失败的这一篇（TB110）
     p.skip(id)                      不带这一篇继续（它保持失败，不再计入剩余）
     p.processNew()                  处理新增的 N 篇
     p.canEditSettings()             处理进行中不能改 Key 和模型（P2）；p.noteSettings(settings) 在设置改了以后调一次
     p.exclude(id, on)               取消勾选 / 重新勾选一篇（P32：取消勾选的不再纳入分析，已出的卡片留着）
     p.progress()                    { total, done, failed, processing, waiting, ocrWaiting, remaining, etaMs, etaText, concurrency, status, stopReason, ... }（TB107）
     p.canGoNext() / p.nextHint()    这一步的出口：「勾选的文献都处理完，或只剩重试后仍失败的篇目」时可以点「下一步」（4.4）
     p.usageReport()                 每篇的用量和累计用量，费用按单价表算（TB107）
     p.card(id) / p.cards()          要点卡片
     p.load()                        页面重新加载以后恢复：处理状态、卡片（重新核对一遍，TB109）、用量
     p.on(fn) / p.events             事件
     p.whenIdle()                    发出去的请求都返回、并且没有在处理的篇时结束

   第 5 步起：有 renderPage 与 model.vision 时，整篇扫描件和部分缺文字页都逐页识别、逐页保存；失败页不覆盖其它页，
   重试和刷新只补失败或缺失页。没有识别接口时仍保留旧的「等待」兼容路径。
   出现第一篇因 Key 无效或余额不足失败时整批自动停下（「已停止」加原因，不再发新的请求），改好以后点「继续处理」时这些篇接着做。
   一次请求交给 runner.js：超时、报错、限流、不合格都自动重新请求最多 3 次（间隔 10、30、60 秒），限流时并发减半（P38、TB120）。
   一篇：取文字 → 分段（一段直接出卡片；多段每段抽要点再逐级汇总，P8）→ 解析并按 P10 判合格 → 每条摘录按 P9 核实 →
        已核实不到 3 条自动重新请求一次，仍不到就标「能用的证据太少」（P39）→ 英文摘录翻译（P48）→ 存卡片 → 已完成。
   时间走 clock（测试注入假时钟），不真等；model 是模拟接口，不发真实网络请求。
   时间戳（startedAt 等）用墙钟 now()，显示和存储用；一篇花了多少时间（busyMs）和预计剩余时间用 clock，测试时假时钟能拨。 */
/* v0.5（2026-12-02，W07 的缺陷）：汇总核对时把截短的摘录（quoteForSummary）一起交给 parseCard，照抄截短文字的算一致、卡片用完整原文。
   v0.6（2026-12-03）：清空并重来时换成新的调度器，隔离上一轮的事件和尚未派发的请求，避免新一轮全部等待。
   v0.7（2026-12-03）：处理状态按快照串行存盘，恢复读取先等当前存储的写入队列，避免确认继续后的 running 被旧 stopped 覆盖；空 enqueue 不再写出空白 idle 状态。
   v0.8（2026-12-04）：页级 OCR、并行与页状态恢复；卡片恢复时先合并已存识别文字。
   v0.9（2026-12-04）：清空并重来属于新会话，同时解除上一轮存储不足的停止保存状态。 */

import { createRunner, createRealClock } from "./runner.js";
import { buildCardRequest, buildSummaryRequest, buildTranslateRequest, segmentPages, textPages, chunkCards, quoteForSummary, CARD_LIMITS } from "./card-prompt.js";
import { parseCard, parseTranslations, isEnglishQuote, matchInputQuote } from "./card-parse.js";
import { verifyCard, countVerified, MIN_VERIFIED, TOO_FEW_EVIDENCE } from "./verify.js";
import { failureInfo, failureFromError, FAIL_KINDS } from "./failures.js";
import { emptyUsage, addUsage, usageWithCost, MOCK_PRICES, isPriceTable } from "./pricing.js";
import { READ_STATUS } from "./pdf-text.js";
import { StorageFullError } from "./store.js";
import { formatDuration } from "./util.js";
import { OCR_PAGE, buildOcrRequest, ensureOcrState, parseOcrResponse, requiredOcrPages, mergeOcrDoc, ocrProgress, recoverOcrState, resetFailedOcrPages } from "./ocr.js";
/* 用词常量和纯函数在 process-util.js（第二段拆出去的）；这里原样再转出去，调用方（页面、自测）还是从 process.js 拿 */
import {
  RUN_STATUS, RUN_STATUS_TEXT, PROC, PROC_TEXT, LOCK_MSG, RESUME_CONFIRM_MSG, RATE_LIMIT_BANNER, NETWORK_BANNER, REMINDER, LONG_DOC_PAGES,
  OCR_WAIT_REASON, UNFINISHED, sortByPages, estimateEtaMs, settingsFingerprint, storeAdapter, newItem, isBlocked,
} from "./process-util.js";

export {
  RUN_STATUS, RUN_STATUS_TEXT, PROC, PROC_TEXT, LOCK_MSG, RESUME_CONFIRM_MSG, RATE_LIMIT_BANNER, NETWORK_BANNER, REMINDER, LONG_DOC_PAGES,
  OCR_WAIT_REASON, sortByPages, estimateEtaMs, settingsFingerprint, storeAdapter, newItem,
};
/* 出现这两种失败就整批自动停下（主会话 2026-12-01 代定；04 的 ER08、ER09 写的办法是改 Key、充值以后再试） */
const AUTO_STOP_KINDS = new Set([FAIL_KINDS.BAD_KEY, FAIL_KINDS.NO_BALANCE]);
const LOG_LIMIT = 500;
/* 同一个存储的处理状态写入共用一条队列；同一页面的另一个流程恢复时也等它写完。 */
const RUN_WRITE_LANES = new WeakMap();
function runWriteLane(store) {
  let lane = RUN_WRITE_LANES.get(store);
  if (!lane) { lane = { tail: Promise.resolve(), active: 0 }; RUN_WRITE_LANES.set(store, lane); }
  return lane;
}

const verdict = p => (p.ok ? true : { ok: false, reason: p.reason });
const docIdOf = taskId => String(taskId || "").split(":")[0];
const isStorageFull = e => e instanceof StorageFullError || e?.code === "STORAGE_FULL";

/* ---------- pipeline ---------- */

export function createPipeline(options = {}) {
  if (typeof options.model?.chat !== "function") throw new TypeError("pipeline 需要 model.chat");
  if (typeof options.getDoc !== "function") throw new TypeError("pipeline 需要 getDoc");
  const clock = options.clock || createRealClock();
  const now = options.now || (() => Date.now());
  const getDoc = options.getDoc;
  const ocr = options.ocr && (typeof options.ocr.recognize === "function" || typeof options.ocr.renderPage === "function") ? options.ocr : null;
  const limits = { ...CARD_LIMITS, ...(options.limits || {}) };
  /* 单价表：传了就用传的；没传时模拟接口用测试用假单价，真实模式没有厂商就是 null（不显示编造的价格）。
     v0.4（第 2 步）：prices 也可以是一个函数（每次算费用时再调用，返回单价表或 null），真实模式下厂商和模型停止后可以改，高峰、空闲时段也会变 */
  const priceNow = () => (typeof options.prices === "function" ? options.prices() : options.prices);
  const prices = isPriceTable(options.prices) ? options.prices : (options.model.provider === "mock" ? MOCK_PRICES : null);
  const priceTable = () => { const p = priceNow(); return isPriceTable(p) ? p : prices; };
  const visionPrices = isPriceTable(options.visionPrices) ? options.visionPrices : (options.model.provider === "mock" ? MOCK_PRICES : null);
  const visionPriceTable = () => { const p = typeof options.visionPrices === "function" ? options.visionPrices() : options.visionPrices; return isPriceTable(p) ? p : visionPrices; };
  const store = options.store || null;

  const runnerOptions = {
    concurrency: options.concurrency, clock,
    retryDelaysMs: options.retryDelaysMs, maxRetries: options.maxRetries, timeoutMs: options.timeoutMs,
  };
  let runner = createRunner(runnerOptions);

  const freshRun = () => ({
    version: 1, status: RUN_STATUS.IDLE, order: [], items: {}, startedAt: null, finishedAt: null, stoppedAt: null,
    pauses: [], settingsFingerprint: "", settingsChanged: false, confirmedAt: null, interrupted: false, log: [],
    autoStop: null,   /* 因 Key 无效或余额不足自动停下时记 { kind, title, message, advice, docId }；手动停止是 null */
  });
  let run = freshRun();
  const cards = {};                                        /* docId -> 卡片 */
  let usage = { total: emptyUsage(), perDoc: {} };
  const listeners = new Set();
  const events = [];
  let active = 0;                                          /* 正在处理（含等重新请求）的篇数 */
  let banner = "";
  let storageFull = false;
  const taskPages = new Map();

  /* ---------- 事件 ---------- */
  function emit(type, data = {}) {
    const e = { ...data, type, at: clock.now() };
    events.push(e);
    run.log.push(e);
    if (run.log.length > LOG_LIMIT) run.log.splice(0, run.log.length - LOG_LIMIT);
    for (const fn of listeners) { try { fn(e); } catch { /* 监听器的错误不影响处理 */ } }
  }
  function setBanner(text) { if (banner === text) return; banner = text; emit("banner", { banner }); }
  function listenRunner(r) {
    r.on(e => {
      if (r !== runner) return;
      const id = docIdOf(e.id);
      if (e.type === "attempt") {
        const it = run.items[id];
        if (it) it.requestAttempts = (it.requestAttempts || 0) + 1;
        const page = taskPages.get(e.id);
        if (it && page != null && it.ocr?.pages?.[page]) it.ocr.pages[page].attempts = (it.ocr.pages[page].attempts || 0) + 1;
      }
      if (e.type === "retry") {
        (usage.perDoc[id] ||= emptyUsage()).retries++;
        if (e.kind === "rate_limit") setBanner(RATE_LIMIT_BANNER);
      }
      if (e.type === "task-done") setBanner("");
      emit("runner:" + e.type, { docId: id, taskId: e.id, ...e });
    });
  }
  listenRunner(runner);

  /* ---------- 记账：文字和看图请求都按接口返回的 token 计数 ---------- */
  async function meter(kind, request) {
    let res;
    try { res = await options.model[kind](request); }
    catch (e) { if (e?.network) setBanner(NETWORK_BANNER); throw e; }
    const id = request?.meta?.docId;
    if (id != null && res?.usage) {
      const add = { inputTokens: res.usage.inputTokens || 0, outputTokens: res.usage.outputTokens || 0, requests: 1, elapsedMs: res.elapsedMs || 0, retries: 0 };
      if (res.usage.cacheHitTokens) add.cacheHitTokens = res.usage.cacheHitTokens;
      if (kind === "vision" && request.meta.phase === "ocr") {
        add.ocrInputTokens = add.inputTokens;
        add.ocrOutputTokens = add.outputTokens;
        if (res.usage.cacheHitTokens) add.ocrCacheHitTokens = res.usage.cacheHitTokens;
      }
      usage.perDoc[id] = addUsage(usage.perDoc[id] || emptyUsage(), add);
      usage.total = addUsage(usage.total, add);
      emit("usage", { docId: id, phase: request.meta.phase, add });
      await persistUsage();
    }
    return res;
  }
  const metered = { chat: request => meter("chat", request), vision: request => meter("vision", request) };

  /* ---------- 持久化 ---------- */
  function noteStorageFull(e) {
    storageFull = true;
    try { options.onStorageFull?.(e); } catch { /* 页面提示失败不影响停止保存 */ }
    emit("storage-full", { message: failureInfo(FAIL_KINDS.STORAGE_FULL).message });
    if (run.status === RUN_STATUS.RUNNING) p.stop();
  }
  async function persistRun() {
    if (!store || storageFull) return !storageFull;
    const lane = runWriteLane(store);
    const snapshot = structuredClone(run);
    let writing;
    if (lane.active) writing = lane.tail.then(() => storageFull ? false : store.saveRun(snapshot));
    else { try { writing = Promise.resolve(store.saveRun(snapshot)); } catch (e) { writing = Promise.reject(e); } }
    lane.active++;
    const tail = writing.catch(() => {});
    lane.tail = tail;
    tail.then(() => { lane.active--; });
    try { await writing; return true; }
    catch (e) { if (isStorageFull(e)) noteStorageFull(e); else console.error("保存处理状态失败：", e); return false; }
  }
  async function persistUsage() {
    if (!store || storageFull) return;
    try { await store.saveUsage(usage); }
    catch (e) { if (isStorageFull(e)) noteStorageFull(e); else console.error("保存用量失败：", e); }
  }
  async function persistCard(docId, card) {
    cards[docId] = card;
    if (!store) return;
    try { await store.saveCard(docId, card); emit("card-saved", { docId }); }
    catch (e) { if (isStorageFull(e)) { noteStorageFull(e); throw e; } console.error("保存卡片失败：", e); }
  }

  /* ---------- 一次请求（交给 runner：超时、报错、限流、不合格自动重新请求，P38、P10） ---------- */
  /* 返回解析好的结果；失败抛 TaskError（kind：timeout、error、rate_limit、invalid、bad_key、no_balance） */
  async function requestTask(it, phase, exec, validate, extract, page = null) {
    if (dropped(it)) throw Object.assign(new Error("这篇文献已不在本次处理中"), { retryable: false });
    const taskId = it.id + ":" + phase + (page == null ? "" : ":" + page) + ":" + (++it.reqSeq);
    if (page != null) taskPages.set(taskId, page);
    const r = await runner.add({ id: taskId, kind: phase === "draft" ? "draft" : "card", run: exec, validate });
    if (!r.ok) { if (r.error && typeof r.error === "object") r.error.phase = phase; throw r.error; }
    return extract(r.result);
  }
  function chatTask(it, phase, build, parse) {
    let request = null;
    return requestTask(it, phase,
      () => { request = build(); request.meta = { ...(request.meta || {}), docId: it.id, name: it.name, phase }; return metered.chat(request); },
      res => verdict(parse(res?.content)),
      res => { const p = parse(res?.content); if (!p.ok) throw Object.assign(new Error(p.reason), { kind: "invalid", reason: p.reason }); return p; });
  }

  function toFailure(e, it, phase) {
    if (isStorageFull(e)) return failureInfo(FAIL_KINDS.STORAGE_FULL);
    return failureFromError(e, { phase: e?.phase || phase, attempts: it.requestAttempts || 0 });
  }
  const allowedRefs = () => Object.values(run.items).map(x => x.name);
  const requestCard = (it, doc, seg) => {
    const refs = allowedRefs();
    return chatTask(it, "card", () => buildCardRequest(doc, seg, { allowedRefs: refs }), c => parseCard(c, { pageCount: doc.pageCount, allowedRefs: refs })).then(p => p.card);
  };

  /* 多段：每段抽要点，再逐级汇总（输入太长就先分组汇总再总汇总），汇总时只能从下一级的摘录里挑（P8） */
  async function summarizePath(it, doc, segs) {
    const refs = allowedRefs();
    let level = [];
    for (const seg of segs) level.push(await requestCard(it, doc, seg));
    for (let guard = 0; level.length > 1; guard++) {
      if (guard >= 10) throw Object.assign(new Error("汇总层数太多"), { kind: "invalid", reason: "汇总层数太多" });
      const next = [];
      for (const g of chunkCards(level, limits.summaryChars)) {
        /* sent 是汇总输入里截短以后的文字：模型照抄的是它，核对时也算一致，但卡片上用输入的那一条原文（v0.5，W07 的缺陷） */
        const fromQuotes = g.flatMap(c => c.items.filter(x => !x.notFound).map(x => ({ quote: x.quote, page: x.page, sent: quoteForSummary(x.quote) })));
        const p = await chatTask(it, "summary", () => buildSummaryRequest(doc, g, { allowedRefs: refs }), c => parseCard(c, { pageCount: doc.pageCount, allowedRefs: refs, fromQuotes }));
        next.push(p.card);
      }
      level = next;
    }
    return level[0];
  }

  /* ---------- 处理一篇 ---------- */
  const dropped = it => run.items[it.id] !== it;   /* 这一篇已经不在清单里了（清空重来以后，发出去的请求才返回） */
  function failItem(it, info) {
    if (dropped(it)) return;
    it.proc = PROC.FAIL;
    it.fail = { ...info, retries: it.retries };
    if (it.startedAt != null && it.finishedAt == null) it.finishedAt = now();
    emit("fail", { docId: it.id, kind: info.kind, message: info.message });
    /* Key 无效、余额不足：第一篇失败就整批自动停下，不再发新的请求（改好 Key 或充值以后点「继续处理」） */
    if (AUTO_STOP_KINDS.has(info.kind) && run.status === RUN_STATUS.RUNNING) {
      run.autoStop = { kind: info.kind, title: info.title, message: info.message, advice: info.advice, docId: it.id };
      emit("auto-stop", { docId: it.id, kind: info.kind, message: info.message });
      p.stop();
    }
  }
  /* 回到「等待」：带原因的是没有识别接口的旧兼容路径。 */
  function waitItem(it, reason = "", needsOcr = false) {
    it.proc = PROC.WAIT;
    it.waitReason = reason;
    it.needsOcr = needsOcr || it.needsOcr;
    it.fail = null;
    it.attempts = Math.max(0, it.attempts - 1);
    Object.assign(it, { startedAt: null, finishedAt: null, busyMs: 0 });
    if (reason) { emit("wait", { docId: it.id, reason }); persistRun(); }
  }
  /* 「重试」或「继续处理」以前把这一篇恢复成没做过的样子 */
  function resetItem(it) {
    Object.assign(it, { proc: PROC.WAIT, fail: null, waitReason: "", interrupted: true, attempts: 0, requestAttempts: 0, rerequested: false, finishedAt: null, busyMs: 0, verifiedCount: null, translationError: "", rerequestError: "", startedAt: null });
  }
  const makeCard = (it, doc, segs) => (segs.length === 1 ? requestCard(it, doc, segs[0]) : summarizePath(it, doc, segs));

  async function recognizePage(it, doc, page) {
    ensureOcrState(it);
    const rec = it.ocr.pages[page];
    if (rec.status === OCR_PAGE.DONE || rec.status === OCR_PAGE.BLANK) return;
    rec.status = OCR_PAGE.RUNNING;
    rec.fail = null;
    emit("ocr-page", { docId: it.id, page, status: rec.status, progress: ocrProgress(it, doc) });
    if (!await persistRun()) throw new StorageFullError(new Error("识别页状态没有保存"));
    try {
      const rendered = await ocr.renderPage(doc, page);
      const image = typeof rendered === "string" ? rendered : rendered?.dataUrl;
      if (!image) throw Object.assign(new Error("这一页没有画出图片"), { kind: "error" });
      const parsed = await requestTask(it, "ocr", ({ signal }) => {
        const req = buildOcrRequest({ docId: it.id, name: it.name, page, pageCount: it.pageCount, image });
        return metered.vision({ ...req, signal });
      }, res => {
        const v = parseOcrResponse(res);
        return v.ok ? true : { ok: false, reason: v.reason };
      }, res => parseOcrResponse(res), page);
      rec.status = parsed.status;
      rec.text = parsed.text;
      rec.fail = null;
      rec.simulated = options.model.provider === "mock";
    } catch (e) {
      rec.status = OCR_PAGE.FAILED;
      rec.text = "";
      rec.fail = toFailure(e, it, "ocr");
      if (AUTO_STOP_KINDS.has(rec.fail.kind)) {
        emit("ocr-page", { docId: it.id, page, status: rec.status, fail: rec.fail, progress: ocrProgress(it, doc) });
        await persistRun();
        throw e;
      }
    }
    emit("ocr-page", { docId: it.id, page, status: rec.status, fail: rec.fail, progress: ocrProgress(it, doc) });
    if (!await persistRun()) throw new StorageFullError(new Error("识别文字没有保存"));
  }

  async function recognizePages(it, original) {
    ensureOcrState(it);
    const required = requiredOcrPages(it);
    const pending = required.filter(page => ![OCR_PAGE.DONE, OCR_PAGE.BLANK].includes(it.ocr.pages[page]?.status));
    let cursor = 0, fatal = null;
    const worker = async () => {
      while (cursor < pending.length && !fatal) {
        const page = pending[cursor++];
        try { await recognizePage(it, original, page); } catch (e) { fatal ||= e; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, pending.length) }, worker));
    if (fatal) throw fatal;
    const doc = mergeOcrDoc(original, it);
    const progress = ocrProgress(it, original);
    if (progress.wholeFailure) throw Object.assign(new Error(progress.reason), { kind: FAIL_KINDS.OCR_FAILED, reason: progress.reason });
    return doc;
  }

  async function processItem(it) {
    it.proc = PROC.RUN;
    const t0 = clock.now();
    it.startedAt = now();
    it.attempts++;
    emit("start", { docId: it.id, attempt: it.attempts });
    const finishBusy = () => { it.busyMs = Math.max(0, clock.now() - t0 - pauseOverlap(t0, clock.now())); it.finishedAt = now(); };
    try {
      let doc = await getDoc(it.id);
      if (!doc) { finishBusy(); return failItem(it, failureInfo(FAIL_KINDS.NO_DOC)); }
      if (doc.status === READ_STATUS.BROKEN) { finishBusy(); return failItem(it, failureInfo(FAIL_KINDS.BROKEN)); }
      if (doc.status === READ_STATUS.LOCKED) { finishBusy(); return failItem(it, failureInfo(FAIL_KINDS.PASSWORD)); }
      const needsOcr = doc.status === READ_STATUS.NEED_OCR || requiredOcrPages(it).length > 0;
      if (needsOcr) {
        if (!ocr) return waitItem(it, OCR_WAIT_REASON, true);
        it.needsOcr = true;
        it.proc = PROC.OCR;
        emit("ocr", { docId: it.id, progress: ocrProgress(it, doc) });
        if (typeof ocr.renderPage === "function" && typeof options.model.vision === "function") {
          doc = await recognizePages(it, doc);
        } else if (typeof ocr.recognize === "function") {
          const pages = await requestTask(it, "ocr", ({ signal }) => ocr.recognize(doc, { signal }),
            v => (Array.isArray(v?.pages) || Array.isArray(v) ? true : { ok: false, reason: "识别结果里没有页" }),
            v => (Array.isArray(v) ? v : v.pages));
          doc = { ...doc, pages: (doc.pages || []).map(p => pages.find(x => x.page === p.page) || p) };
        } else return waitItem(it, OCR_WAIT_REASON, true);
        it.proc = PROC.RUN;
      }
      const pages = textPages(doc);
      if (!pages.length) { finishBusy(); return failItem(it, failureInfo(FAIL_KINDS.NO_TEXT)); }
      const segs = segmentPages(pages, limits.segmentChars);
      it.segments = segs.length;
      let card = verifyCard(await makeCard(it, doc, segs), doc);
      /* P39：已核实的不到 3 条，自动重新请求一次；仍不到 3 条，标「能用的证据太少」，不当支撑。重新请求出错时保留第一次的卡片 */
      if (countVerified(card) < MIN_VERIFIED && !it.rerequested) {
        it.rerequested = true;
        emit("rerequest", { docId: it.id, verified: countVerified(card) });
        try {
          const again = verifyCard(await makeCard(it, doc, segs), doc);
          if (countVerified(again) >= countVerified(card)) card = again;
        } catch (e) { it.rerequestError = toFailure(e, it, "card").message; }
      }
      card.tooFewEvidence = countVerified(card) < MIN_VERIFIED;
      card.evidenceNote = card.tooFewEvidence ? TOO_FEW_EVIDENCE : "";
      it.verifiedCount = countVerified(card);
      if (dropped(it)) return;
      await persistCard(it.id, card);
      /* P48 第⑤条：英文摘录由模型翻译，标「AI 翻译」，费用计入用量。翻译失败不影响卡片 */
      const english = card.items.filter(x => !x.notFound && isEnglishQuote(x.quote));
      if (english.length) {
        const quotes = english.map(x => x.quote);
        try {
          const t = await chatTask(it, "translate", () => buildTranslateRequest(doc, quotes), c => parseTranslations(c, quotes.length));
          english.forEach((x, i) => { x.translation = t.translations[i]; x.translationAI = true; });
          emit("translated", { docId: it.id, count: english.length });
        } catch (e) {
          it.translationError = toFailure(e, it, "translate").message;
          english.forEach(x => { x.translation = null; x.translationAI = false; x.translationError = true; });
        }
        if (dropped(it)) return;
        await persistCard(it.id, card);
      }
      if (dropped(it)) return;
      it.proc = PROC.DONE;
      it.fail = null;
      finishBusy();
      emit("done", { docId: it.id, verified: it.verifiedCount, tooFewEvidence: card.tooFewEvidence, segments: it.segments });
    } catch (e) {
      finishBusy();
      failItem(it, toFailure(e, it, it.proc === PROC.OCR ? "ocr" : "card"));
    } finally {
      try { await ocr?.release?.(it.id); } catch { /* 渲染资源释放失败不影响已保存文字 */ }
    }
  }

  /* ---------- 排队和调度 ---------- */
  const items = () => Object.values(run.items);
  /* 下一个要做的：等待中的、派得到的（旧识别等待和取消勾选的不派） */
  function nextWait() {
    const list = sortByPages(items().filter(it => it.proc === PROC.WAIT && !isBlocked(it)));
    /* 刷新或停止时被打断的那些篇排在最前（「从没做完的那一篇接着做」） */
    return list.find(it => it.interrupted) || list[0] || null;
  }
  function schedule() {
    if (run.status !== RUN_STATUS.RUNNING) return;
    while (active < runner.concurrency) {
      const it = nextWait();
      if (!it) break;
      active++;
      it.interrupted = false;
      processItem(it).catch(e => failItem(it, failureFromError(e, { attempts: it.attempts }))).finally(() => {
        if (dropped(it)) return;
        active--; emit("settled", { docId: it.id }); persistRun(); settle(); schedule();
      });
    }
    settle();
  }
  /* 还有没有没做完的篇（跳过的、取消勾选的、等识别的不算） */
  const hasUnfinished = () => items().some(it => !it.skip && !isBlocked(it) && UNFINISHED.has(it.proc));
  /* 因 Key 无效或余额不足自动停下时失败的那些篇（继续的时候要接着做；两种原因都是改 Key 或充值能解决的） */
  const autoStopFails = () => (run.autoStop ? items().filter(it => it.proc === PROC.FAIL && !it.skip && !it.excluded && AUTO_STOP_KINDS.has(it.fail?.kind)) : []);
  function settle() {
    if (active > 0 || runner.inflight > 0 || hasUnfinished()) return;
    /* 因 Key 无效、余额不足自动停下的：还有因这个原因失败的篇没处理，保持「已停止」，等使用者改好以后点「继续处理」 */
    if (run.autoStop && autoStopFails().length) return;
    if (run.status === RUN_STATUS.RUNNING || run.status === RUN_STATUS.STOPPED) {
      run.status = RUN_STATUS.FINISHED;
      run.finishedAt = now();
      run.finishedC = clock.now();
      setBanner("");
      emit("finished", { done: items().filter(i => i.proc === PROC.DONE).length, failed: items().filter(i => i.proc === PROC.FAIL && !i.skip).length });
      persistRun();
    }
  }
  const recomputeOrder = () => { run.order = sortByPages(items()).map(it => it.id); };
  /* 停止的时间段（clock 和墙钟各记一份）：算一篇实际花了多少时间、一共处理了多久时要去掉 */
  function pushPause() { run.pauses.push({ start: now(), startC: clock.now(), end: null, endC: null }); }
  function closePause() { const l = run.pauses[run.pauses.length - 1]; if (l && l.end == null) { l.end = now(); l.endC = clock.now(); } }
  function pauseOverlap(a, b) {
    let ms = 0;
    for (const p of run.pauses) { const s = Math.max(a, p.startC), e = Math.min(b, p.endC ?? b); if (e > s) ms += e - s; }
    return ms;
  }
  const pausedWallMs = () => run.pauses.reduce((s, p) => s + Math.max(0, (p.end ?? now()) - p.start), 0);

  const p = {
    /* 加进清单。list 里每项 { id, name, pageCount, status, ocrPages, excluded } */
    enqueue(list) {
      if (!Array.isArray(list) || list.length === 0) return 0;
      let added = 0;
      for (const x of list || []) {
        if (!x || x.id == null) continue;
        if (run.items[x.id]) {
          /* 已经在清单里的只更新名字、页数、读取状态和勾选 */
          const it0 = run.items[x.id];
          Object.assign(it0, { name: x.name || it0.name, pageCount: Number(x.pageCount) || it0.pageCount, status: x.status || it0.status, ocrPages: Array.isArray(x.ocrPages) ? x.ocrPages.slice() : it0.ocrPages, excluded: x.excluded === undefined ? it0.excluded : !!x.excluded });
          /* 重新解析过、不再需要识别的篇：去掉等待的原因，排队等着做 */
          if (it0.waitReason && x.status && x.status !== READ_STATUS.NEED_OCR && it0.proc === PROC.WAIT) it0.waitReason = "";
          continue;
        }
        const it = newItem(x);
        it.proc = run.status === RUN_STATUS.FINISHED ? PROC.NEW : PROC.WAIT;
        /* 新接口识别整篇和部分页；只有没有可用接口时才保留旧等待路径 */
        it.needsOcr = x.status === READ_STATUS.NEED_OCR || (x.ocrPages || []).length > 0;
        if (it.needsOcr && !ocr) it.waitReason = OCR_WAIT_REASON;
        run.items[x.id] = it;
        added++;
      }
      recomputeOrder();
      emit("queued", { added });
      persistRun();
      schedule();
      settle();
      return added;
    },
    /* 开始处理 */
    start(settings) {
      if (run.status === RUN_STATUS.RUNNING) return { ok: true };
      if (!run.settingsFingerprint && settings) run.settingsFingerprint = settingsFingerprint(settings);
      if (run.status !== RUN_STATUS.IDLE) return p.resume();
      run.status = RUN_STATUS.RUNNING;
      run.startedAt = now();
      emit("started", { total: items().length });
      /* 立刻存一次：刷新回来才知道是处理中被打断的（4.4「刷新或中断」） */
      persistRun();
      schedule();
      return { ok: true };
    },
    /* P3：不再发新的请求；已经发出的等它返回，结果照常保存 */
    stop() {
      if (run.status !== RUN_STATUS.RUNNING) return { ok: false, reason: "不在处理中" };
      run.status = RUN_STATUS.STOPPED;
      run.stoppedAt = now();
      pushPause();
      runner.stop();
      for (const it of items()) if (it.proc === PROC.RUN || it.proc === PROC.OCR) { it.proc = PROC.STOPPED; it.interrupted = true; }
      emit("stopped", { done: items().filter(i => i.proc === PROC.DONE).length });
      persistRun();
      settle();
      return { ok: true };
    },
    /* 停止后改过 Key 或模型，继续之前要确认（P2）。因 Key 无效、余额不足自动停下的，那些失败的篇也算没做完 */
    needsConfirm() { return run.settingsChanged && run.status === RUN_STATUS.STOPPED && (hasUnfinished() || autoStopFails().length > 0); },
    /* 继续：从没做完的那一篇接着做。停止后改过 Key 或模型的要先确认（P2）。
       因 Key 无效或余额不足自动停下的：改好以后继续时，因这个原因失败的篇接着做 */
    resume({ confirm = false } = {}) {
      if (run.status === RUN_STATUS.RUNNING) return { ok: true };
      if (run.status !== RUN_STATUS.STOPPED) return { ok: false, reason: RUN_STATUS_TEXT[run.status] };
      const requeue = autoStopFails();
      if (!hasUnfinished() && !requeue.length) return { ok: false, reason: "没有没做完的文献" };
      if (p.needsConfirm() && !confirm) return { ok: false, needConfirm: true, message: RESUME_CONFIRM_MSG };
      if (p.needsConfirm() && confirm) { run.settingsChanged = false; run.confirmedAt = now(); emit("confirmed", {}); }
      for (const it of requeue) resetItem(it);
      if (requeue.length) emit("requeued", { docIds: requeue.map(it => it.id), kind: run.autoStop.kind });
      run.autoStop = null;
      closePause();
      run.status = RUN_STATUS.RUNNING;
      run.interrupted = false;
      for (const it of items()) if (it.proc === PROC.STOPPED) it.proc = it.ocr && ocrProgress(it).remaining > 0 ? PROC.OCR : PROC.RUN;
      runner.resume();
      emit("resumed", {});
      schedule();
      persistRun();
      return { ok: true };
    },
    /* TB110：「重试」只重做这一篇。处理已结束时重新开始处理这一篇；停止中时标成等待，继续以后做 */
    retry(id) {
      const it = run.items[id];
      if (!it) return { ok: false, reason: "没有这一篇" };
      if (it.proc !== PROC.FAIL) return { ok: false, reason: "这一篇不是失败状态" };
      it.retries++;
      resetFailedOcrPages(it);
      resetItem(it);
      emit("retry", { docId: id, retries: it.retries });
      if (run.status === RUN_STATUS.FINISHED) {
        /* 结束到重试之间的时间不算处理时间 */
        run.pauses.push({ start: run.finishedAt ?? now(), startC: run.finishedC ?? clock.now(), end: now(), endC: clock.now() });
        run.status = RUN_STATUS.RUNNING;
        run.finishedAt = null;
      }
      if (run.status === RUN_STATUS.RUNNING) schedule();
      persistRun();
      return { ok: true, pending: run.status === RUN_STATUS.STOPPED ? "stopped" : "" };
    },
    /* 只补某一个失败页；其它成功页和空白页不重发。已有卡片会在这页补齐后重新核实。 */
    retryOcrPage(id, page) {
      const it = run.items[id];
      if (!it || ![PROC.DONE, PROC.FAIL].includes(it.proc)) return { ok: false, reason: "这一篇现在正在处理，或没有可重试的识别页" };
      const rec = it.ocr?.pages?.[page];
      if (!rec || rec.status !== OCR_PAGE.FAILED) return { ok: false, reason: "这一页不是识别失败状态" };
      resetFailedOcrPages(it, page);
      if (it.proc === PROC.FAIL) return p.retry(id);
      it.retries++;
      resetItem(it);
      emit("retry-ocr-page", { docId: id, page: Number(page) });
      if (run.status === RUN_STATUS.FINISHED) {
        run.pauses.push({ start: run.finishedAt ?? now(), startC: run.finishedC ?? clock.now(), end: now(), endC: clock.now() });
        run.status = RUN_STATUS.RUNNING;
        run.finishedAt = null;
      }
      if (run.status === RUN_STATUS.RUNNING) schedule();
      persistRun();
      return { ok: true, pending: run.status === RUN_STATUS.STOPPED ? "stopped" : "" };
    },
    /* 不带这一篇继续：它保持失败，不再计入剩余 */
    skip(id) {
      const it = run.items[id];
      if (!it || it.proc !== PROC.FAIL) return { ok: false, reason: "只有失败的篇才能不带它继续" };
      it.skip = true;
      emit("skip", { docId: id });
      persistRun();
      settle();
      return { ok: true };
    },
    /* 页面上给不给「不带它继续」：重试过一次仍失败，或者失败是重试也没用的那一种（04 的 4.4、ER04） */
    canSkip(id) {
      const it = run.items[id];
      return !!it && it.proc === PROC.FAIL && !it.skip && (it.retries >= 1 || it.fail?.retryable === false);
    },
    /* P32：取消勾选的文献不再纳入分析（等待中的不再派给它，已出的卡片留着）；重新勾选就接着排队。
       v0.3（主会话 2026-12-02 代定，依据 P32「已经出的要点卡片留着，重新勾选就不用再处理」）：
       - 已经出了卡片的篇（已完成）重新勾选：直接算回来，不当「新增」，不重新处理，卡片还是原来那张；
       - 只有等待中被取消勾选、没有卡片的篇，处理结束以后重新勾选才算「新增」，点了「处理新增的 N 篇」才处理；
       - 算了「新增」又取消勾选的，退回等待，不算新增（pendingNew 只算勾选着的） */
    exclude(id, on) {
      const it = run.items[id];
      if (!it) return { ok: false, reason: "没有这一篇" };
      it.excluded = !!on;
      emit("exclude", { docId: id, excluded: it.excluded });
      if (it.excluded) {
        if (it.proc === PROC.NEW) it.proc = PROC.WAIT;
      } else if (it.proc === PROC.WAIT && !it.waitReason) {
        /* 处理已结束的：重新勾选的篇算「新增」，点了「处理新增的 N 篇」才做；处理进行中的接着排队 */
        if (run.status === RUN_STATUS.RUNNING) schedule();
        else if (run.status === RUN_STATUS.FINISHED) it.proc = PROC.NEW;
      }
      /* 已完成的篇（有卡片）重新勾选：什么都不用做，progress() 按「现在勾选着的」重新算进来，卡片不重做 */
      settle();
      persistRun();
      return { ok: true };
    },
    /* P32：处理结束以后追加的，点了才处理 */
    processNew() {
      const news = items().filter(it => it.proc === PROC.NEW && !it.excluded);
      if (!news.length) return { ok: false, reason: "没有新增的文献" };
      for (const it of news) it.proc = PROC.WAIT;
      if (run.status === RUN_STATUS.FINISHED) { run.status = RUN_STATUS.RUNNING; run.finishedAt = null; }
      emit("process-new", { count: news.length });
      persistRun();
      schedule();
      return { ok: true, count: news.length };
    },
    pendingNew() { return items().filter(it => it.proc === PROC.NEW && !it.excluded).length; },
    /* 测试条「清空并重来」用：清掉内存里的处理状态、卡片、用量（存下来的由页面的 clearOnClose 一起清） */
    reset() {
      if (run.status === RUN_STATUS.RUNNING) p.stop();
      runner = createRunner(runnerOptions);
      listenRunner(runner);
      active = 0;
      run = freshRun();
      storageFull = false;
      for (const k of Object.keys(cards)) delete cards[k];
      usage = { total: emptyUsage(), perDoc: {} };
      setBanner("");
      emit("reset", {});
    },
    /* P2：处理进行中不能改 Key 和模型 */
    canEditSettings() { return run.status !== RUN_STATUS.RUNNING ? { allowed: true } : { allowed: false, reason: LOCK_MSG }; },
    /* 设置改了以后由页面调一次：处理进行中不许改（页面应该已经拦住）；停止后改了的，继续之前要确认 */
    noteSettings(settings) {
      if (run.status === RUN_STATUS.RUNNING) return { allowed: false, reason: LOCK_MSG };
      const fp = settingsFingerprint(settings);
      if (run.settingsFingerprint && fp !== run.settingsFingerprint && hasUnfinished()) { run.settingsChanged = true; emit("settings-changed", {}); persistRun(); }
      return { allowed: true, changed: run.settingsChanged };
    },
    /* 页面重新加载以后恢复（TB109：存下来的摘录重新核对一遍）。被打断的篇回到「等待」并排在最前，状态是「已停止」，等页面调 resume */
    async load() {
      if (!store) return { restored: false };
      const lane = runWriteLane(store);
      await lane.tail;
      let savedRun = null, savedCards = null, savedUsage = null;
      try { [savedRun, savedCards, savedUsage] = await Promise.all([store.loadRun(), store.loadCards(), store.loadUsage()]); }
      catch (e) { console.error("恢复处理状态失败：", e); return { restored: false, error: String(e?.message || e) }; }
      if (savedUsage?.total) usage = { total: { ...emptyUsage(), ...savedUsage.total }, perDoc: savedUsage.perDoc || {} };
      if (savedRun?.items) {
        run = { ...freshRun(), ...savedRun, pauses: [], log: [] };
        run.items = Object.fromEntries(Object.entries(run.items).map(([id, it]) => [id, { ...newItem(it), ...it }]));
        let unfinished = 0;
        /* running 页是刷新时没存下最终结果的页，恢复为等待；done/blank 页原样保留。 */
        const wasRunning = run.status === RUN_STATUS.RUNNING;
        for (const it of Object.values(run.items)) {
          recoverOcrState(it);
          if (UNFINISHED.has(it.proc) && !isBlocked(it)) {
            unfinished++;
            if ([PROC.RUN, PROC.OCR, PROC.STOPPED].includes(it.proc)) { it.proc = PROC.WAIT; it.interrupted = true; }
          }
        }
        if (unfinished && run.status !== RUN_STATUS.IDLE) { run.status = RUN_STATUS.STOPPED; run.interrupted = wasRunning; pushPause(); }
        else if (!unfinished && run.status !== RUN_STATUS.IDLE) run.status = RUN_STATUS.FINISHED;
        recomputeOrder();
      }
      let reverified = 0;
      for (const [id, c] of Object.entries(savedCards || {})) {
        const raw = await getDoc(id).catch(() => null);
        const doc = raw && run.items[id]?.ocr ? mergeOcrDoc(raw, run.items[id]) : raw;
        cards[id] = doc ? verifyCard(c, doc) : { ...c, reverified: false };
        if (doc) reverified++;
      }
      const unfinished = items().filter(it => UNFINISHED.has(it.proc) && !isBlocked(it)).length;
      emit("loaded", { unfinished, reverified });
      return { restored: !!savedRun, unfinished, reverified, needsConfirm: p.needsConfirm(), status: run.status, interrupted: run.interrupted };
    },
    /* 数据 */
    progress() {
      const list = items();
      const counted = list.filter(it => !it.skip && !it.excluded);
      const done = counted.filter(it => it.proc === PROC.DONE);
      const processing = counted.filter(it => [PROC.RUN, PROC.OCR, PROC.STOPPED].includes(it.proc)).length;
      const waiting = counted.filter(it => it.proc === PROC.WAIT && !it.waitReason).length;
      /* 旧兼容路径：没有识别接口的篇保持等待，不算失败或剩余。 */
      const ocrWaiting = counted.filter(it => it.proc === PROC.WAIT && !!it.waitReason).length;
      const remaining = processing + waiting;
      const measured = done.filter(it => it.busyMs > 0);
      const avgMs = measured.length ? measured.reduce((s, it) => s + it.busyMs, 0) / measured.length : 0;
      const etaMs = estimateEtaMs({ done: measured.length, remaining, avgMs, concurrency: runner.concurrency });
      const ocrParts = counted.map(it => ({ it, value: ocrProgress(it) })).filter(x => x.value.total > 0);
      const ocr = {
        active: counted.filter(it => it.proc === PROC.OCR).map(it => it.id),
        total: ocrParts.reduce((n, x) => n + x.value.total, 0),
        settled: ocrParts.reduce((n, x) => n + x.value.settled, 0),
        recognized: ocrParts.reduce((n, x) => n + x.value.recognized, 0),
        blank: ocrParts.reduce((n, x) => n + x.value.blank, 0),
        failed: ocrParts.reduce((n, x) => n + x.value.failed, 0),
      };
      return {
        status: run.status, statusText: RUN_STATUS_TEXT[run.status], interrupted: run.interrupted, banner,
        total: counted.length, done: done.length, failed: counted.filter(it => it.proc === PROC.FAIL).length,
        processing, waiting, ocrWaiting, remaining, ocr, pendingNew: p.pendingNew(), excluded: list.filter(it => it.excluded).length,
        stopReason: run.autoStop ? { ...run.autoStop } : null,
        etaMs, etaText: etaMs == null ? "暂时估不出来" : (etaMs === 0 ? "0 秒" : formatDuration(etaMs / 1000)),
        concurrency: runner.concurrency, inflight: runner.inflight, avgMsPerDoc: Math.round(avgMs),
        needsConfirm: p.needsConfirm(), settingsChanged: run.settingsChanged, canEditSettings: p.canEditSettings().allowed,
        canGoNext: p.canGoNext(), nextHint: p.nextHint(),
        elapsedMs: run.startedAt == null ? 0 : Math.max(0, now() - run.startedAt - pausedWallMs()),
        procText: Object.fromEntries(list.map(it => [it.id, PROC_TEXT[it.proc] || it.proc])),
      };
    },
    /* 这一步的出口（4.4）：勾选的文献都处理完，或只剩重试后仍失败的篇目（重试也没用的那几种也算）；追加的还没点「处理新增」也不算完 */
    canGoNext() {
      if (run.status !== RUN_STATUS.FINISHED || p.pendingNew()) return false;
      return items().every(it => it.skip || it.excluded || it.proc !== PROC.FAIL || p.canSkip(it.id));
    },
    /* 「下一步」旁边的话：还差什么能往下走（04 的 4.1）；可以走时写一句能走 */
    nextHint() {
      const st = run.status;
      const live = items().filter(it => !it.skip && !it.excluded);
      if (st === RUN_STATUS.IDLE) return "还差：回到「上传」点「开始分析」";
      if (st === RUN_STATUS.RUNNING) return "还差：还有 " + live.filter(it => UNFINISHED.has(it.proc) && !it.waitReason).length + " 篇在处理";
      if (st === RUN_STATUS.STOPPED) return run.autoStop ? "已停止：" + run.autoStop.title + "。改好以后点「继续处理」" : "已停止。点「继续处理」接着做";
      const blocked = live.filter(it => it.proc === PROC.FAIL && !p.canSkip(it.id));
      if (blocked.length) return "还差：" + blocked.length + " 篇失败了，点「重试」，或者「不带它继续」";
      if (p.pendingNew()) return "还有 " + p.pendingNew() + " 篇新增的文献没有处理，点「处理新增的 N 篇」";
      return "勾选的文献都处理完了，可以进入下一步";
    },
    usageReport() {
      const perDoc = {};
      const pt0 = priceTable(), vpt0 = visionPriceTable();
      for (const it of items()) perDoc[it.id] = { name: it.name, ...usageWithCost(usage.perDoc[it.id] || emptyUsage(), pt0, vpt0) };
      const pt = priceTable(), vpt = visionPriceTable();
      const label = pt ? pt.label + (vpt && vpt.label !== pt.label ? "；看图：" + vpt.label : "") : "";
      return { perDoc, total: usageWithCost(usage.total, pt, vpt), prices: pt ? { label } : null, priceText: label || "还没有算" };
    },
    card(id) { return cards[id] || null; },
    cards() { return { ...cards }; },
    item(id) { return run.items[id] || null; },
    items() { return items(); },
    get run() { return run; },
    get concurrency() { return runner.concurrency },
    /* 发出去的请求都返回、没有在处理的篇时结束（停止后等发出去的返回） */
    whenIdle() {
      return runner.whenIdle().then(() => new Promise(resolve => {
        if (active === 0) return resolve();
        const off = p.on(e => { if (e.type === "settled" && active === 0) { off(); resolve(); } });
      }));
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get events() { return events; },
  };
  return p;
}
