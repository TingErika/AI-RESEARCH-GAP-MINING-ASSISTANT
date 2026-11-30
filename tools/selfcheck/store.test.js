/* 自测：store.js（本机存储的逻辑；用假的 IndexedDB 和假的 localStorage，不引第三方库） */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createStore, restoreSession, StorageError, StorageFullError, isStorageFullError,
  STORAGE_FULL, STORAGE_ERROR, STORE_DOCS, STORE_STATE, LS_KEYS,
} from "../../web/app/core/store.js";
import { createFakeIdb, createFakeLocalStorage } from "./helpers.js";

const quotaError = () => { const e = new Error("配额满了"); e.name = "QuotaExceededError"; return e; };

/* ---------- restoreSession 纯函数（P14 方案一） ---------- */

test("restoreSession：上一次记了已关闭、这次是重新打开，返回 null（不接着用）", () => {
  assert.equal(restoreSession({ files: [{}], closed: true }, "navigate"), null);
  /* 只有 navigate 算重新打开；按「后退」回到页面、预渲染都不算关闭（和原型的做法一致） */
  assert.ok(restoreSession({ files: [{}], closed: true }, "back_forward"));
  assert.ok(restoreSession({ files: [{}], closed: true }, "prerender"));
});

test("restoreSession：刷新（手动或不手动）一律算刷新，结果保留，带「页面被重新加载过」的标记", () => {
  const saved = { files: [{ id: "a" }], step: 3, closed: true };
  const r = restoreSession(saved, "reload");
  assert.ok(r);
  assert.equal(r.reloadMsg, true);
  assert.equal(r.closed, false);
  assert.equal(r.step, 3);
  assert.deepEqual(r.files, [{ id: "a" }]);
  /* 上一次没记已关闭，这次重新打开（比如崩溃后恢复），也接着用并提示 */
  const r2 = restoreSession({ files: [{}], closed: false }, "navigate");
  assert.ok(r2);
  assert.equal(r2.reloadMsg, true);
});

test("restoreSession：没有上一次的状态、或者清单是空的，返回 null", () => {
  assert.equal(restoreSession(null, "reload"), null);
  assert.equal(restoreSession(undefined, "navigate"), null);
  assert.equal(restoreSession({}, "reload"), null);
  assert.equal(restoreSession({ files: [] }, "reload"), null);
  assert.equal(restoreSession({ files: [] }, "navigate"), null);
});

test("restoreSession 是纯函数：不改传进去的对象", () => {
  const saved = { files: [{}], closed: true, reloadMsg: false };
  const r = restoreSession(saved, "reload");
  assert.equal(saved.closed, true);
  assert.equal(saved.reloadMsg, false);
  assert.notEqual(r, saved);
});

/* ---------- createStore ---------- */

function makeStore(opts = {}) {
  const idb = createFakeIdb({ keys: { [STORE_DOCS]: "id", [STORE_STATE]: "k" }, ...opts.idb });
  const ls = createFakeLocalStorage(opts.ls);
  let t = 1_000_000;
  const store = createStore({ idb, ls, now: () => (t += 1000) });
  return { store, idb, ls, tick: () => t };
}

test("文献：存一篇留一篇，同一个 id 再存是覆盖，updatedAt 用注入的时间", async () => {
  const { store, idb, tick } = makeStore();
  const a = await store.docs.save({ id: "a", name: "a.pdf", status: "能读出文字", pages: [{ page: 1, text: "x" }] });
  assert.equal(a.updatedAt, tick());   /* now() 每调用一次加 1000；save 调了一次 */
  await store.docs.save({ id: "b", name: "b.pdf" });
  await store.docs.save({ id: "a", name: "a.pdf", status: "需识别" });
  const list = await store.docs.list();
  assert.equal(list.length, 2);
  assert.equal((await store.docs.get("a")).status, "需识别");
  assert.equal(idb._entries(STORE_DOCS).length, 2);
  await store.docs.remove("b");
  assert.equal((await store.docs.list()).length, 1);
  assert.equal(await store.docs.get("b"), undefined);
  await assert.rejects(store.docs.save({ name: "没有 id" }), TypeError);
});

