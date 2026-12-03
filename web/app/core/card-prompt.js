/* 要点卡片发给模型的请求内容，以及长文献的分段（04 的 TB108、P8、P9 第①条、P48 第⑤条）。 v0.2。
   纯函数，不依赖模型和浏览器。

   一篇文献 → 按页分段（每段是连续的整页，总字数不超过 CARD_LIMITS.segmentChars）→ 每段一个请求（buildCardRequest）；
   只有一段的直接出卡片；多段的每段各抽 5 项，再逐级汇总（buildSummaryRequest），汇总时每一项只能从各段已给出的摘录里挑。
   发给模型的文字每一页前面加固定的页码标记「【第 N 页】」（N 是 PDF 从 1 数起的页码），要求模型只引用标记之后的文字。 */
/* v0.2（2026-12-02，W07 的缺陷）：汇总的规则写明原样照抄原文、英文照抄英文不用译文；quoteForSummary 是汇总输入里截短的摘录，核对时要用。 */

import { CARD_ITEMS } from "./card-parse.js";

/* ---------- 长度配置 ---------- */
/* 模型一次能处理多长，厂商还没有选（04 的 P1），所以做成一个数，取保守值。
   segmentChars = 8000：按页分段时每段的字数上限。依据：常见的入门级文字模型上下文窗口从 8K token 起；
   中文大约 1 至 2 个字一个 token，英文大约 4 个字符一个 token，8000 个字符的页面文字折合 2K 至 8K token，
   加上指令（约 300 token）和要模型返回的 5 项（约 500 token），最小的 8K 窗口也放得下。实测以后可以调。
   单页本身就超过这个数的（很少见），这一页单独成段、不截断，按页分段是 P8 的要求。
   summaryChars：汇总时输入（各段摘录）的字数上限，超了就先分组汇总再总汇总；取值理由同上。 */
export const CARD_LIMITS = Object.freeze({
  segmentChars: 8000,
  summaryChars: 8000,
  maxQuoteChars: 200,        /* 摘录最长多少字；更长的在汇总时截掉尾部（只影响汇总输入，不改卡片） */
});

export const PAGE_MARK = "【第 N 页】";
export const pageMark = n => "【第 " + n + " 页】";
const PAGE_MARK_RE = /【第 (\d+) 页】/g;

/* ---------- 分页文字 ---------- */

/* 只取有文字的页（需识别的页在识别以前 text 是 null，不发给模型）。返回 [{ page, text }] */
export function textPages(doc) {
  const pages = Array.isArray(doc?.pages) ? doc.pages : [];
  return pages.filter(p => p && typeof p.text === "string" && p.text.trim() !== "").map(p => ({ page: p.page, text: p.text }));
}

/* 把文字拼成带页码标记的一段，模型看到的就是这个样子 */
export function markPages(pages) {
  return pages.map(p => pageMark(p.page) + "\n" + p.text).join("\n\n");
}

/* 从带标记的文字里把页拆回来（模拟接口用它在请求里找真的摘录）：[{ page, text }] */
export function unmarkPages(text) {
  const out = [];
  const s = String(text || "");
  PAGE_MARK_RE.lastIndex = 0;
  let m;
  let last = null;
  while ((m = PAGE_MARK_RE.exec(s))) {
    if (last) out.push({ page: last.page, text: s.slice(last.start, m.index).trim() });
    last = { page: Number(m[1]), start: m.index + m[0].length };
  }
  if (last) out.push({ page: last.page, text: s.slice(last.start).trim() });
  return out;
}

/* ---------- 按页分段（P8） ---------- */
/* 返回 [{ pages: [{ page, text }], chars }]，每页恰好属于一段，顺序不变。
   规则：依次累加整页，加上下一页会超过 maxChars 的就另起一段；单页超过 maxChars 的单独成一段。 */
export function segmentPages(pages, maxChars = CARD_LIMITS.segmentChars) {
  const segs = [];
  let cur = { pages: [], chars: 0 };
  for (const p of pages || []) {
    const len = (p.text || "").length;
    if (cur.pages.length && cur.chars + len > maxChars) { segs.push(cur); cur = { pages: [], chars: 0 }; }
    cur.pages.push(p);
    cur.chars += len;
  }
  if (cur.pages.length) segs.push(cur);
  return segs;
}

/* ---------- 请求的三个部分 ---------- */

export const CARD_SYSTEM = [
  "你是文献阅读助手。下面给出一篇文献按页读出的文字，每一页前面有形如【第 N 页】的标记，N 是 PDF 从 1 数起的页码（不是页面上印的页码）。",
  "请整理出 5 项要点：" + CARD_ITEMS.join("、") + "。",
  "要求：",
  "1. 每一项写一句简体中文的概括（text）；再给一句原文摘录（quote），逐字照抄标记之后的文字，不改写、不拼接、不翻译；并写它所在的页码（page，填 PDF 页码的整数）。",
  "2. 文献里找不到的项，quote 写「文中未找到」，page 写 null，不要补写、不要猜测。",
  "3. 只整理这一篇文献，不要引用任何别的文献。",
  "4. 只返回一个 JSON 对象，不要任何别的文字。格式：",
  '{"items":[{"item":"研究问题","text":"一句话概括","quote":"原文摘录或文中未找到","page":3},{"item":"数据或材料","text":"…","quote":"…","page":null},{"item":"方法","text":"…","quote":"…","page":5},{"item":"主要结论","text":"…","quote":"…","page":7},{"item":"作者自己提到的不足与未来方向","text":"…","quote":"…","page":9}]}',
].join("\n");

