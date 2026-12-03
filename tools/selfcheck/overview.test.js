/* 开发自测：TB204/TB205 的主题合并、排序与识别证据来源。v0.1。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createAnalysis } from "../../web/app/core/analysis.js";
import { numberQuotes } from "../../web/app/core/analysis-prompt.js";
import { sortTopics } from "../../web/app/core/analysis-util.js";
import { CARD_ITEMS } from "../../web/app/core/card-parse.js";
import { createFakeClock, flush } from "./helpers.js";
import { comparisonDefaultOpen } from "../../web/app/ui/gaps-screen.js";

const mkDoc = i => ({ id: "d" + i, name: "N" + String(i).padStart(2, "0") + "_作者_题名" + i + "_2025.pdf", card: { items: CARD_ITEMS.map((item, j) => ({ item, text: "（模拟）结论", quote: "原文" + i + "第" + j + "句", page: j + 1, verified: true, verifyBy: i === 1 ? "ocr" : "text" })) } });

test("P16：文献足够时 12 个主题经多轮合法合并到 10 个，结论仍不超过 3 条", async () => {
  const docs = Array.from({ length: 24 }, (_, i) => mkDoc(i + 1));
  const calls = [];
  const model = { provider: "mock", calls, chat: async req => {
    const phase = req.meta.phase;
    calls.push({ phase });
    let content;
    if (phase === "group") content = JSON.stringify({ topics: Array.from({ length: 12 }, (_, g) => ({ name: "主题" + g, docs: docs.slice(g * 2, g * 2 + 2).map(d => d.name.replace(/\.pdf$/, "")), conclusions: docs.slice(g * 2, g * 2 + 2).map(d => ({ text: "（模拟）概括", key: d.name.replace(/\.pdf$/, ""), item: 4 })) })), irrelevant: [] });
    else if (phase === "merge") {
      const input = JSON.parse(req.messages[1].content.split("（JSON）：")[1]);
      content = JSON.stringify({ merges: [{ from: input[0].id, to: input[input.length - 1].id, reason: "（模拟）最接近" }] });
    } else throw new Error("不需要 " + phase);
    return { ok: true, content, usage: { inputTokens: 1, outputTokens: 1 }, elapsedMs: 1 };
  } };
  const clock = createFakeClock(), a = createAnalysis({ model, clock });
  a.setDocs(docs);
  const pending = a.group(); await clock.runAll(); await pending; await flush();
  assert.equal(a.state().grouping.status, "done", JSON.stringify(a.state().grouping.fail));
  assert.equal(a.effectiveTopics().length, 10);
  assert.equal(calls.filter(c => c.phase === "merge").length, 2);
  assert.ok(a.effectiveTopics().every(t => t.conclusions.length <= 3 && t.reps.length <= 3));
  const counts = a.effectiveTopics().map(t => t.count);
  assert.deepEqual(counts, [...counts].sort((x, y) => y - x));
});

test("P16/P9：同篇数按核实最多代表文献的编号排序，识别证据保留 verifyBy=ocr", () => {
  const info = { a: { verified: 5, code: "N10" }, b: { verified: 5, code: "N02" } };
  assert.deepEqual(sortTopics([{ id: "x", docs: ["a"] }, { id: "y", docs: ["b"] }], info).map(t => t.id), ["y", "x"]);
  const q = numberQuotes([mkDoc(1)])[0];
  assert.equal(q.verified, true); assert.equal(q.verifyBy, "ocr");
});

test("P24：10 篇以内对比表默认展开，超过 10 篇默认收起", () => {
  assert.equal(comparisonDefaultOpen(1), true); assert.equal(comparisonDefaultOpen(10), true); assert.equal(comparisonDefaultOpen(11), false);
});