test("状态：按键存取，读出来是存的值本身", async () => {
  const { store } = makeStore();
  assert.equal(await store.state.get("session"), null);
  await store.state.set("session", { files: [1, 2], step: 2 });
  assert.deepEqual(await store.state.get("session"), { files: [1, 2], step: 2 });
  await store.state.remove("session");
  assert.equal(await store.state.get("session"), null);
});

test("设置（数据 16）：合并着存", async () => {
  const { store, ls } = makeStore();
  assert.deepEqual(store.settings.get(), {});
  await store.settings.set({ vendor: "mock", model: "m1" });
  await store.settings.set({ model: "m2" });
  assert.deepEqual(store.settings.get(), { vendor: "mock", model: "m2" });
  assert.ok(ls._map.has(LS_KEYS.settings));
  await store.settings.clear();
  assert.deepEqual(store.settings.get(), {});
});

test("标签笔记和「不相关」标记（数据 15）：按文件指纹存，默认值齐全", async () => {
  const { store } = makeStore();
  const fp = "abc";
  assert.deepEqual(store.marks.get(fp), { tags: [], note: "", irrelevant: false });
  await store.marks.set(fp, { tags: ["机器人"], note: "很有用" });
  assert.deepEqual(store.marks.get(fp), { tags: ["机器人"], note: "很有用", irrelevant: false });
  await store.marks.set(fp, { irrelevant: true });
  assert.deepEqual(store.marks.get(fp), { tags: ["机器人"], note: "很有用", irrelevant: true });
  assert.deepEqual(store.marks.all()[fp].tags, ["机器人"]);
  /* 另一个指纹互不影响 */
  assert.equal(store.marks.get("other").irrelevant, false);
  await store.marks.remove(fp);
  assert.equal(store.marks.all()[fp], undefined);
});

test("几个标记：closed、savedAt、exported", async () => {
  const { store } = makeStore();
  assert.deepEqual(store.flags.get(), { closed: false, savedAt: 0, exported: true });
  await store.flags.set({ closed: true, savedAt: 123 });
  assert.deepEqual(store.flags.get(), { closed: true, savedAt: 123, exported: true });
});

test("关闭后清除：删数据 1 至 14，保留数据 15、16；标记里已导出恢复为是、已关闭恢复为否", async () => {
  const { store, idb } = makeStore();
  await store.docs.save({ id: "a", name: "a.pdf" });
  await store.state.set("session", { files: ["a"] });
  await store.state.set("gaps", [{ g: 1 }]);
  await store.settings.set({ vendor: "mock" });
  await store.marks.set("fp", { tags: ["x"], irrelevant: true });
  await store.flags.set({ closed: true, savedAt: 999, exported: false });
  const flags = await store.clearOnClose();
  assert.equal((await store.docs.list()).length, 0);
  assert.equal(await store.state.get("session"), null);
  assert.equal(await store.state.get("gaps"), null);
  assert.equal(idb._entries(STORE_DOCS).length + idb._entries(STORE_STATE).length, 0);
  assert.deepEqual(store.settings.get(), { vendor: "mock" });
  assert.deepEqual(store.marks.get("fp"), { tags: ["x"], note: "", irrelevant: true });
  assert.deepEqual(flags, { closed: false, savedAt: 0, exported: true });
});

test("存不进去（IndexedDB 配额满了）：抛 StorageFullError，带 P30 那句原话和能识别的 code；已经存下的都在", async () => {
  const { store, idb } = makeStore();
  await store.docs.save({ id: "a", name: "a.pdf" });
  idb._failNextPut(quotaError());
  const err = await store.docs.save({ id: "b", name: "b.pdf" }).catch(e => e);
  assert.ok(err instanceof StorageFullError, String(err));
  assert.ok(err instanceof StorageError);
  assert.equal(err.code, STORAGE_FULL);
  assert.equal(isStorageFullError(err), true);
  assert.equal(err.message, "浏览器存储空间不够，已停止保存新的结果");
  assert.equal(err.name, "StorageFullError");
  assert.equal(err.cause?.name, "QuotaExceededError", "原始错误留在 cause 里");
  assert.equal((await store.docs.list()).length, 1);
  /* 按配额算的也一样 */
  const small = makeStore({ idb: { quotaChars: 100 } });
  await small.store.docs.save({ id: "a", name: "短" });
  const err2 = await small.store.docs.save({ id: "b", name: "长".repeat(200) }).catch(e => e);
  assert.equal(isStorageFullError(err2), true);
  assert.equal((await small.store.docs.list()).length, 1);
});

