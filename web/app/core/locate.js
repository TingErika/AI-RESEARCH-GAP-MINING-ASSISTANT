/* 「在一页文字里找一句话」：给一句摘录，在原文栏那一页的文字里找它，
   返回命中的起止位置（原文字符串里的下标，左闭右开），给页面上标亮用。
   比对前两边都先规范化（normalize.js，04 的 P9 第②条）。 */

import { normalizeWithMap, normalizeText } from "./normalize.js";

const NOT_FOUND = Object.freeze({ found: false, start: -1, end: -1 });

/* 返回 { found: true, start, end } 或 { found: false, start: -1, end: -1 }。
   找到多处时取第一处。摘录规范化后是空串的，算没找到。 */
export function locateQuote(pageText, quote) {
  const q = normalizeText(quote);
  if (!q) return NOT_FOUND;
  const { text, map } = normalizeWithMap(pageText);
  const idx = text.indexOf(q);
  if (idx < 0) return NOT_FOUND;
  const start = map[idx];
  let end = map[idx + q.length - 1] + 1;
  /* 最后一个字符如果是代理对的高位，把低位也算进去 */
  const last = String(pageText ?? "").charCodeAt(end - 1);
  if (last >= 0xD800 && last <= 0xDBFF) end += 1;
  return { found: true, start, end };
}
