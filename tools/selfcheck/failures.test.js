/* 自测：failures.js（单篇失败的类别和中文说明；04 的 TB110、TB118、ER04、ER08 至 ER14、ER26） */
import test from "node:test";
import assert from "node:assert/strict";
import { failureInfo, failureFromError, FAIL_KINDS, NON_RETRYABLE, PROC } from "../../web/app/core/failures.js";
import { ModelError } from "../../web/app/core/model.js";
import { TaskError } from "../../web/app/core/runner.js";

test("每一类失败都有标题、中文说明和处理办法；处理状态用词照 P34", () => {
  for (const k of Object.values(FAIL_KINDS)) {
    const f = failureInfo(k);
    assert.equal(f.kind, k);
    assert.ok(f.title && f.message && f.advice, k);
    assert.equal(typeof f.retryable, "boolean");
    assert.equal(f.message.includes("{"), false, k + " 没有留下占位符");
  }
  assert.deepEqual(Object.values(PROC), ["等待", "处理中", "识别中", "已完成", "已停止", "失败"]);
});

test("说明文字里的 04 原句：ER10 限流、ER12 超时和间隔、ER04 文件损坏和密码、ER08 改 Key 后再试、ER09 充值、ER26 存储不够", () => {
  assert.match(failureInfo(FAIL_KINDS.RATE_LIMIT).message, /厂商限制了调用次数，正在自动等待/);
  assert.match(failureInfo(FAIL_KINDS.TIMEOUT).message, /超过 180 秒没有返回，按超时处理/);
  assert.match(failureInfo(FAIL_KINDS.TIMEOUT).message, /最多 3 次|3 次（间隔 10、30、60 秒）/);
  assert.equal(failureInfo(FAIL_KINDS.BROKEN).message, "文件不完整，或者不是有效的 PDF，打不开，做不了要点卡片。");
  assert.match(failureInfo(FAIL_KINDS.BROKEN).advice, /重试.*取消勾选，或者不带它继续，其它文献不受影响/);
  assert.equal(failureInfo(FAIL_KINDS.PASSWORD).message, "这篇 PDF 设了打开密码，读不出文字，做不了要点卡片。");
  assert.match(failureInfo(FAIL_KINDS.BAD_KEY).message, /^Key 无效。/);
  assert.equal(failureInfo(FAIL_KINDS.BAD_KEY).advice, "改 Key 后再试。");
  /* v0.2：出现第一篇 Key 无效就整批自动停下，说明里写明已自动停止、改好以后点「继续处理」（主会话 2026-12-01 代定） */
  assert.match(failureInfo(FAIL_KINDS.BAD_KEY).message, /处理已自动停止.*继续处理/, "整批自动停下：说明里写明已自动停止、改好以后继续");
  assert.match(failureInfo(FAIL_KINDS.NO_BALANCE).message, /余额不足.*处理已自动停止/);
  assert.match(failureInfo(FAIL_KINDS.NO_BALANCE).advice, /充值.*继续处理/);
  assert.match(failureInfo(FAIL_KINDS.STORAGE_FULL).message, /^浏览器存储空间不够，已停止保存新的结果/);
  assert.match(failureInfo(FAIL_KINDS.STORAGE_FULL).advice, /先导出已有的结果，清理空间后重试/);
  assert.match(failureInfo(FAIL_KINDS.NETWORK).message, /网络断开/);
  assert.match(failureInfo(FAIL_KINDS.NETWORK).advice, /网络恢复|连上以后/);
  assert.match(failureInfo(FAIL_KINDS.INVALID, { reason: "该用中文的地方不是简体中文" }).message, /模型返回的内容不合格：该用中文的地方不是简体中文。自动重新请求 3 次仍不合格。/);
  assert.match(failureInfo(FAIL_KINDS.INVALID, { reason: "汇总时引用了不存在的摘录", phase: "summary" }).message, /^分段汇总的结果不合格：汇总时引用了不存在的摘录/, "ER47");
});

test("Key 无效、余额不足不重新请求（retryable 为 false），其余可以重试", () => {
  assert.deepEqual([...NON_RETRYABLE].sort(), ["bad_key", "no_balance"]);
  assert.equal(failureInfo(FAIL_KINDS.BAD_KEY).retryable, false);
  assert.equal(failureInfo(FAIL_KINDS.NO_BALANCE).retryable, false);
  assert.equal(failureInfo(FAIL_KINDS.TIMEOUT).retryable, true);
  assert.equal(failureInfo(FAIL_KINDS.BROKEN).retryable, true);
});

test("从接口或调度器的错误换失败类别：超时、限流、Key 无效（401、403）、余额不足（402）、网络断开、不合格（带原因）、其它报错", () => {
  assert.equal(failureFromError(new ModelError("timeout")).kind, FAIL_KINDS.TIMEOUT);
  assert.equal(failureFromError(new ModelError("rate_limit", { status: 429 })).kind, FAIL_KINDS.RATE_LIMIT);
  assert.equal(failureFromError(new ModelError("bad_key", { status: 401 })).kind, FAIL_KINDS.BAD_KEY);
  assert.equal(failureFromError(new ModelError("error", { status: 403 })).kind, FAIL_KINDS.BAD_KEY);
  assert.equal(failureFromError(new ModelError("no_balance", { status: 402 })).kind, FAIL_KINDS.NO_BALANCE);
  assert.equal(failureFromError(new ModelError("error", { network: true })).kind, FAIL_KINDS.NETWORK);
  const inv = failureFromError(new TaskError("invalid", { reason: "页码超出这篇文献的页数" }), { phase: "card", attempts: 4 });
  assert.equal(inv.kind, FAIL_KINDS.INVALID);
  assert.match(inv.message, /页码超出这篇文献的页数/);
  assert.equal(inv.attempts, 4);
  assert.equal(failureFromError(new ModelError("error", { status: 500 })).kind, FAIL_KINDS.ERROR);
  assert.equal(failureFromError(new Error("随便什么")).kind, FAIL_KINDS.ERROR);
  assert.equal(failureFromError(Object.assign(new Error("拒答"), { kind: "refuse" })).kind, FAIL_KINDS.INVALID);
  assert.equal(failureFromError({ kind: "timeout" }).kind, FAIL_KINDS.TIMEOUT, "普通对象也行");
});
