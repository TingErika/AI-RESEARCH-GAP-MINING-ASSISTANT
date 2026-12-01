/* 本机存储（04 的 6.1、P14、P30）。
   IndexedDB 存文献文件内容、每页文字、状态和结果（数据 1 至 14；第 3 步起要点卡片、处理状态、用量也在其中，见 cards 子仓和 state 的键）；
   localStorage 存设置、标签笔记和几个标记（数据 15、16）。
   逻辑和存储的具体实现分开：createStore({ idb, ls }) 的两个参数都可以注入，
   网页里传 openIndexedDb() 和真的 localStorage，测试里传假的。
   写不进去时抛 StorageFullError（P30：「浏览器存储空间不够，已停止保存新的结果」）。 */

/* ---------- 错误 ---------- */

export const STORAGE_FULL = "STORAGE_FULL";
export const STORAGE_ERROR = "STORAGE_ERROR";

export class StorageError extends Error {
  constructor(message, code, cause) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "StorageError";
    this.code = code;
  }
}
/* 浏览器存储空间不够（配额满了） */
export class StorageFullError extends StorageError {
  constructor(cause) {
    super("浏览器存储空间不够，已停止保存新的结果", STORAGE_FULL, cause);
    this.name = "StorageFullError";
  }
}
export function isStorageFullError(e) {
  return !!e && e.code === STORAGE_FULL;
}
function wrapError(e, doing) {
  if (e instanceof StorageError) return e;
  const name = String(e?.name || "");
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") return new StorageFullError(e);
  return new StorageError("存储操作失败（" + doing + "）：" + String(e?.message || e), STORAGE_ERROR, e);
}
async function wrap(fn, doing) {
  try { return await fn(); } catch (e) { throw wrapError(e, doing); }
}

/* ---------- P14 方案一：上一次的页面要不要接着用（纯函数） ----------
   上一次记了「已关闭」、这次是重新打开的：不接着用，返回 null（正文和结果删除，Key、标签和笔记保留）。
   手动刷新，或者不是手动刷新的重新加载：结果保留，返回的对象里 reloadMsg = true，页面提示「页面被重新加载过」。
   navType：浏览器告诉页面的打开方式 "navigate" | "reload" | "back_forward" | "prerender"。 */
export function restoreSession(saved, navType) {
  if (!saved || !saved.files || !saved.files.length) return null;
  if (saved.closed && navType === "navigate") return null;
  return { ...saved, reloadMsg: true, closed: false };
}

/* ---------- IndexedDB 的真实实现 ---------- */

export const DB_NAME = "fgm.v1";
export const DB_VERSION = 1;
export const STORE_DOCS = "docs";     /* 文献：keyPath "id" */
export const STORE_STATE = "state";   /* 其它状态和结果：keyPath "k" */
export const CARD_KEY_PREFIX = "card:";   /* state 仓里要点卡片的键前缀（第 3 步加的，不改数据库版本） */

/* 打开数据库，返回和假实现同样接口的对象：
   get(store, key) / getAll(store) / put(store, value) / delete(store, key) / clear(store) / clearAll() / close()
   写操作在事务完成（oncomplete）以后才算成功。 */
export function openIndexedDb(indexedDB = globalThis.indexedDB, name = DB_NAME, version = DB_VERSION) {
  return new Promise((resolve, reject) => {
    if (!indexedDB) { reject(new StorageError("这个环境没有 IndexedDB", STORAGE_ERROR)); return; }
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DOCS)) db.createObjectStore(STORE_DOCS, { keyPath: "id" });
      if (!db.objectStoreNames.contains(STORE_STATE)) db.createObjectStore(STORE_STATE, { keyPath: "k" });
    };
    req.onerror = () => reject(wrapError(req.error, "打开数据库"));
    req.onblocked = () => reject(new StorageError("数据库被另一个窗口占着，打不开", STORAGE_ERROR));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      /* 每个操作一个事务；读操作在请求成功时取值，所有操作都等事务完成（oncomplete）才返回；
         请求出错会冒到事务上（onerror、onabort），按存储错误包装后抛出。 */
      const run = (store, mode, body) => new Promise((res, rej) => {
        let tx;
        try { tx = db.transaction(store, mode); } catch (e) { rej(wrapError(e, "开始事务")); return; }
        let result;
        const fail = () => rej(wrapError(tx.error || new Error("数据库事务没有完成"), "操作数据库"));
        tx.onabort = fail;
        tx.onerror = fail;
        tx.oncomplete = () => res(result);
        try {
          body(tx.objectStore(store), value => { result = value; });
        } catch (e) { rej(wrapError(e, "执行操作")); }
      });
      const adapter = {
        get: (store, key) => run(store, "readonly", (os, done) => { const r = os.get(key); r.onsuccess = () => done(r.result); }),
        getAll: (store) => run(store, "readonly", (os, done) => { const r = os.getAll(); r.onsuccess = () => done(r.result); }),
        put: (store, value) => run(store, "readwrite", os => { os.put(value); }),
        delete: (store, key) => run(store, "readwrite", os => { os.delete(key); }),
        clear: (store) => run(store, "readwrite", os => { os.clear(); }),
        clearAll: () => new Promise((res, rej) => {
          const tx = db.transaction([STORE_DOCS, STORE_STATE], "readwrite");
          tx.onabort = () => rej(wrapError(tx.error, "清除数据"));
          tx.onerror = () => rej(wrapError(tx.error, "清除数据"));
          tx.oncomplete = () => res();
          try { tx.objectStore(STORE_DOCS).clear(); tx.objectStore(STORE_STATE).clear(); } catch (e) { rej(wrapError(e, "清除数据")); }
        }),
        close: () => db.close(),
      };
      resolve(adapter);
    };
  });
}

