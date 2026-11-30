/* 自测用的三个假实现：假 IndexedDB、假 localStorage、假时钟。不引第三方库。 */

/* 等一轮宏任务，让已经排队的微任务都跑完 */
export const flush = () => new Promise(resolve => setImmediate(resolve));

/* ---------- 假 IndexedDB：接口和 store.js 里 openIndexedDb() 返回的一样 ----------
   get(store, key) / getAll(store) / put(store, value) / delete(store, key) / clear(store) / clearAll() / close()
   可以设配额（按 JSON 后的字符数算），可以让下一次 put 抛指定的错误。 */
export function createFakeIdb({ quotaChars = Infinity, keys = {} } = {}) {
  const stores = new Map();
  let used = 0;
  let closed = false;
  let failNext = null;
  const sizeOf = v => JSON.stringify(v)?.length ?? 0;
  const store = name => { if (!stores.has(name)) stores.set(name, new Map()); return stores.get(name); };
  const keyOf = (name, value) => { const k = keys[name]; if (!k) throw new Error("假 IndexedDB 不认识仓库 " + name); return value[k]; };
  const check = () => { if (closed) { const e = new Error("数据库已关闭"); e.name = "InvalidStateError"; throw e; } };
  const quotaError = () => { const e = new Error("配额满了"); e.name = "QuotaExceededError"; return e; };
  const idb = {
    async get(name, key) { check(); const v = store(name).get(key); return v === undefined ? undefined : structuredClone(v); },
    async getAll(name) { check(); return [...store(name).values()].map(v => structuredClone(v)); },
    async put(name, value) {
      check();
      if (failNext) { const e = failNext; failNext = null; throw e; }
      const key = keyOf(name, value);
      const old = store(name).get(key);
      const next = used - (old ? sizeOf(old) : 0) + sizeOf(value);
      if (next > quotaChars) throw quotaError();
      store(name).set(key, structuredClone(value));
      used = next;
    },
    async delete(name, key) { check(); const old = store(name).get(key); if (old) used -= sizeOf(old); store(name).delete(key); },
    async clear(name) { check(); used -= [...store(name).values()].reduce((s, v) => s + sizeOf(v), 0); store(name).clear(); },
    async clearAll() { check(); stores.clear(); used = 0; },
    close() { closed = true; },
    /* 测试用的开关 */
    _failNextPut(e) { failNext = e; },
    _used() { return used; },
    _entries(name) { return [...store(name).entries()]; },
  };
  return idb;
}

/* ---------- 假 localStorage：getItem / setItem / removeItem，同步的，和真的 localStorage 一样 ---------- */
export function createFakeLocalStorage({ quotaChars = Infinity } = {}) {
  const map = new Map();
  let failNext = false;
  const quotaError = () => { const e = new Error("配额满了"); e.name = "QuotaExceededError"; return e; };
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      if (failNext) { failNext = false; throw quotaError(); }
      let total = 0;
      for (const [kk, vv] of map) if (kk !== k) total += vv.length;
      if (total + String(v).length > quotaChars) throw quotaError();
      map.set(k, String(v));
    },
    removeItem: k => { map.delete(k); },
    /* 测试用的开关 */
    _failNextSet() { failNext = true; },
    _map: map,
  };
}

/* ---------- 假时钟：给 runner.js 的 clock 接口 ----------
   now() / setTimer(fn, ms) -> handle / clearTimer(handle) / sleep(ms)
   advance(ms)：把时间往前拨，依次触发到期的定时器（每触发一个就等微任务跑完）；
   runAll()：把剩下的定时器全部触发完。不真等。
   发现没有定时器时先等一轮微任务再判断（任务发出请求、登记定时器要经过几轮微任务）。 */
export function createFakeClock(start = 0) {
  let now = start;
  let seq = 0;
  const timers = [];
  const next = () => { timers.sort((a, b) => a.at - b.at); return timers[0] || null; };
  const clock = {
    now: () => now,
    setTimer(fn, ms) { const id = ++seq; timers.push({ id, at: now + Math.max(0, Number(ms) || 0), fn }); return id; },
    clearTimer(id) { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    sleep: ms => new Promise(resolve => clock.setTimer(resolve, ms)),
    async advance(ms) {
      await flush();
      const target = now + ms;
      for (;;) {
        let t = next();
        if (!t || t.at > target) { await flush(); t = next(); if (!t || t.at > target) break; }
        timers.shift();
        now = t.at;
        t.fn();
        await flush();
      }
      now = target;
      await flush();
    },
    async runAll() {
      for (let guard = 0; ; guard++) {
        if (guard > 100000) throw new Error("假时钟：定时器一直有新的，可能死循环");
        await flush();
        const t = next();
        if (!t) { await flush(); if (!next()) break; continue; }
        timers.shift();
        now = t.at;
        t.fn();
        await flush();
      }
      await flush();
    },
    pending: () => timers.length,
    get time() { return now; },
  };
  return clock;
}
