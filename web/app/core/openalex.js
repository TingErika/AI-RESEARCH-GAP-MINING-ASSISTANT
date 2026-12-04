/* OpenAlex 题录检索：无 Key、无全文下载，fetch 可注入。v0.1（TB403、TB404、P27、P28）。 */

export const OPENALEX_WORKS = "https://api.openalex.org/works";
export const OPENALEX_PAGE_SIZE = 25;

export function abstractFromInverted(index) {
  if (!index || typeof index !== "object" || Array.isArray(index)) return "";
  const words = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) if (Number.isInteger(position) && position >= 0) words[position] = word;
  }
  return words.filter(x => typeof x === "string").join(" ");
}

export function safeHttps(value) {
  try { const u = new URL(String(value || "")); return u.protocol === "https:" ? u.href : ""; } catch { return ""; }
}

export function normalizeOpenAlexWork(work) {
  const authors = Array.isArray(work?.authorships) ? work.authorships.map(x => x?.author?.display_name).filter(x => typeof x === "string" && x.trim()) : [];
  const source = work?.primary_location?.source?.display_name || work?.host_venue?.display_name || "";
  return {
    id: String(work?.id || ""), title: String(work?.title || work?.display_name || "没有题名"),
    authors: authors.join("、"), year: work?.publication_year == null ? "" : String(work.publication_year),
    source: String(source || ""), abstract: abstractFromInverted(work?.abstract_inverted_index),
    link: safeHttps(work?.doi || work?.primary_location?.landing_page_url || work?.id),
    simulated: work?.simulated === true,
  };
}

export function parseOpenAlex(value) {
  if (!value || !Array.isArray(value.results)) throw new Error("OpenAlex 返回格式不正确");
  return value.results.slice(0, OPENALEX_PAGE_SIZE).map(normalizeOpenAlexWork).filter(x => x.id && x.link);
}

export function openAlexUrl(query) {
  const q = String(query || "").trim();
  if (!q) throw new Error("请先输入检索关键词");
  const u = new URL(OPENALEX_WORKS);
  u.searchParams.set("search", q);
  u.searchParams.set("per-page", String(OPENALEX_PAGE_SIZE));
  return u.href;
}

export async function searchOpenAlex(query, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("这个浏览器没有检索所需的 fetch");
  let response;
  try { response = await fetchImpl(openAlexUrl(query), { method: "GET", headers: { Accept: "application/json" }, signal }); }
  catch (e) { throw Object.assign(new Error("网络断开，无法检索；已上传的 PDF 不受影响。检查网络后再试"), { code: "network", cause: e }); }
  if (!response?.ok) {
    const limited = response?.status === 429;
    throw Object.assign(new Error(limited ? "OpenAlex 调用次数超限，请稍后再试；已上传的 PDF 不受影响" : "联网检索失败（HTTP " + response?.status + "），请稍后再试；已上传的 PDF 不受影响"), { code: limited ? "rate_limit" : "http", status: response?.status });
  }
  try { return parseOpenAlex(await response.json()); }
  catch (e) { throw Object.assign(new Error("联网检索结果读不出来，请稍后再试；已上传的 PDF 不受影响"), { code: "invalid", cause: e }); }
}
