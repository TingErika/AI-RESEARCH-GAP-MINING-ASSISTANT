/* 逐篇处理的流程（04 的 TB107、TB108、TB109、TB110、TB118、TB120；P2、P3、P8、P10、P32、P34、P37、P38、P39、P48）。
   这一段只有核心逻辑，没有界面：页面第二段按这里的接口画第 3 屏。

   createPipeline({ model, getDoc, clock?, concurrency?, prices?, store?, ocr? }) 返回 p：
     p.enqueue(list)                 加进要处理的清单（{ id, name, pageCount, status, ocrPages }）。处理中追加的自动接着处理；
                                      处理已结束的记成「新增」，点了 p.processNew() 才处理（P32）
     p.start(settings)               开始（从等待中的篇开始，页数少的先，超过 50 页的排最后，P37）；settings 用来记指纹
     p.stop()                        停止：不再发新的请求，发出去的等它返回、结果照常保存（P3）
     p.resume({ confirm })           继续：从没做完的那一篇接着做。停止后改过 Key 或模型的，confirm 不为真时不继续，返回 needConfirm（P2）
     p.retry(id)                     只重做失败的这一篇（TB110）
     p.skip(id)                      不带这一篇继续（它保持失败，不再计入剩余）
     p.processNew()                  处理新增的 N 篇
     p.canEditSettings()             处理进行中不能改 Key 和模型（P2）；p.noteSettings(settings) 在设置改了以后调一次
     p.progress()                    { total, done, failed, processing, waiting, remaining, etaMs, etaText, concurrency, status, ... }（TB107）
     p.usageReport()                 每篇的用量和累计用量，费用按单价表算（TB107）
     p.card(id) / p.cards()          要点卡片
     p.load()                        页面重新加载以后恢复：处理状态、卡片（重新核对一遍，TB109）、用量
     p.on(fn) / p.events             事件
     p.whenIdle()                    发出去的请求都返回、并且没有在处理的篇时结束

   一次请求交给 runner.js：超时、报错、限流、不合格都自动重新请求最多 3 次（间隔 10、30、60 秒），限流时并发减半（P38、TB120）。
   一篇：取文字 → 分段（一段直接出卡片；多段每段抽要点再逐级汇总，P8）→ 解析并按 P10 判合格 → 每条摘录按 P9 核实 →
        已核实不到 3 条自动重新请求一次，仍不到就标「能用的证据太少」（P39）→ 英文摘录翻译（P48）→ 存卡片 → 已完成。
   时间走 clock（测试注入假时钟），不真等；model 是模拟接口，不发真实网络请求。
   时间戳（startedAt 等）用墙钟 now()，显示和存储用；一篇花了多少时间（busyMs）和预计剩余时间用 clock，测试时假时钟能拨。 */

import { createRunner, createRealClock } from "./runner.js";
import { buildCardRequest, buildSummaryRequest, buildTranslateRequest, segmentPages, textPages, chunkCards, CARD_LIMITS } from "./card-prompt.js";
import { parseCard, parseTranslations, isEnglishQuote } from "./card-parse.js";
import { verifyCard, countVerified, MIN_VERIFIED, TOO_FEW_EVIDENCE } from "./verify.js";
import { failureInfo, failureFromError, FAIL_KINDS } from "./failures.js";
import { emptyUsage, addUsage, usageWithCost, MOCK_PRICES, isPriceTable } from "./pricing.js";
import { READ_STATUS } from "./pdf-text.js";
import { StorageFullError } from "./store.js";
import { formatDuration } from "./util.js";