export const SUMMARY_SYSTEM = [
  "下面是同一篇文献分段整理出的要点（JSON）。请汇总成一张卡片的 5 项：" + CARD_ITEMS.join("、") + "。",
  "汇总规则：每一项的 quote 只能从输入各段已经给出的原文摘录里挑一条，原样照抄：一个字、一个空格、一个标点都不要改动，开头和结尾也不要增减；",
  "英文文献的摘录照抄英文原文，不要翻译成中文，不要用译文代替；page 照抄那一条的页码。不能新写摘录，不能改写，不能把两条拼成一条。",
  "输入里某一项全是「文中未找到」的，输出也写「文中未找到」、page 为 null。text 用简体中文概括。",
  "只返回一个 JSON 对象，格式和输入的每个元素一样：{\"items\":[{\"item\":\"…\",\"text\":\"…\",\"quote\":\"…\",\"page\":3}, …共 5 项]}",
].join("\n");

export const TRANSLATE_SYSTEM = [
  "把下面每句英文摘录翻译成简体中文，忠实原意，不要添加解释。只返回一个 JSON 对象：",
  "{\"translations\":[\"第一句的翻译\",\"第二句的翻译\"]}，顺序和条数必须和输入一致。",
].join("\n");

/* meta 随请求一起交给模型接口：模拟接口按它选剧本（按篇设置），真实厂商的适配器不读它。
   docId、name 用来按篇选场景；phase 是这一次请求是哪一种；allowedRefs 是本次清单里允许引用的文献名。 */
function meta(doc, phase, extra) {
  return { docId: doc.id, name: doc.name, phase, pageCount: doc.pageCount, ...extra };
}

/* 一段的抽要点请求 */
export function buildCardRequest(doc, segment, { allowedRefs } = {}) {
  const user = "文献：" + doc.name + "（共 " + doc.pageCount + " 页，下面是第 " + segment.pages[0].page + " 至 " + segment.pages[segment.pages.length - 1].page + " 页）\n\n" + markPages(segment.pages);
  return { messages: [{ role: "system", content: CARD_SYSTEM }, { role: "user", content: user }], meta: meta(doc, "card", { allowedRefs }) };
}

/* 整篇（只有一段时）的请求和一段的一样 */
export function buildWholeCardRequest(doc, pages, opts) {
  return buildCardRequest(doc, { pages }, opts);
}

/* 汇总输入里的一条摘录：截到 maxQuoteChars 以内（只影响汇总输入，不改卡片）。
   v0.2（W07 的缺陷）：模型看到的是截短以后的文字，照抄回来的也是截短的；核对时要把这一种也算成一致 */
export const quoteForSummary = quote => String(quote ?? "").slice(0, CARD_LIMITS.maxQuoteChars);

/* 汇总请求：cards 是下一级的卡片数组（每张 5 项）。输入只放 item/text/quote/page，摘录截到 maxQuoteChars 以内 */
export function buildSummaryRequest(doc, cards, { allowedRefs } = {}) {
  const input = cards.map(buildSummaryInput);
  const user = "文献：" + doc.name + "。下面是各段的要点（JSON）：\n" + JSON.stringify(input);
  return { messages: [{ role: "system", content: SUMMARY_SYSTEM }, { role: "user", content: user }], meta: meta(doc, "summary", { level: cards.length, allowedRefs }) };
}

/* 翻译请求：quotes 是英文摘录数组（P48 第⑤条） */
export function buildTranslateRequest(doc, quotes) {
  return { messages: [{ role: "system", content: TRANSLATE_SYSTEM }, { role: "user", content: JSON.stringify(quotes) }], meta: meta(doc, "translate", { count: quotes.length }) };
}

/* 把一组卡片分成若干组，每组的输入字数不超过 maxChars（汇总输入太长时用）。
   每组至少两张（只要总数不少于两张），保证每汇总一层数量都在变少，最后能汇成一张 */
export function chunkCards(cards, maxChars = CARD_LIMITS.summaryChars) {
  const groups = [];
  let cur = [];
  let chars = 0;
  for (const c of cards || []) {
    const len = JSON.stringify(buildSummaryInput(c)).length;
    if (cur.length >= 2 && chars + len > maxChars) { groups.push(cur); cur = []; chars = 0; }
    cur.push(c);
    chars += len;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

function buildSummaryInput(c) {
  return { items: (c.items || []).map(it => ({ item: it.item, text: it.text, quote: it.notFound || !it.quote ? "文中未找到" : quoteForSummary(it.quote), page: it.notFound ? null : it.page })) };
}

/* 请求的字数（估 token、记账和测试用）：所有消息的 content 加起来 */
export function requestChars(request) {
  return (request?.messages || []).reduce((s, m) => s + String(m?.content || "").length, 0);
}
