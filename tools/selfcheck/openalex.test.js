/* 开发自测：OpenAlex URL、摘要、题录、错误和模拟检索。v0.1。 */
import test from "node:test";
import assert from "node:assert/strict";
import { abstractFromInverted, openAlexUrl, parseOpenAlex, searchOpenAlex } from "../../web/app/core/openalex.js";
import { createMockOpenAlexFetch, mockOpenAlexWorks } from "../../web/app/core/mock-openalex.js";

test("URL 只有关键词与分页；摘要按 inverted index 原位还原，题录最多25且保持相关度顺序", async () => {
  const url = openAlexUrl("artificial intelligence employment");
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://api.openalex.org/works");
  assert.deepEqual([...u.searchParams.keys()].sort(), ["per-page", "search"]);
  assert.equal(u.searchParams.get("per-page"), "25");
  assert.equal(abstractFromInverted({ world: [1], hello: [0], again: [3], hello2: [2] }), "hello world hello2 again");
  const works = mockOpenAlexWorks(30); works[0].title = "第一条";
  const parsed = parseOpenAlex({ results: works });
  assert.equal(parsed.length, 25); assert.equal(parsed[0].title, "第一条"); assert.ok(parsed.every(x => x.link.startsWith("https://") && x.simulated));
  const fetch = createMockOpenAlexFetch();
  const result = await searchOpenAlex("artificial intelligence employment", { fetchImpl: fetch });
  assert.equal(result.length, 12); assert.ok(result[0].abstract.includes("simulated abstract"));
  assert.ok(!fetch.calls[0].includes("key") && !fetch.calls[0].includes("Authorization"));
});

test("模拟空、缺摘要、断网、429；不改变其它文献由调用方保证", async () => {
  assert.deepEqual(await searchOpenAlex("无结果", { fetchImpl: createMockOpenAlexFetch({ scenario: "empty" }) }), []);
  const missing = await searchOpenAlex("缺摘要", { fetchImpl: createMockOpenAlexFetch({ scenario: "no-abstract" }) });
  assert.equal(missing[0].abstract, ""); assert.ok(missing[1].abstract);
  await assert.rejects(searchOpenAlex("断网", { fetchImpl: createMockOpenAlexFetch({ scenario: "network" }) }), /网络断开.*PDF/);
  await assert.rejects(searchOpenAlex("限流", { fetchImpl: createMockOpenAlexFetch({ scenario: "rate_limit" }) }), /次数超限.*PDF/);
  await assert.rejects(searchOpenAlex("错误", { fetchImpl: async () => ({ ok: false, status: 500 }) }), /联网检索失败.*500/);
});
