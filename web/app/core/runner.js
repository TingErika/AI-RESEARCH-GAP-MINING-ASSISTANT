/* 调度器骨架（04 的 P3、P10、P38；TB120 里现在能做的部分）。
   一个队列，同时最多处理几件；可以停止和继续；单次请求超时；自动重新请求；遇到限流自动降低同时处理的数量。
   时间走 clock，测试时注入假的时钟，不用真等。

   用法：
     const runner = createRunner({ concurrency: 3, clock });
     const p = runner.add({ id, run: async ({ signal }) => 结果, validate: 结果 => true 或 { ok, reason }, kind: "draft" });
     await runner.whenIdle();      等队列做完（停止后等发出去的请求都返回）
     runner.stop(); runner.resume(); runner.state();
   事件（runner.on(fn) 订阅，也记在 runner.events 里）：
     request（真的发出了一次请求）、attempt（第几次尝试）、retry（等一会儿再试）、rate-limit（降了并发）、
     task-done、task-failed、stopped、resumed。

   规则（P38 的数字先按 PRD 的做，开发实测后可以调）：
   - 普通请求 180 秒超时；写初稿（kind: "draft"）600 秒。
   - 超时、报错、限流、内容不合格：自动重新请求，最多 3 次，间隔依次 10、30、60 秒；仍不行按这一件失败处理。
   - 遇到限流（错误的 kind 是 "rate_limit"）：同时处理的上限减半（最少 1），等一会儿再试，不要使用者手动重试。
   - 停止：不再发新的请求（队列里的和等重新请求的都停下），已经发出的等它返回，结果照常保存。
   - 继续：从没做完的那一件接着做。 */

export const LIMITS = Object.freeze({
  concurrency: 3,
  timeoutMs: 180 * 1000,
  draftTimeoutMs: 600 * 1000,
  retryDelaysMs: Object.freeze([10 * 1000, 30 * 1000, 60 * 1000]),
  maxRetries: 3,
});

/* 这些 kinds 会自动重新请求；错误对象上 retryable === false 的不重试 */
const RETRYABLE_KINDS = new Set(["timeout", "error", "rate_limit", "invalid"]);

export class TaskError extends Error {
  constructor(kind, info = {}) {
    super(info.message || kind, info.cause !== undefined ? { cause: info.cause } : undefined);
    this.name = "TaskError";
    this.kind = kind;
    this.reason = info.reason || null;
    this.retryable = info.retryable !== false;
  }
}

/* 真实的时钟 */
export function createRealClock() {
  return {
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: handle => clearTimeout(handle),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  };
}