test("存不进去（localStorage 配额满了）：设置、标签笔记、标记都抛 StorageFullError", async () => {
  const { store, ls } = makeStore();
  ls._failNextSet();
  const e1 = await store.settings.set({ vendor: "x" }).catch(e => e);
  ls._failNextSet();
  const e2 = await store.marks.set("fp", { note: "n" }).catch(e => e);
  ls._failNextSet();
  const e3 = await store.flags.set({ closed: true }).catch(e => e);
  for (const e of [e1, e2, e3]) {
    assert.ok(e instanceof StorageFullError, String(e));
    assert.equal(e.code, STORAGE_FULL);
    assert.equal(e.message, "浏览器存储空间不够，已停止保存新的结果");
  }
  const small = makeStore({ ls: { quotaChars: 10 } });
  const e4 = await small.store.settings.set({ key: "sk-very-long-value" }).catch(e => e);
  assert.ok(e4 instanceof StorageFullError);
});

test("其它存储错误（不是配额）：抛 StorageError，code 是 STORAGE_ERROR，不冒充空间不够", async () => {
  const { store, idb } = makeStore();
  idb._failNextPut(new Error("磁盘坏了"));
  const err = await store.docs.save({ id: "x" }).catch(e => e);
  assert.ok(err instanceof StorageError);
  assert.ok(!(err instanceof StorageFullError));
  assert.equal(err.code, STORAGE_ERROR);
  assert.equal(isStorageFullError(err), false);
  assert.match(err.message, /磁盘坏了/);
  /* 读出来不是 JSON */
  const { store: s2, ls } = makeStore();
  ls._map.set(LS_KEYS.settings, "{不是 json");
  assert.throws(() => s2.settings.get(), StorageError);
});

test("restoreSession 的衔接：读上一次的状态和「已关闭」标记，决定接着用还是清除", async () => {
  const { store } = makeStore();
  /* 没有上一次：什么都不做 */
  const r0 = await store.restoreSession("navigate");
  assert.deepEqual(r0, { session: null, reloaded: false, cleared: false });
  /* 有上一次、记了已关闭、这次重新打开：清除，标签笔记保留 */
  await store.docs.save({ id: "a", name: "a.pdf" });
  await store.state.set("session", { files: [{ id: "a" }], step: 3 });
  await store.marks.set("fp", { tags: ["保留"] });
  await store.flags.set({ closed: true, exported: false });
  const r1 = await store.restoreSession("navigate");
  assert.equal(r1.session, null);
  assert.equal(r1.cleared, true);
  assert.equal((await store.docs.list()).length, 0);
  assert.equal(await store.state.get("session"), null);
  assert.deepEqual(store.marks.get("fp").tags, ["保留"]);
  assert.equal(store.flags.get().closed, false);
  assert.equal(store.flags.get().exported, true);
  /* 有上一次、这次是刷新：接着用，提示被重新加载过，已关闭标记复位 */
  await store.docs.save({ id: "b", name: "b.pdf" });
  await store.state.set("session", { files: [{ id: "b" }], step: 2, closed: false });
  await store.flags.set({ closed: true });
  const r2 = await store.restoreSession("reload");
  assert.deepEqual(r2.session.files, [{ id: "b" }]);
  assert.equal(r2.reloaded, true);
  assert.equal(r2.cleared, false);
  assert.equal("closed" in r2.session, false);
  assert.equal((await store.docs.list()).length, 1);
  assert.equal(store.flags.get().closed, false);
});

test("createStore 没有注入 idb 就报错", () => {
  assert.throws(() => createStore({}), TypeError);
});
