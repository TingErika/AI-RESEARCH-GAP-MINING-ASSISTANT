/* 单篇失败的类别和中文说明（v0.3；04 的 TB110、TB118、TB201、ER04、ER08 至 ER15、ER26、ER47、ER48）。
   纯函数。说明文字用 04 第 5 节的原句；04 只写了要点没给原句的，按原意写成一句话。
   每一类：{ kind, title（一句话）, message（中文说明）, advice（处理办法）, retryable（重试有没有意义） }
   第二段（主会话 2026-12-01 代定）：Key 无效、余额不足出现第一篇时整批自动停下，说明文字改成「处理已自动停止…改好以后再点继续处理」；
   需识别的篇不再按失败处理（处理状态「等待」加原因，见 process-util.js 的 OCR_WAIT_REASON），NEED_OCR 这一类留着给第 5 步的识别用。 */

import { PROBLEM_TEXT } from "./pdf-text.js";

export const FAIL_KINDS = Object.freeze({
  TIMEOUT: "timeout",          /* ER12：超过 180 秒没有返回，重新请求 3 次仍不行 */
  ERROR: "error",              /* ER12：接口报错 */
  NETWORK: "network",          /* ER11：网络断开 */
  RATE_LIMIT: "rate_limit",    /* ER10：调用次数超限（厂商限流），降并发、重新请求 3 次仍不行 */
  INVALID: "invalid",          /* ER13、ER47：返回的内容不合格，重新请求 3 次仍不合格 */
  BAD_KEY: "bad_key",          /* ER08：Key 无效 */
  NO_BALANCE: "no_balance",    /* ER09：Key 余额不足 */
  BROKEN: "broken",            /* ER04：文件损坏 */
  PASSWORD: "password",        /* ER04：带密码 */
  NEED_OCR: "need_ocr",        /* 仅旧调用方：没有接识别接口 */
  OCR_FAILED: "ocr_failed",    /* ER15：失败页超过 20%，或可用页不到 5 页 */
  NO_TEXT: "no_text",          /* 读不出文字，没有可发给模型的内容 */
  STORAGE_FULL: "storage_full",/* ER26：浏览器存储空间不够 */
  NO_DOC: "no_doc",            /* 这一篇的文字没有存下来 */
});

const ADVICE_RETRY = "可以「重试」；重试仍失败，可以不带它继续，其它文献不受影响。";

const TEXT = Object.freeze({
  [FAIL_KINDS.TIMEOUT]: {
    title: "模型响应太慢",
    message: "超过 180 秒没有返回，按超时处理。自动重新请求 3 次（间隔 10、30、60 秒）仍不行。",
    advice: ADVICE_RETRY,
  },
  [FAIL_KINDS.ERROR]: {
    title: "接口报错",
    message: "模型接口报错。自动重新请求 3 次（间隔 10、30、60 秒）仍不行。",
    advice: "稍等一会儿再点「重试」；重试仍失败，可以不带它继续，其它文献不受影响。",
  },
  [FAIL_KINDS.NETWORK]: {
    title: "网络断开",
    message: "网络断开。自动重新请求 3 次仍不通，网络恢复后才能接着处理。",
    advice: "检查网络，连上以后点「重试」；也可以不带它继续，其它文献不受影响。已完成的文献都在。",
  },
  [FAIL_KINDS.RATE_LIMIT]: {
    title: "调用次数超限",
    message: "厂商限制了调用次数，正在自动等待。已自动降低同时处理的篇数，重新请求 3 次仍不行。",
    advice: "不用手动重新请求；等几分钟再点「重试」，或者不带它继续，其它文献不受影响。已完成的文献都在。",
  },
  [FAIL_KINDS.INVALID]: {
    title: "模型返回的内容不合格",
    message: "模型返回的内容不合格：{reason}。自动重新请求 3 次仍不合格。",
    advice: ADVICE_RETRY,
  },
  [FAIL_KINDS.BAD_KEY]: {
    title: "Key 无效",
    message: "Key 无效。处理已自动停止，不再发新的请求；已完成的文献都在。请回到设置检查 Key（是不是复制完整了、有没有多出空格），改好以后再点「继续处理」。",
    advice: "改 Key 后再试。",
  },
  [FAIL_KINDS.NO_BALANCE]: {
    title: "Key 余额不足",
    message: "Key 的余额不足。处理已自动停止，不再发新的请求；已完成的文献都在。",
    advice: "请到厂商的充值页充值，充完再点「继续处理」。",
  },
  [FAIL_KINDS.BROKEN]: {
    title: "文件损坏",
    message: PROBLEM_TEXT.broken + "，做不了要点卡片。",
    advice: "可以「重试」；仍失败可以取消勾选，或者不带它继续，其它文献不受影响。",
  },
  [FAIL_KINDS.PASSWORD]: {
    title: "带密码",
    message: PROBLEM_TEXT.password + "，做不了要点卡片。",
    advice: "回到「上传」给这一篇填密码再「重试」；或者取消勾选，或者不带它继续，其它文献不受影响。",
  },
  [FAIL_KINDS.NEED_OCR]: {
    title: "需要识别",
    message: "这篇文献要先识别成文字才能整理要点，识别功能还没有做好。",
    advice: "可以不带它继续，其它文献不受影响。",
  },
  [FAIL_KINDS.OCR_FAILED]: {
    title: "识别结果不够用",
    message: "这篇文献的识别结果没有达到整篇处理的下限：{reason}。已识别和空白页都保留。",
    advice: "点「重试」只重新识别失败或缺失的页；重试仍失败，可以不带它继续，其它文献不受影响。",
  },
  [FAIL_KINDS.NO_TEXT]: {
    title: "没有可读的文字",
    message: "这篇文献读不出可以交给模型的文字，做不了要点卡片。",
    advice: "可以不带它继续，其它文献不受影响。",
  },
  [FAIL_KINDS.STORAGE_FULL]: {
    title: "存储空间不够",
    message: "浏览器存储空间不够，已停止保存新的结果。这一篇的结果没有存下来。",
    advice: "先导出已有的结果，清理空间后重试。已经保存的都在。",
  },
  [FAIL_KINDS.NO_DOC]: {
    title: "找不到这篇的文字",
    message: "这一篇读出的文字没有存下来（可能已经被清除），做不了要点卡片。",
    advice: "回到「上传」重新加入这一篇；或者不带它继续，其它文献不受影响。",
  },
});