export function createRunner(options = {}) {
  const clock = options.clock || createRealClock();
  const limits = Object.freeze({
    concurrency: Math.max(1, Math.floor(options.concurrency ?? LIMITS.concurrency)),
    timeoutMs: options.timeoutMs ?? LIMITS.timeoutMs,
    draftTimeoutMs: options.draftTimeoutMs ?? LIMITS.draftTimeoutMs,
    retryDelaysMs: Array.isArray(options.retryDelaysMs) && options.retryDelaysMs.length ? options.retryDelaysMs.slice() : LIMITS.retryDelaysMs,
    maxRetries: options.maxRetries ?? LIMITS.maxRetries,
  });

  const listeners = new Set();
  const events = [];
  let stopped = false;
  let concurrency = limits.concurrency;
  const queue = [];
  const active = new Map();      /* id -> task：正在处理的（含等重新请求的） */
  let inflight = 0;              /* 已经发出去、还没返回的请求数 */
  const results = new Map();     /* id -> { ok, result 或 error, attempts } */
  const finishers = new Map();   /* id -> resolve */
  const resumeWaiters = new Set();
  const idleWaiters = new Set();
  let seq = 0;
  let startedAt = null;

  const emit = ev => {
    const e = { ...ev, at: clock.now() };
    events.push(e);
    for (const fn of listeners) { try { fn(e); } catch { /* 监听器的错误不影响调度 */ } }
  };

  /* 「都停下来」= 没有发出去还没返回的请求，并且队列空了或者已经停止（等重新请求的不算发出去的） */
  function settleIdle() {
    const idle = inflight === 0 && (queue.length === 0 || stopped);
    if (!idle) return;
    const ws = [...idleWaiters];
    idleWaiters.clear();
    for (const w of ws) w();
  }

  function waitWhileStopped() {
    if (!stopped) return Promise.resolve();
    return new Promise(resolve => resumeWaiters.add(resolve));
  }

  function pump() {
    if (stopped) return;
    while (active.size < concurrency && queue.length) {
      const task = queue.shift();
      active.set(task.id, task);
      process(task).finally(() => { active.delete(task.id); pump(); settleIdle(); });
    }
    settleIdle();
  }

  function finish(task, outcome) {
    results.set(task.id, outcome);
    emit(outcome.ok ? { type: "task-done", id: task.id, attempts: outcome.attempts } :
      { type: "task-failed", id: task.id, attempts: outcome.attempts, kind: outcome.error?.kind || "error", message: outcome.error?.message });
    const f = finishers.get(task.id);
    if (f) { finishers.delete(task.id); f(outcome); }
  }

  /* 一次请求，带超时 */
  async function attempt(task, timeoutMs) {
    const ac = new AbortController();
    let handle = null;
    const timeout = new Promise((_, reject) => {
      handle = clock.setTimer(() => { ac.abort(); reject(new TaskError("timeout", { message: "超过 " + Math.round(timeoutMs / 1000) + " 秒没有返回" })); }, timeoutMs);
    });
    inflight++;
    emit({ type: "request", id: task.id });
    try {
      return await Promise.race([Promise.resolve().then(() => task.run({ signal: ac.signal })), timeout]);
    } finally {
      inflight--;
      clock.clearTimer(handle);
    }
  }

  function normalizeError(e) {
    if (e instanceof TaskError || e?.name === "ModelError") return e;
    return new TaskError("error", { message: String(e?.message || e), cause: e, retryable: e?.retryable !== false });
  }

  async function process(task) {
    const timeoutMs = task.kind === "draft" ? limits.draftTimeoutMs : limits.timeoutMs;
    const delays = limits.retryDelaysMs;
    let attempts = 0;
    for (;;) {
      await waitWhileStopped();
      attempts++;
      emit({ type: "attempt", id: task.id, attempt: attempts });
      let ok = false, value, error = null;
      try {
        value = await attempt(task, timeoutMs);
        ok = true;
      } catch (e) {
        error = normalizeError(e);
      }
      if (ok && typeof task.validate === "function") {
        let v;
        try { v = task.validate(value); } catch (e) { v = { ok: false, reason: String(e?.message || e) }; }
        if (v !== true && !(v && v.ok === true)) {
          ok = false;
          error = new TaskError("invalid", { message: "模型返回的内容不合格：" + (v?.reason || "未说明原因"), reason: v?.reason || null });
        }
      }
      if (ok) { finish(task, { ok: true, result: value, attempts }); return; }
      if (error.kind === "rate_limit") {
        concurrency = Math.max(1, Math.floor(concurrency / 2));
        emit({ type: "rate-limit", id: task.id, attempt: attempts, concurrency });
      }
      const retryable = error.retryable !== false && RETRYABLE_KINDS.has(error.kind);
      if (!retryable || attempts > limits.maxRetries) { finish(task, { ok: false, error, attempts }); return; }
      const delayMs = delays[Math.min(attempts - 1, delays.length - 1)];
      emit({ type: "retry", id: task.id, attempt: attempts, delayMs, kind: error.kind });
      await clock.sleep(delayMs);
      /* 等重新请求的时候按了停止：等继续以后再发 */
      await waitWhileStopped();
    }
  }

  const runner = {
    limits,
    /* 加一件。返回它的结果的 Promise（停止时不会结束，继续并做完才结束） */
    add(task) {
      if (typeof task?.run !== "function") throw new TypeError("任务要有 run 函数");
      const t = { ...task, id: task.id ?? "t" + (++seq) };
      if (results.has(t.id) || active.has(t.id) || queue.some(q => q.id === t.id)) throw new Error("任务编号重复：" + t.id);
      if (startedAt === null) startedAt = clock.now();
      return new Promise(resolve => {
        finishers.set(t.id, resolve);
        queue.push(t);
        pump();
      });
    },
    /* 不再发新的请求；已经发出的等它返回 */
    stop() {
      if (stopped) return;
      stopped = true;
      emit({ type: "stopped" });
      settleIdle();
    },
    /* 从没做完的那一件接着做 */
    resume() {
      if (!stopped) return;
      stopped = false;
      emit({ type: "resumed" });
      const ws = [...resumeWaiters];
      resumeWaiters.clear();
      for (const w of ws) w();
      pump();
    },
    /* 队列做完（或者停止以后发出去的请求都返回了）时结束 */
    whenIdle() {
      const idle = inflight === 0 && (queue.length === 0 || stopped);
      if (idle) return Promise.resolve();
      return new Promise(resolve => idleWaiters.add(resolve));
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get events() { return events; },
    get concurrency() { return concurrency; },
    get stopped() { return stopped; },
    get inflight() { return inflight; },
    state() {
      return {
        stopped,
        running: inflight > 0,
        active: active.size,
        inflight,
        queued: queue.length,
        concurrency,
        initialConcurrency: limits.concurrency,
        done: [...results.values()].filter(r => r.ok).length,
        failed: [...results.entries()].filter(([, r]) => !r.ok).map(([id, r]) => ({ id, kind: r.error?.kind || "error", attempts: r.attempts, message: r.error?.message })),
        elapsedMs: startedAt === null ? 0 : clock.now() - startedAt,
      };
    },
    /* 测试和调试用：取出某一件的结果 */
    result(id) { return results.get(id) || null; },
  };
  return runner;
}