export const RUN_STATUS = Object.freeze({ IDLE: "idle", RUNNING: "running", STOPPED: "stopped", FINISHED: "finished" });
export const RUN_STATUS_TEXT = Object.freeze({ idle: "还没有开始", running: "处理中", stopped: "已停止", finished: "处理结束" });
/* 一篇的处理状态（04 的 P34 六种）；new 是处理结束以后追加、还没点「处理新增的 N 篇」的，页面上按「等待」显示 */
export const PROC = Object.freeze({ WAIT: "wait", NEW: "new", RUN: "run", OCR: "ocr", DONE: "done", STOPPED: "stopped", FAIL: "fail" });
export const PROC_TEXT = Object.freeze({ wait: "等待", new: "等待", run: "处理中", ocr: "识别中", done: "已完成", stopped: "已停止", fail: "失败" });
export const LOCK_MSG = "处理结束后才能修改";                                      /* P2 */
export const RESUME_CONFIRM_MSG = "剩下的文献将用新的模型处理，费用按新的单价算";    /* P2 */
export const RATE_LIMIT_BANNER = "厂商限制了调用次数，正在自动等待";               /* ER10 */
export const NETWORK_BANNER = "网络断开，网络恢复后自动接着处理";                  /* ER11 */
export const REMINDER = "处理期间不要关闭页面、不要让电脑休眠";                    /* 4.4 */
export const LONG_DOC_PAGES = 50;                                                 /* P37：超过 50 页的排最后 */
const UNFINISHED = new Set([PROC.WAIT, PROC.RUN, PROC.OCR, PROC.STOPPED]);
const LOG_LIMIT = 500;

/* ---------- 纯函数 ---------- */

