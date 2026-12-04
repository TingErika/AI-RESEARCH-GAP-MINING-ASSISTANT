/* 开发自测：标签笔记备份、校验和恢复。v0.1。 */
import test from "node:test";
import assert from "node:assert/strict";
import { makeMarksBackup, parseMarksBackup, restoreMarksBackup, clearMarks } from "../../web/app/core/marks.js";
import { createStore } from "../../web/app/core/store.js";
import { createFakeIdb, createFakeLocalStorage } from "./helpers.js";

const setup = () => createStore({ idb: createFakeIdb({ keys: { docs: "id", state: "k" } }), ls: createFakeLocalStorage() });

test("备份只含规范化的标签笔记，按指纹恢复；清空只清 marks", async () => {
  const store = setup();
  const backup = makeMarksBackup({ ["a".repeat(64)]: { tags: ["就业", "就业", " AI "], note: "笔记", irrelevant: true, bytes: "不应进入" } }, { ["a".repeat(64)]: "A1.pdf" }, new Date("2026-12-04T00:00:00Z"));
  const text = JSON.stringify(backup);
  assert.ok(!text.includes("不应进入") && !text.includes("mock-key"));
  assert.deepEqual(parseMarksBackup(text).marks["a".repeat(64)].tags, ["就业", "AI"]);
  assert.equal(await restoreMarksBackup(store, text), 1);
  assert.deepEqual(store.marks.get("a".repeat(64)), { tags: ["就业", "AI"], note: "笔记", irrelevant: true });
  assert.equal(await clearMarks(store), 1);
  assert.deepEqual(store.marks.all(), {});
});

test("导入拒绝坏 JSON、错误版本、错误字段和危险指纹；已有标记不被部分坏数据覆盖", async () => {
  const store = setup(); await store.marks.set("a", { tags: ["保留"], note: "旧", irrelevant: false });
  for (const value of ["{", JSON.stringify({ kind: "wrong", marks: {} }), JSON.stringify({ kind: "fgm-tags-notes", version: 1, marks: { a: { tags: "坏", note: "", irrelevant: false } } }), '{"kind":"fgm-tags-notes","version":1,"marks":{"__proto__":{"tags":[],"note":"","irrelevant":false}}}']) {
    await assert.rejects(restoreMarksBackup(store, value), /备份|格式/);
  }
  assert.deepEqual(store.marks.get("a").tags, ["保留"]);
});
