/* 应用状态和保存（v0.3：会话额外保存导出时间，供原生离开提醒恢复）。
   会话（清单、走到哪一步、测试连接的结果）存 IndexedDB 的 state 仓，键 session；文献文件和每页文字存 docs 仓；
   Key、厂商、模型选择存 localStorage（数据 16）；几个标记存 localStorage；窗口锁存 localStorage。
   存不下时抛 StorageFullError，这里接住，记 S.storageFull，以后不再保存新的东西（04 的 ER26）。 */

import { createStore, openIndexedDb, StorageFullError, LS_KEYS } from "../core/store.js";
import { uid } from "../core/util.js";

export const STEP_NAMES = ["设置", "上传", "处理", "确认", "看缺口", "看选题", "初稿和导出"];
export const READONLY_MSG = "已经有一个窗口在用这批文献，请回到原来的窗口";
export const STORAGE_FULL_MSG = "浏览器存储空间不够，已停止保存新的结果";
export const TAB_LOCK_MS = 6000;          /* 窗口锁超过这个时间没更新，算那个窗口已经不在（只在浏览器用不了 BroadcastChannel 时才靠它） */
export const TAB_PROBE_MS = 800;          /* 新窗口问一声「有没有别的窗口在用这批文献」，等这么久没人应答就不算（04 的 ER43、P14 方案一） */
export const TAB_HEARTBEAT_MS = 2000;     /* 窗口锁每隔多久更新 */
export const HEARTBEAT_MS = 60000;        /* P14 方案一：页面开着的时候每隔一两分钟记一次时间 */
const TAB_CHANNEL = "fgm.tab.v1";         /* 同一个浏览器里各窗口之间问答应答用的频道，名字和窗口锁的 key 一样 */

export function freshState() {
  return {
    id: uid(), step: 1, maxStep: 1, tested: false, testRes: null, files: [],
    started: false, stopped: false, finished: false, usedVendor: "", usedModel: "",
    /* 以下几项不存 */
    readOnly: false, storageFull: false, reloadMsg: false, closed: false, savedAt: 0, exported: true, exportedAt: 0,
  };
}

/* 存到 IndexedDB 的部分：清单里每篇只存摘要，不带「检查中」的（那些还没存过文件，刷新后不算数） */
function snapshot(S) {
  const files = S.files.filter(f => !f.checking).map(f => {
    const { checking, ...rest } = f;
    return rest;
  });
  return {
    id: S.id, step: S.step, maxStep: S.maxStep, tested: S.tested, testRes: S.testRes, files,
    started: S.started, stopped: S.stopped, finished: S.finished, usedVendor: S.usedVendor, usedModel: S.usedModel, exported: S.exported, exportedAt: S.exportedAt,
  };
}

/* 窗口之间的问答（同一个浏览器、同一个来源的窗口才收得到）。
   新窗口看到窗口锁是别的窗口记的，锁本身分不出「那个窗口真的开着」和「上一次崩溃没来得及清」：
   所以不靠锁的新旧，发一个 ping 问一声，TAB_PROBE_MS 毫秒内有人回 pong 就算真的开着；没人应答就当没有 */
function openTabChannel() {
  try { return typeof BroadcastChannel === "function" ? new BroadcastChannel(TAB_CHANNEL) : null; } catch { return null; }
}
function askOtherTabs(ch, myTab, ms) {
  return new Promise(resolve => {
    let timer = null;
    ch.onmessage = ev => { const m = ev.data; if (m && m.t === "pong" && m.id !== myTab) { clearTimeout(timer); resolve(true); } };
    ch.postMessage({ t: "ping", id: myTab });
    timer = setTimeout(() => { resolve(false); }, ms);
  });
}