/* 处理顺序（P37）：页数少的先，超过 50 页的排最后；一样多的按文件名 */
export function sortByPages(items) {
  return [...(items || [])].sort((a, b) => {
    const ra = a.pageCount > LONG_DOC_PAGES ? 1 : 0, rb = b.pageCount > LONG_DOC_PAGES ? 1 : 0;
    if (ra !== rb) return ra - rb;
    if ((a.pageCount || 0) !== (b.pageCount || 0)) return (a.pageCount || 0) - (b.pageCount || 0);
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
}

/* 预计剩余时间：已完成的篇平均每篇花了多少时间 × 剩余篇数 ÷ 同时处理的篇数。还没有完成的篇时估不出来，返回 null */
export function estimateEtaMs({ done, remaining, avgMs, concurrency }) {
  if (!remaining || remaining <= 0) return 0;
  if (!done || !(avgMs > 0)) return null;
  const slots = Math.max(1, Math.min(concurrency || 1, remaining));
  return Math.ceil((remaining * avgMs) / slots);
}

/* 设置的指纹：厂商、模型、Key 合起来算一个不透明的数，只用来判断「改过没有」，不存 Key 本身 */
export function settingsFingerprint(s) {
  const str = (s?.vendor || "") + "\n" + (s?.model || "") + "\n" + (s?.key || "");
  let h = 5381;
  for (const ch of str) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  return h.toString(16);
}

/* 把 createStore() 的实例接成 pipeline 要的 store 适配器（页面用）；测试里可以传自己的 */
export function storeAdapter(store) {
  if (!store) return null;
  return {
    loadRun: () => store.state.get("run"),
    saveRun: v => store.state.set("run", v),
    loadCards: () => store.cards.all(),
    saveCard: (id, c) => store.cards.save(id, c),
    loadUsage: () => store.state.get("usage"),
    saveUsage: v => store.state.set("usage", v),
  };
}

/* 新的一篇在 run.items 里的样子 */
export function newItem(x) {
  return {
    id: x.id, name: x.name || "", pageCount: Number(x.pageCount) || 0, status: x.status || "", reason: x.reason || "",
    ocrPages: Array.isArray(x.ocrPages) ? x.ocrPages.slice() : [],
    proc: PROC.WAIT, attempts: 0, requestAttempts: 0, reqSeq: 0, retries: 0, rerequested: false, segments: 0, fail: null, skip: !!x.skip,
    startedAt: null, finishedAt: null, busyMs: 0, interrupted: false, verifiedCount: null, translationError: "", rerequestError: "",
  };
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
  const ocr = options.ocr && typeof options.ocr.recognize === "function" ? options.ocr : null;
  const limits = { ...CARD_LIMITS, ...(options.limits || {}) };
  /* 单价表：传了就用传的；没传时模拟接口用测试用假单价，真实模式没有厂商就是 null（不显示编造的价格） */
  const prices = isPriceTable(options.prices) ? options.prices : (options.model.provider === "mock" ? MOCK_PRICES : null);
  const store = options.store || null;

  const runner = createRunner({
    concurrency: options.concurrency, clock,
    retryDelaysMs: options.retryDelaysMs, maxRetries: options.maxRetries, timeoutMs: options.timeoutMs,
  });

  const freshRun = () => ({
    version: 1, status: RUN_STATUS.IDLE, order: [], items: {}, startedAt: null, finishedAt: null, stoppedAt: null,
    pauses: [], settingsFingerprint: "", settingsChanged: false, confirmedAt: null, interrupted: false, log: [],
  });
  let run = freshRun();
  const cards = {};                                        /* docId -> 卡片 */
  let usage = { total: emptyUsage(), perDoc: {} };
  const listeners = new Set();
  const events = [];
  let active = 0;                                          /* 正在处理（含等重新请求）的篇数 */
  let banner = "";

  /* ---------- 事件 ---------- */
  function emit(type, data = {}) {
    const e = { ...data, type, at: clock.now() };
    events.push(e);
    run.log.push(e);
    if (run.log.length > LOG_LIMIT) run.log.splice(0, run.log.length - LOG_LIMIT);
    for (const fn of listeners) { try { fn(e); } catch { /* 监听器的错误不影响处理 */ } }
  }
  function setBanner(text) { if (banner === text) return; banner = text; emit("banner", { banner }); }
  runner.on(e => {
    const id = docIdOf(e.id);
    if (e.type === "attempt") { const it = run.items[id]; if (it) it.requestAttempts = (it.requestAttempts || 0) + 1; }
    if (e.type === "retry") {
      (usage.perDoc[id] ||= emptyUsage()).retries++;
      if (e.kind === "rate_limit") setBanner(RATE_LIMIT_BANNER);
    }
    if (e.type === "task-done") setBanner("");
    emit("runner:" + e.type, { docId: id, taskId: e.id, ...e });
  });

  /* ---------- 记账：每次请求的用量从模型返回的内容里取 ---------- */
  const metered = {
    async chat(request) {
      let res;
      try { res = await options.model.chat(request); }
      catch (e) { if (e?.network) setBanner(NETWORK_BANNER); throw e; }
      const id = request?.meta?.docId;
      if (id != null && res?.usage) {
        const add = { inputTokens: res.usage.inputTokens || 0, outputTokens: res.usage.outputTokens || 0, requests: 1, elapsedMs: res.elapsedMs || 0, retries: 0 };
        usage.perDoc[id] = addUsage(usage.perDoc[id] || emptyUsage(), add);
        usage.total = addUsage(usage.total, add);
        emit("usage", { docId: id, phase: request.meta.phase, add });
        await persistUsage();
      }
      return res;
    },
  };

  /* ---------- 持久化 ---------- */
  async function persistRun() { if (store) { try { await store.saveRun(run); } catch (e) { console.error("保存处理状态失败：", e); } } }
  async function persistUsage() { if (store) { try { await store.saveUsage(usage); } catch (e) { console.error("保存用量失败：", e); } } }
  async function persistCard(docId, card) {
    cards[docId] = card;
    if (!store) return;
    try { await store.saveCard(docId, card); emit("card-saved", { docId }); }
    catch (e) { if (isStorageFull(e)) throw e; console.error("保存卡片失败：", e); }
  }

  /* ---------- 一次请求（交给 runner：超时、报错、限流、不合格自动重新请求，P38、P10） ---------- */
  /* 返回解析好的结果；失败抛 TaskError（kind：timeout、error、rate_limit、invalid、bad_key、no_balance） */
  async function requestTask(it, phase, exec, validate, extract) {
    const taskId = it.id + ":" + phase + ":" + (++it.reqSeq);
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
        const fromQuotes = g.flatMap(c => c.items.filter(x => !x.notFound).map(x => ({ quote: x.quote, page: x.page })));
        const p = await chatTask(it, "summary", () => buildSummaryRequest(doc, g, { allowedRefs: refs }), c => parseCard(c, { pageCount: doc.pageCount, allowedRefs: refs, fromQuotes }));
        next.push(p.card);
      }
      level = next;
    }
    return level[0];
  }

  /* ---------- 处理一篇 ---------- */
  function failItem(it, info) {
    it.proc = PROC.FAIL;
    it.fail = { ...info, retries: it.retries };
    if (it.startedAt != null && it.finishedAt == null) it.finishedAt = now();
    emit("fail", { docId: it.id, kind: info.kind, message: info.message });
  }
  const makeCard = (it, doc, segs) => (segs.length === 1 ? requestCard(it, doc, segs[0]) : summarizePath(it, doc, segs));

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
      if (doc.status === READ_STATUS.NEED_OCR) {
        /* 识别要等第 5 步：这里只留接口 ocr.recognize(doc, { signal }) → { pages: [{ page, text }] }（也接受直接给页数组）。
           没有识别接口时按失败处理，说明写清楚 */
        if (!ocr) { finishBusy(); return failItem(it, failureInfo(FAIL_KINDS.NEED_OCR)); }
        it.proc = PROC.OCR; emit("ocr", { docId: it.id });
        const pages = await requestTask(it, "ocr", ({ signal }) => ocr.recognize(doc, { signal }),
          v => (Array.isArray(v?.pages) || Array.isArray(v) ? true : { ok: false, reason: "识别结果里没有页" }),
          v => (Array.isArray(v) ? v : v.pages));
        doc = { ...doc, pages: (doc.pages || []).map(p => pages.find(x => x.page === p.page) || p) };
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
        await persistCard(it.id, card);
      }
      it.proc = PROC.DONE;
      it.fail = null;
      finishBusy();
      emit("done", { docId: it.id, verified: it.verifiedCount, tooFewEvidence: card.tooFewEvidence, segments: it.segments });
    } catch (e) {
      finishBusy();
      failItem(it, toFailure(e, it, "card"));
    }
  }

  /* ---------- 排队和调度 ---------- */
  const items = () => Object.values(run.items);
  function nextWait() {
    const list = sortByPages(items().filter(it => it.proc === PROC.WAIT));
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
      processItem(it).catch(e => failItem(it, failureFromError(e, { attempts: it.attempts }))).finally(() => { active--; emit("settled", { docId: it.id }); settle(); schedule(); });
    }
    settle();
  }
  const hasUnfinished = () => items().some(it => !it.skip && UNFINISHED.has(it.proc));
  function settle() {
    if (active > 0 || runner.inflight > 0 || hasUnfinished()) return;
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
    /* 加进清单。list 里每项 { id, name, pageCount, status, ocrPages } */
    enqueue(list) {
      let added = 0;
      for (const x of list || []) {
        if (!x || x.id == null) continue;
        if (run.items[x.id]) { Object.assign(run.items[x.id], { name: x.name || run.items[x.id].name, pageCount: Number(x.pageCount) || run.items[x.id].pageCount }); continue; }
        const it = newItem(x);
        it.proc = run.status === RUN_STATUS.FINISHED ? PROC.NEW : PROC.WAIT;
        run.items[x.id] = it;
        added++;
      }
      recomputeOrder();
      emit("queued", { added });
      persistRun();
      schedule();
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
      for (const it of items()) if (it.proc === PROC.RUN) { it.proc = PROC.STOPPED; it.interrupted = true; }
      emit("stopped", { done: items().filter(i => i.proc === PROC.DONE).length });
      persistRun();
      settle();
      return { ok: true };
    },
    needsConfirm() { return run.settingsChanged && run.status === RUN_STATUS.STOPPED && hasUnfinished(); },
    /* 继续：从没做完的那一篇接着做。停止后改过 Key 或模型的要先确认（P2） */
    resume({ confirm = false } = {}) {
      if (run.status === RUN_STATUS.RUNNING) return { ok: true };
      if (run.status !== RUN_STATUS.STOPPED) return { ok: false, reason: RUN_STATUS_TEXT[run.status] };
      if (!hasUnfinished()) return { ok: false, reason: "没有没做完的文献" };
      if (p.needsConfirm() && !confirm) return { ok: false, needConfirm: true, message: RESUME_CONFIRM_MSG };
      if (p.needsConfirm() && confirm) { run.settingsChanged = false; run.confirmedAt = now(); emit("confirmed", {}); }
      closePause();
      run.status = RUN_STATUS.RUNNING;
      run.interrupted = false;
      for (const it of items()) if (it.proc === PROC.STOPPED) it.proc = PROC.RUN;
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
      Object.assign(it, { proc: PROC.WAIT, fail: null, interrupted: true, attempts: 0, requestAttempts: 0, rerequested: false, finishedAt: null, busyMs: 0, verifiedCount: null, translationError: "", rerequestError: "" });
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
    /* P32：处理结束以后追加的，点了才处理 */
    processNew() {
      const news = items().filter(it => it.proc === PROC.NEW);
      if (!news.length) return { ok: false, reason: "没有新增的文献" };
      for (const it of news) it.proc = PROC.WAIT;
      if (run.status === RUN_STATUS.FINISHED) { run.status = RUN_STATUS.RUNNING; run.finishedAt = null; }
      emit("process-new", { count: news.length });
      persistRun();
      schedule();
      return { ok: true, count: news.length };
    },
    pendingNew() { return items().filter(it => it.proc === PROC.NEW).length; },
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
      let savedRun = null, savedCards = null, savedUsage = null;
      try { [savedRun, savedCards, savedUsage] = await Promise.all([store.loadRun(), store.loadCards(), store.loadUsage()]); }
      catch (e) { console.error("恢复处理状态失败：", e); return { restored: false, error: String(e?.message || e) }; }
      if (savedUsage?.total) usage = { total: { ...emptyUsage(), ...savedUsage.total }, perDoc: savedUsage.perDoc || {} };
      let reverified = 0;
      for (const [id, c] of Object.entries(savedCards || {})) {
        const doc = await getDoc(id).catch(() => null);
        cards[id] = doc ? verifyCard(c, doc) : { ...c, reverified: false };
        if (doc) reverified++;
      }
      if (savedRun?.items) {
        run = { ...freshRun(), ...savedRun, pauses: [], log: [] };
        run.items = Object.fromEntries(Object.entries(run.items).map(([id, it]) => [id, { ...newItem(it), ...it }]));
        let unfinished = 0;
        for (const it of Object.values(run.items)) {
          if (UNFINISHED.has(it.proc)) { unfinished++; if (it.proc === PROC.RUN || it.proc === PROC.STOPPED) { it.proc = PROC.WAIT; it.interrupted = true; } }
        }
        if (unfinished && run.status !== RUN_STATUS.IDLE) { run.status = RUN_STATUS.STOPPED; run.interrupted = true; pushPause(); }
        else if (!unfinished && run.status !== RUN_STATUS.IDLE) run.status = RUN_STATUS.FINISHED;
        recomputeOrder();
      }
      const unfinished = items().filter(it => UNFINISHED.has(it.proc)).length;
      emit("loaded", { unfinished, reverified });
      return { restored: !!savedRun, unfinished, reverified, needsConfirm: p.needsConfirm(), status: run.status };
    },
    /* 数据 */
    progress() {
      const list = items();
      const counted = list.filter(it => !it.skip);
      const done = counted.filter(it => it.proc === PROC.DONE);
      const processing = counted.filter(it => [PROC.RUN, PROC.OCR, PROC.STOPPED].includes(it.proc)).length;
      const waiting = counted.filter(it => it.proc === PROC.WAIT).length;
      const remaining = processing + waiting;
      const measured = done.filter(it => it.busyMs > 0);
      const avgMs = measured.length ? measured.reduce((s, it) => s + it.busyMs, 0) / measured.length : 0;
      const etaMs = estimateEtaMs({ done: measured.length, remaining, avgMs, concurrency: runner.concurrency });
      return {
        status: run.status, statusText: RUN_STATUS_TEXT[run.status], interrupted: run.interrupted, banner,
        total: counted.length, done: done.length, failed: counted.filter(it => it.proc === PROC.FAIL).length,
        processing, waiting, remaining, pendingNew: p.pendingNew(),
        etaMs, etaText: etaMs == null ? "暂时估不出来" : (etaMs === 0 ? "0 秒" : formatDuration(etaMs / 1000)),
        concurrency: runner.concurrency, inflight: runner.inflight, avgMsPerDoc: Math.round(avgMs),
        needsConfirm: p.needsConfirm(), settingsChanged: run.settingsChanged, canEditSettings: p.canEditSettings().allowed,
        elapsedMs: run.startedAt == null ? 0 : Math.max(0, now() - run.startedAt - pausedWallMs()),
        procText: Object.fromEntries(list.map(it => [it.id, PROC_TEXT[it.proc] || it.proc])),
      };
    },
    usageReport() {
      const perDoc = {};
      for (const it of items()) perDoc[it.id] = { name: it.name, ...usageWithCost(usage.perDoc[it.id] || emptyUsage(), prices) };
      return { perDoc, total: usageWithCost(usage.total, prices), prices: prices ? { label: prices.label } : null, priceText: prices ? prices.label : "还没有算" };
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