/* 不重新请求就按失败处理的类别（重试也没用：要先改 Key 或充值） */
export const NON_RETRYABLE = new Set([FAIL_KINDS.BAD_KEY, FAIL_KINDS.NO_BALANCE]);
/* 「重试」也未必有用的类别：要么是这篇文献本身的问题（损坏、密码、没有文字），要么是还没做的功能（识别）。
   前三种按 ER04 仍可以先重试一次；后面三种重试没有意义，直接可以不带它继续 */
const POINTLESS_RETRY = new Set([FAIL_KINDS.BAD_KEY, FAIL_KINDS.NO_BALANCE, FAIL_KINDS.NEED_OCR, FAIL_KINDS.NO_TEXT, FAIL_KINDS.NO_DOC]);

/* 把调度器或模型接口的错误（TaskError、ModelError，或普通 Error）换成失败类别。
   info.reason：不合格的具体原因（invalid 时用） */
export function failureFromError(e, extra = {}) {
  const kind = String(e?.kind || "");
  if (kind === "timeout") return failureInfo(FAIL_KINDS.TIMEOUT, extra);
  if (kind === "rate_limit") return failureInfo(FAIL_KINDS.RATE_LIMIT, extra);
  if (kind === "bad_key" || e?.status === 401 || e?.status === 403) return failureInfo(FAIL_KINDS.BAD_KEY, extra);
  if (kind === "no_balance" || e?.status === 402) return failureInfo(FAIL_KINDS.NO_BALANCE, extra);
  if (kind === FAIL_KINDS.OCR_FAILED) return failureInfo(FAIL_KINDS.OCR_FAILED, { ...extra, reason: e?.reason || e?.message || "识别页不足" });
  if (kind === "invalid" || kind === "refuse" || kind === "empty") return failureInfo(FAIL_KINDS.INVALID, { ...extra, reason: e?.reason || e?.message || "格式读不出来" });
  if (kind === "network" || e?.network === true) return failureInfo(FAIL_KINDS.NETWORK, extra);
  return failureInfo(FAIL_KINDS.ERROR, extra);
}

/* 失败的说明。返回 { kind, title, message, advice, retryable, phase, attempts }；message 里的 {reason} 换成具体原因 */
export function failureInfo(kind, { reason = "", phase = "", attempts = 0 } = {}) {
  const t = TEXT[kind] || { title: "处理失败", message: "处理失败。", advice: ADVICE_RETRY };
  let message = t.message.replace("{reason}", reason || "格式读不出来");
  if (phase === "summary" && kind === FAIL_KINDS.INVALID) message = "分段汇总的结果不合格：" + (reason || "格式读不出来") + "。自动重新请求 3 次仍不合格。";
  return { kind, title: t.title, message, advice: t.advice, retryable: !POINTLESS_RETRY.has(kind), phase, attempts };
}

/* 04 的 P34 处理状态用词 */
export const PROC = Object.freeze({
  WAIT: "等待", RUN: "处理中", OCR: "识别中", DONE: "已完成", STOPPED: "已停止", FAIL: "失败",
});
