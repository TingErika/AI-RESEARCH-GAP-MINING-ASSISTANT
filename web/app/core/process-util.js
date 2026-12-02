/* 逐篇处理的纯函数和用词常量（从 process.js 拆出来的，process.js 再转出去，调用方不用改）。
   这一段没有流程，只有：状态用词、几句页面原句、排序、预计剩余时间、设置指纹、存储适配器、新建一条记录。
   04 的依据：P2（LOCK_MSG、RESUME_CONFIRM_MSG）、P3（停止继续）、P34（处理状态六种）、P37（页数少的先）、ER10、ER11（页面顶部的原句）。 */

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
/* 需识别的篇在识别功能做好以前的处理状态：「等待」加这一句原因（P34「能带原因的，后面都带一句原因」；主会话 2026-12-01 代定） */
export const OCR_WAIT_REASON = "需要识别，识别功能做好以后再处理";
/* 还没做完的处理状态 */
export const UNFINISHED = new Set([PROC.WAIT, PROC.RUN, PROC.OCR, PROC.STOPPED]);

/* 这一篇是不是「在等待但不派给它」：需识别的篇在识别功能做好以前、被取消勾选的篇 */
export function isBlocked(it) { return !!(it && (it.waitReason || it.excluded)); }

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
    /* 第二段加的：等待的原因（需识别的篇）、是不是需识别的篇、有没有被取消勾选（纳入情况「已剔除」，P34） */
    waitReason: x.waitReason || "", needsOcr: !!x.needsOcr, excluded: !!x.excluded,
  };
}