export async function createState({ mock = false, navType = "navigate" } = {}) {
  const S = freshState();
  let store = null;
  let storageProblem = "";
  let settings = { vendor: "", model: "", key: "" };
  const myTab = uid();
  let saveTimer = null;
  let simulateStorageFull = false;
  let onChange = () => {};
  let reloaded = false;

  try {
    const idb = await openIndexedDb();
    store = createStore({ idb, ls: globalThis.localStorage });
  } catch (e) {
    storageProblem = "浏览器存储打不开（" + (e?.message || e) + "）。清单只能留在内存里，刷新或者关闭以后会丢。";
  }

  if (store) {
    try {
      const r = await store.restoreSession(navType);
      if (r.session) { Object.assign(S, r.session, { id: r.session.id || S.id }); reloaded = r.reloaded; }
      else if (r.cleared) reloaded = false;
    } catch (e) {
      storageProblem = "读取上一次的清单出错（" + (e?.message || e) + "），从空清单开始。";
    }
    try { settings = { vendor: "", model: "", key: "", ...store.settings.get() }; } catch { /* 读不到设置就当空的 */ }
    /* 普通模式下不认模拟接口 */
    if (!mock && settings.vendor === "mock") settings = { ...settings, vendor: "", model: "" };
  }
  S.files = S.files.filter(f => !f.checking);
  const tabCh = store ? openTabChannel() : null;
  if (S.files.length && store) {
    try {
      const lock = store.tab.get();
      if (lock && lock.id !== myTab) {
        /* 锁是别的窗口记的：问一声那个窗口还在不在。浏览器崩溃、被强行结束以后锁还在但没人应答，
           这个窗口就接着用上一次的清单（P14 方案一）；真的开着才只能看（ER43）。
           浏览器用不了 BroadcastChannel 时退回按锁的新旧判断 */
        S.readOnly = tabCh ? await askOtherTabs(tabCh, myTab, TAB_PROBE_MS) : Date.now() - lock.ts < TAB_LOCK_MS;
      }
    } catch { /* 读不到锁就不拦 */ }
  }
  /* 之后替这个窗口应答：有文献、又不是只能看的，它就是「正在用这批文献的那个」 */
  if (tabCh) tabCh.onmessage = ev => {
    const m = ev.data;
    if (m && m.t === "ping" && m.id !== myTab && !S.readOnly && S.files.length) tabCh.postMessage({ t: "pong", id: myTab });
  };
  S.reloadMsg = reloaded;

  const fail = (e, doing) => {
    if (e instanceof StorageFullError || e?.code === "STORAGE_FULL") {
      if (!S.storageFull) { S.storageFull = true; onChange(); }
      return true;
    }
    console.error(doing + "失败：", e);
    return false;
  };

  const ctx = {
    S, myTab, mock, navType, get store() { return store; }, get settings() { return settings; }, storageProblem,
    set onChange(fn) { onChange = fn; },
    get simulateStorageFull() { return simulateStorageFull; },
    set simulateStorageFull(v) { simulateStorageFull = !!v; },
    /* 有改动就保存、重画，并顺手更新窗口锁（这样刚加了文献就开第二个窗口，也能立刻看到锁，不用等下一次心跳） */
    changed() { ctx.save(); onChange(); ctx.tabHeartbeat(); },
    fileById(id) { return S.files.find(f => f.id === id) || null; },
    checkingCount() { return S.files.filter(f => f.checking).length; },
    /* 保存会话（等 300 毫秒，连续改动只写一次）。存储空间不够或者只能看的窗口不写 */
    save() {
      if (!store || S.storageFull || S.readOnly) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = null; ctx.saveNow(); }, 300);
    },
    /* 还有改动没写进本机存储（300 毫秒以内改的）。自测用它在开第二个窗口、刷新之前等一等 */
    savePending() { return !!saveTimer; },
    /* 关页面那一刻：还有没写的就立刻写一次（pagehide 里只能尽量做，不保证写得完） */
    flush() {
      if (!saveTimer) return;
      clearTimeout(saveTimer); saveTimer = null;
      ctx.saveNow();
    },
    async saveNow() {
      if (!store || S.storageFull || S.readOnly) return;
      if (simulateStorageFull) { fail(new StorageFullError(new Error("模拟：存储空间不够")), "保存会话"); return; }
      try { await store.state.set("session", snapshot(S)); }
      catch (e) { fail(e, "保存会话"); }
    },
    /* 保存一篇文献（文件字节、每页文字、读取状态）：存一篇留一篇 */
    async saveDoc(doc) {
      if (!store) return false;
      if (simulateStorageFull) { fail(new StorageFullError(new Error("模拟：存储空间不够")), "保存文献"); return false; }
      try { await store.docs.save(doc); return true; }
      catch (e) { fail(e, "保存文献"); return false; }
    },
    async removeDoc(id) {
      if (!store) return;
      try { await store.docs.remove(id); } catch (e) { fail(e, "删除文献"); }
    },
    async loadDoc(id) {
      if (!store) return null;
      try { return await store.docs.get(id); } catch (e) { fail(e, "读取文献"); return null; }
    },
    async setSettings(patch) {
      settings = { ...settings, ...patch };
      if (!store) return settings;
      if (simulateStorageFull) { fail(new StorageFullError(new Error("模拟：存储空间不够")), "保存设置"); return settings; }
      try { await store.settings.set(patch); }
      catch (e) { fail(e, "保存设置"); }
      return settings;
    },
    /* 窗口锁：这个窗口有文献、又不是只能看的，就每隔两秒记一次自己 */
    tabHeartbeat() {
      if (!store || S.readOnly || !S.files.length) return;
      try { store.tab.setSync(myTab); } catch { /* 锁写不进去不拦着用 */ }
    },
    tabRelease() {
      if (!store) return;
      try { const l = store.tab.get(); if (l && l.id === myTab) store.tab.clearSync(); } catch { /* 忽略 */ }
    },
    /* P14 方案一：页面开着就记时间；关掉页面时记「已关闭」（pagehide 里只能同步写） */
    heartbeat() {
      if (!store) return;
      try { store.flags.setSync({ savedAt: Date.now() }); } catch { /* 忽略 */ }
    },
    markClosed() {
      if (!store) return;
      try { store.flags.setSync({ closed: true }); } catch { /* 忽略 */ }
    },
    /* 测试用：清掉这次的清单和文献，Key 保留 */
    async resetSession() {
      if (!store) { S.files = []; Object.assign(S, freshState(), { readOnly: S.readOnly }); onChange(); return; }
      try { await store.clearOnClose(); } catch (e) { fail(e, "清空"); }
      Object.assign(S, freshState(), { readOnly: S.readOnly });
      onChange();
    },
  };
  return ctx;
}
