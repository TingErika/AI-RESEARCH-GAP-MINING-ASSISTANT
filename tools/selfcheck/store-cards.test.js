/* 自测：store.js 的 cards 子仓（第 3 步加的：卡片按篇存在原来的 state 仓里，不升数据库版本；第 1 步存下的文献和状态不受影响） */
import test from "node:test";
import assert from "node:assert/strict";
import { createStore, STORE_STATE, STORE_DOCS, DB_VERSION, DB_NAME, CARD_KEY_PREFIX } from "../../web/app/core/store.js";
import { createFakeIdb, createFakeLocalStorage } from "./helpers.js";

const mk = () => createStore({ idb: createFakeIdb({ keys: { docs: "id", state: "k" } }), ls: createFakeLocalStorage(), now: () => 1700000000000 });

test("数据库还是 fgm.v1、版本 1、两个仓库：没有升版本，不需要迁移；第 1 步存下的文献和会话读出来原样", async () => {
  assert.equal(DB_NAME, "fgm.v1");
  assert.equal(DB_VERSION, 1);
  const s = mk();
  await s.docs.save({ id: "d1", name: "A.pdf", pages: [{ page: 1, text: "文字" }] });
  await s.state.set("session", { files: [{ id: "d1", name: "A.pdf" }], step: 3 });
  const card = { items: [{ item: "研究问题", text: "t", quote: "文字", page: 1, verified: true, status: "已核实" }], verifiedCount: 1, tooFewEvidence: true };
  const saved = await s.cards.save("d1", card);
  assert.equal(saved.docId, "d1");
  assert.equal(saved.savedAt, 1700000000000);
  assert.deepEqual((await s.docs.get("d1")).pages, [{ page: 1, text: "文字" }], "文献不受影响");
  assert.equal((await s.state.get("session")).step, 3, "会话不受影响");
  const back = await s.cards.get("d1");
  assert.equal(back.items[0].quote, "文字");
  assert.equal(back.tooFewEvidence, true);
  assert.equal(await s.cards.get("nope"), null);
});

test("all() 只挑卡片，不混进会话、处理状态、用量；同编号覆盖；remove 删掉一篇", async () => {
  const s = mk();
  await s.state.set("session", { files: [] });
  await s.state.set("run", { status: "running" });
  await s.state.set("usage", { total: { inputTokens: 1 } });
  await s.cards.save("a", { items: [], v: 1 });
  await s.cards.save("b", { items: [], v: 2 });
  await s.cards.save("a", { items: [], v: 3 });
  const all = await s.cards.all();
  assert.deepEqual(Object.keys(all).sort(), ["a", "b"]);
  assert.equal(all.a.v, 3);
  assert.equal(all.b.v, 2);
  assert.equal(all.a.docId, "a", "存的时候带上编号和時間");
  await s.cards.remove("b");
  assert.deepEqual(Object.keys(await s.cards.all()), ["a"]);
  assert.equal((await s.cards.all()).a.v, 3);
  assert.equal(CARD_KEY_PREFIX, "card:");
});

test("存卡片时空间不够 → StorageFullError；关闭后清除把卡片一起清掉（数据 1 至 14），设置保留", async () => {
  const idb = createFakeIdb({ keys: { docs: "id", state: "k" }, quotaChars: 400 });
  const ls = createFakeLocalStorage();
  const s = createStore({ idb, ls });
  await s.cards.save("a", { items: [{ quote: "x".repeat(150) }] });
  await assert.rejects(s.cards.save("b", { items: [{ quote: "y".repeat(150) }] }), e => e.code === "STORAGE_FULL");
  await s.settings.set({ key: "k" });
  await s.clearOnClose();
  assert.deepEqual(await s.cards.all(), {});
  assert.equal((await s.settings.get()).key, "k");
  await assert.rejects(s.cards.save(null, {}), TypeError);
});
