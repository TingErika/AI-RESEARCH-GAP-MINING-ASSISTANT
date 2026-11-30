/* 测试角色（Test）自己写的 04 P5 判定规则（「需识别」怎么判定），用来独立核对页面上的判定。
   不引用 06-MVP/web 里的任何代码。
   P5 原文要点：逐页判定；「可读的字符」= 去掉空白以后的字母、数字和汉字；一页取不出文字层，或者可读的字符不到 50 个，
   这一页算读不出文字；替换符、私有区字符、控制字符（换行和制表符除外）加起来占到一半以上，这一页算乱码。
   分母 P5 没写清楚（「可读的字符里」按字面算，坏字符不属于可读字符，永远是 0）。这里两种分母都算：
   badRatioNonWS（坏字符 / 非空白字符，开发采用的解释）、badRatioReadable（坏字符 / 可读字符，字面）。 */

export const MIN_READABLE = 50;
export const HALF = 0.5;

export function pageStats(text) {
  let nonWS = 0, readable = 0, bad = 0, repl = 0, pua = 0, ctrl = 0, cjk = 0, punct = 0;
  for (const ch of String(text || "")) {
    if (/\s/.test(ch)) continue;
    nonWS++;
    const cp = ch.codePointAt(0);
    if (cp === 0xfffd) { repl++; bad++; continue; }
    if ((cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0x10ffff)) { pua++; bad++; continue; }
    if ((cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) && ch !== "\n" && ch !== "\t") { ctrl++; bad++; continue; }
    if (/[\p{L}\p{N}]/u.test(ch)) { readable++; if (/\p{Script=Han}/u.test(ch)) cjk++; } else punct++;
  }
  return {
    nonWS, readable, bad, repl, pua, ctrl, cjk, punct,
    badRatioNonWS: nonWS ? bad / nonWS : 0,
    badRatioReadable: readable ? bad / readable : (bad ? Infinity : 0),
  };
}

/* 一页：{ cls: 'no-text' | 'few-readable' | 'garbled' | 'text', ...统计 } */
export function classifyPage(text) {
  const s = pageStats(text);
  if (s.nonWS === 0) return { cls: "no-text", ...s };
  if (s.readable < MIN_READABLE) return { cls: "few-readable", ...s };
  if (s.badRatioNonWS >= HALF) return { cls: "garbled", ...s };
  return { cls: "text", ...s };
}

/* 整篇（pages 是每页文字的数组）：按 P5，整篇每一页都读不出或乱码才是「需识别」 */
export function classifyDoc(pages) {
  const per = pages.map(classifyPage);
  const badPages = per.map((p, i) => (p.cls === "text" ? null : i + 1)).filter(x => x !== null);
  const nNoText = per.filter(p => p.cls === "no-text").length;
  const nFew = per.filter(p => p.cls === "few-readable").length;
  const nGarbled = per.filter(p => p.cls === "garbled").length;
  const tot = per.reduce((a, p) => ({ nonWS: a.nonWS + p.nonWS, readable: a.readable + p.readable, bad: a.bad + p.bad, cjk: a.cjk + p.cjk, punct: a.punct + p.punct }), { nonWS: 0, readable: 0, bad: 0, cjk: 0, punct: 0 });
  if (badPages.length === per.length) {
    const reason = nGarbled === 0 ? "每一页都是图片" : (nNoText + nFew === 0 ? "读出来的文字是乱码" : "整篇都读不出（图片页 " + (nNoText + nFew) + "，乱码页 " + nGarbled + "）");
    return { status: "需识别", reason, pageCount: per.length, ocrPages: badPages, nNoText, nFew, nGarbled, total: tot, per };
  }
  return { status: "能读出文字", reason: "", pageCount: per.length, ocrPages: badPages, nNoText, nFew, nGarbled, total: tot, per };
}