/* ---------- 本层的入口 ---------- */

export const LS_KEYS = Object.freeze({
  settings: "fgm.settings.v1",   /* 数据 16：Key 和模型选择（长期保留） */
  marks: "fgm.marks.v1",         /* 数据 15：标签、笔记、「不相关」标记，按文件指纹存（长期保留） */
  flags: "fgm.flags.v1",         /* 几个标记：closed（上一次已关闭）、savedAt（最后一次记的时间）、exported（已导出） */
  tab: "fgm.tab.v1",             /* 同一个浏览器里正在用这批文献的那个窗口的编号和时间（04 的 ER43），离开时清掉 */
});
const DEFAULT_FLAGS = Object.freeze({ closed: false, savedAt: 0, exported: true });
const EMPTY_MARKS = Object.freeze({ tags: [], note: "", irrelevant: false });

export function createStore({ idb, ls = globalThis.localStorage, now = Date.now } = {}) {
  if (!idb) throw new TypeError("createStore 需要注入 idb（openIndexedDb() 或测试里的假实现）");

  /* ---- localStorage 部分 ---- */
  const readJson = (key, fallback, doing) => {
    if (!ls) throw new StorageError("这个环境没有 localStorage", STORAGE_ERROR);
    try {
      const raw = ls.getItem(key);
      if (raw == null) return fallback;
      const v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { throw wrapError(e, doing); }
  };
  const writeJsonSync = (key, value, doing) => {
    try { if (!ls) throw new Error("这个环境没有 localStorage"); ls.setItem(key, JSON.stringify(value)); }
    catch (e) { throw wrapError(e, doing); }
  };
  const writeJson = async (key, value, doing) => {
    await wrap(() => writeJsonSync(key, value, doing), doing);
  };
  const readFlags = () => {
    const v = readJson(LS_KEYS.flags, {}, "读取标记");
    return { ...DEFAULT_FLAGS, ...(v && typeof v === "object" ? v : {}) };
  };

  const store = {
    /* 文献：存一篇留一篇（每处理完一篇就存一篇） */
    docs: {
      async save(doc) {
        if (!doc || doc.id == null) throw new TypeError("保存文献要有 id");
        const rec = { ...doc, updatedAt: now() };
        await wrap(() => idb.put(STORE_DOCS, rec), "保存文献");
        return rec;
      },
      get: id => wrap(() => idb.get(STORE_DOCS, id), "读取文献"),
      list: () => wrap(async () => (await idb.getAll(STORE_DOCS)) || [], "读取文献清单"),
      remove: id => wrap(() => idb.delete(STORE_DOCS, id), "删除文献"),
    },
    /* 其它状态和结果（处理进度、要点卡片之外的汇总、缺口、选题、用量等），按名字存 */
    state: {
      async get(key) {
        const row = await wrap(() => idb.get(STORE_STATE, key), "读取状态");
        return row ? row.v : null;
      },
      async set(key, value) {
        await wrap(() => idb.put(STORE_STATE, { k: key, v: value, updatedAt: now() }), "保存状态");
        return value;
      },
      remove: key => wrap(() => idb.delete(STORE_STATE, key), "删除状态"),
    },
    /* 要点卡片（第 3 步）：一篇一条，存在同一个 state 仓里，键是 "card:" 加文献编号。
       不升数据库版本、不加仓库：第 1 步存下的文献和状态原样不动，旧数据不需要迁移；关闭后清除时随 state 仓一起清掉（数据 1 至 14）。
       all() 读整个 state 仓再按前缀挑，60 篇以内够快 */
    cards: {
      async save(docId, card) {
        if (docId == null) throw new TypeError("保存卡片要有文献编号");
        return store.state.set(CARD_KEY_PREFIX + docId, { ...card, docId, savedAt: now() });
      },
      async get(docId) { return store.state.get(CARD_KEY_PREFIX + docId); },
      async all() {
        const rows = await wrap(async () => (await idb.getAll(STORE_STATE)) || [], "读取卡片");
        const out = {};
        for (const r of rows) if (typeof r?.k === "string" && r.k.startsWith(CARD_KEY_PREFIX)) out[r.k.slice(CARD_KEY_PREFIX.length)] = r.v;
        return out;
      },
      remove: docId => store.state.remove(CARD_KEY_PREFIX + docId),
    },
    /* 数据 16：设置（Key、模型选择），长期保留 */
    settings: {
      get() { const v = readJson(LS_KEYS.settings, {}, "读取设置"); return v && typeof v === "object" ? v : {}; },
      async set(patch) { const next = { ...store.settings.get(), ...patch }; await writeJson(LS_KEYS.settings, next, "保存设置"); return next; },
      async clear() { await wrap(() => ls && ls.removeItem(LS_KEYS.settings), "清除设置"); },
    },
    /* 数据 15：标签、笔记、「不相关」标记，按文件指纹对回文献（P36），长期保留 */
    marks: {
      all() { const v = readJson(LS_KEYS.marks, {}, "读取标签笔记"); return v && typeof v === "object" ? v : {}; },
      get(fingerprint) { return { ...EMPTY_MARKS, ...(store.marks.all()[fingerprint] || {}) }; },
      async set(fingerprint, patch) {
        const all = store.marks.all();
        const next = { ...EMPTY_MARKS, ...(all[fingerprint] || {}), ...patch };
        if (!Array.isArray(next.tags)) next.tags = [];
        if (typeof next.note !== "string") next.note = "";
        next.irrelevant = !!next.irrelevant;
        all[fingerprint] = next;
        await writeJson(LS_KEYS.marks, all, "保存标签笔记");
        return next;
      },
      async remove(fingerprint) {
        const all = store.marks.all();
        delete all[fingerprint];
        await writeJson(LS_KEYS.marks, all, "保存标签笔记");
      },
    },
    /* 几个标记。setSync 给页面关闭那一刻用（pagehide 里只能同步写） */
    flags: {
      get: readFlags,
      async set(patch) { const next = { ...readFlags(), ...patch }; await writeJson(LS_KEYS.flags, next, "保存标记"); return next; },
      setSync(patch) { const next = { ...readFlags(), ...patch }; writeJsonSync(LS_KEYS.flags, next, "保存标记"); return next; },
    },
    /* 窗口锁（04 的 ER43）：正在用这批文献的窗口每隔两秒记一次自己的编号和时间；后开的窗口看到新的记录就只能看。
       不是数据 1 至 16 里的东西，关闭后清除时不动它 */
    tab: {
      get() { const v = readJson(LS_KEYS.tab, null, "读取窗口锁"); return v && typeof v === "object" && v.id ? v : null; },
      setSync(id) { writeJsonSync(LS_KEYS.tab, { id, ts: now() }, "保存窗口锁"); },
      clearSync() { try { if (ls) ls.removeItem(LS_KEYS.tab); } catch (e) { throw wrapError(e, "清除窗口锁"); } },
    },
    /* 关闭后清除：删数据 1 至 14（IndexedDB 里的全部），保留数据 15、16（设置、标签笔记）。
       标记里：已导出恢复为「是」（没有结果了），最后一次记的时间去掉，已关闭恢复为「否」。 */
    async clearOnClose() {
      await wrap(() => idb.clearAll(), "清除上一次的数据");
      const next = { ...readFlags(), closed: false, savedAt: 0, exported: true };
      await writeJson(LS_KEYS.flags, next, "保存标记");
      return next;
    },
    /* 启动时调用：读上一次的状态和「已关闭」标记，按 P14 方案一决定接着用还是清除。
       返回 { session, reloaded, cleared }：session 为 null 表示没有可接着用的。 */
    async restoreSession(navType) {
      const [saved, flags] = await Promise.all([store.state.get("session"), Promise.resolve().then(() => readFlags())]);
      const hadSomething = !!saved || !!flags.closed;
      const restored = restoreSession(saved ? { ...saved, closed: !!flags.closed } : null, navType);
      if (!restored) {
        if (hadSomething) await store.clearOnClose();
        return { session: null, reloaded: false, cleared: hadSomething };
      }
      const { closed, reloadMsg, ...session } = restored;
      await store.flags.set({ closed: false });
      return { session, reloaded: !!reloadMsg, cleared: false };
    },
    close() { return idb.close ? idb.close() : undefined; },
  };
  return store;
}
