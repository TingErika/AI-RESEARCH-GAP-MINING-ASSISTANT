/* 摘录自动核实（04 的 TB109、P9、P39、ER14、ER48）。
   每条摘录由程序和原文比对：先在所标的页找，找不到再到前后各一页找一次；找到了算「已核实」，页码改正过来。
   比对前两边都经过 normalize.js（统一空格换行、全角半角、大小写、连字、行末断词），其余必须逐字一致。
   识别出来的页（doc.ocrPages 里的页）：摘录是和识别出的文字比对出来的，核实状态显示「已核实（识别文字）」。
   「未核实」的摘录照样显示，只是不计入支撑文献数。
   一篇 5 项里已核实的不到 MIN_VERIFIED 条：卡片上写明「能用的证据太少」，这篇不当任何缺口和选题的支撑。
   纯函数；页面重新加载恢复结果时再调用一遍 verifyCard 即可重新核对。 */

import { locateQuote } from "./locate.js";
import { NOT_FOUND } from "./card-parse.js";

export const VERIFIED = "已核实";
export const VERIFIED_OCR = "已核实（识别文字）";
export const UNVERIFIED = "未核实";
export const TOO_FEW_EVIDENCE = "能用的证据太少";
/* 04 的 P9 第⑦条、P39：已核实的摘录不到 3 条就算证据太少 */
export const MIN_VERIFIED = 3;

/* 核实一条摘录。doc = { pages: [{ page, text }], ocrPages: [页码] }。
   返回 { verified, status, page（改正后的页码；没找到时是原来标的页）, by: "text" | "ocr" | null, searched: [找过哪些页] } */
export function verifyQuote(doc, quote, page) {
  const pages = Array.isArray(doc?.pages) ? doc.pages : [];
  const byPage = new Map(pages.map(p => [p.page, p]));
  const ocr = new Set(Array.isArray(doc?.ocrPages) ? doc.ocrPages : []);
  const marked = Number.isInteger(page) && page > 0 ? page : null;
  const candidates = [];
  if (marked != null) candidates.push(marked);
  /* 所标的页找不到（或者页码不是数）时，前后各一页找一次；页码不是数的，从第 1 页前后找没意义，只在整篇里找相邻页 */
  const neighbours = marked != null ? [marked - 1, marked + 1] : [];
  for (const n of neighbours) if (n >= 1 && !candidates.includes(n)) candidates.push(n);
  const searched = [];
  for (const n of candidates) {
    const p = byPage.get(n);
    if (!p || typeof p.text !== "string") continue;
    searched.push(n);
    const r = locateQuote(p.text, quote);
    if (r.found) return { verified: true, status: ocr.has(n) ? VERIFIED_OCR : VERIFIED, page: n, by: ocr.has(n) ? "ocr" : "text", searched };
  }
  return { verified: false, status: UNVERIFIED, page: marked, by: null, searched };
}

/* 核实一整张卡片。card.items 里每项加 verified（bool）、status、page 改成改正后的页码、verifyBy、searchedPages。
   返回新卡片（不改传入的）：{ ...card, items, verifiedCount, tooFewEvidence } */
export function verifyCard(card, doc) {
  const items = (card?.items || []).map(it => {
    if (it.notFound || it.quote === NOT_FOUND || !it.quote) {
      return { ...it, notFound: true, quote: NOT_FOUND, page: null, verified: false, status: NOT_FOUND, verifyBy: null, searchedPages: [] };
    }
    const r = verifyQuote(doc, it.quote, it.page);
    return { ...it, verified: r.verified, status: r.status, page: r.page, verifyBy: r.by, searchedPages: r.searched };
  });
  const verifiedCount = items.filter(it => it.verified).length;
  return { ...card, items, verifiedCount, tooFewEvidence: verifiedCount < MIN_VERIFIED };
}

export function countVerified(card) {
  return (card?.items || []).filter(it => it.verified).length;
}

/* 这张卡片能不能当支撑文献（缺口、选题用）：已核实的不不到 3 条就不当 */
export function isEvidence(card) {
  return countVerified(card) >= MIN_VERIFIED;
}

/* 页面上核实状态的解释文字（04 的 P9 第⑥条、第⑤条） */
export const VERIFY_EXPLANATION = "「已核实」只表示这句话出自原文（识别页是出自识别出的文字），不表示它一定支撑这条结论。";
export const VERIFY_EXPLANATION_OCR = "识别可能有错，请对照原图。";
