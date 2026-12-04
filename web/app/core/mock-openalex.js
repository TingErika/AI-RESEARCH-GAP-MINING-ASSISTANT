/* 明确标注模拟的 OpenAlex 检索响应。v0.1。 */

function inverted(text) {
  const out = {};
  String(text).split(/\s+/).filter(Boolean).forEach((word, i) => { (out[word] ||= []).push(i); });
  return out;
}

export function mockOpenAlexWorks(count = 12, missingAbstract = false) {
  return Array.from({ length: count }, (_, i) => ({
    id: "https://openalex.org/W900000" + String(i + 1).padStart(2, "0"),
    title: "（模拟题录）Artificial intelligence employment study " + (i + 1),
    publication_year: 2020 + (i % 6),
    authorships: [{ author: { display_name: "模拟作者 " + (i + 1) } }],
    primary_location: { landing_page_url: "https://example.org/work-" + (i + 1), source: { display_name: "模拟开放期刊" } },
    abstract_inverted_index: missingAbstract && i === 0 ? null : inverted("This simulated abstract describes artificial intelligence employment research " + (i + 1)),
    simulated: true,
  }));
}

export function createMockOpenAlexFetch(config = {}) {
  const calls = [];
  const fn = async url => {
    calls.push(String(url));
    if (config.delayMs) await new Promise(resolve => setTimeout(resolve, config.delayMs));
    const scenario = typeof config.scenario === "function" ? config.scenario() : config.scenario;
    if (scenario === "network") throw new TypeError("模拟断网");
    if (scenario === "rate_limit") return { ok: false, status: 429, json: async () => ({}) };
    const works = scenario === "empty" ? [] : mockOpenAlexWorks(12, scenario === "no-abstract");
    return { ok: true, status: 200, json: async () => ({ results: works }) };
  };
  fn.calls = calls;
  return fn;
}
