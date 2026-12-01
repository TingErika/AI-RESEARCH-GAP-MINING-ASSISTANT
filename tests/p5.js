/* 测试角色（Test）自己写的 04 P5 判定规则（「需识别」怎么判定），用来独立核对页面上的判定。
   不引用 06-MVP/web 里的任何代码。v0.2：按 04-PRD.md v0.5 的 P5 加「整篇合计」那一条。
   P5 原文要点（04 v0.5 第 11 节 P5）：
   ①逐页判定；「可读的字符」= 去掉空白以后的字母、数字和汉字；
   ②一页取不出文字层，或者可读的字符不到 50 个，这一页算读不出文字；
   ③可读的字符里，替换符、私有区字符、控制字符（换行和制表符除外）加起来占到一半以上，这一页算乱码；
   ④整篇合计，非空白字符里字母、数字、汉字以外的字符（标点符号和各种符号）占到三成以上，也算乱码；
   ⑤读不出文字的页和乱码页同样处理；整篇每一页都是这样，整篇标「需识别」，原因分别写「每一页都是图片」「读出来的文字是乱码」；
     只有一部分页是这样的，清单里写「有 N 页需识别」。
   测试对 P5 的理解（拿不准的记在报告第 6 节，不迁就实现）：
   - ③的分母 P5 字面是「可读的字符里」，可坏字符不属于可读字符，按字面永远是 0；这里两种分母都算，判乱码用坏字符 / 非空白字符。
   - ④「字母、数字、汉字以外的字符」按字面取补集：标点、各种符号，以及替换符、私有区、控制字符这些坏字符都算在内；
     括号里的「标点符号和各种符号」是对这个集合的举例说明。
   - ④「三成以上」含三成（国标里「以上」含本数）。用整数比较（符号×10 ≥ 非空白×3），避免刚好三成时的小数误差。
   - 先后：P5 先写逐页判定、再写整篇合计，所以每一页都按页判出结果时用按页的原因（扫描件文字层只剩页码时，原因是「每一页都是图片」而不是「乱码」）；
     不是每一页都坏、但整篇符号占到三成以上的，整篇算乱码，没坏的页也要识别（P5 写的是「也算乱码」，是整篇的判定）。
   - 整篇一个字都没有（非空白为 0）时④的比例算 0，不算乱码；扫描件仍走②。 */

export const MIN_READABLE = 50;
export const HALF = 0.5;
export const WHOLE_SYMBOL_NUM = 3, WHOLE_SYMBOL_DEN = 10; /* 三成 */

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
    /* 字母、数字、汉字以外的字符（④的分子）：标点符号 + 坏字符 = 非空白 − 可读 */
    symbol: bad + punct,
    badRatioNonWS: nonWS ? bad / nonWS : 0,
    badRatioReadable: readable ? bad / readable : (bad ? Infinity : 0),
    symbolRatio: nonWS ? (bad + punct) / nonWS : 0,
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

/* 整篇（pages 是每页文字的数组）。
   返回 { status, reason, pageCount, ocrPages（要识别的页码，从 1 起）, by（'page' 按页 / 'whole' 整篇合计 / null）, symbolRatio, nNoText, nFew, nGarbled, total, per } */
export function classifyDoc(pages) {
  const per = pages.map(classifyPage);
  const badPages = per.map((p, i) => (p.cls === "text" ? null : i + 1)).filter(x => x !== null);
  const nNoText = per.filter(p => p.cls === "no-text").length;
  const nFew = per.filter(p => p.cls === "few-readable").length;
  const nGarbled = per.filter(p => p.cls === "garbled").length;
  const tot = per.reduce((a, p) => ({ nonWS: a.nonWS + p.nonWS, readable: a.readable + p.readable, bad: a.bad + p.bad, cjk: a.cjk + p.cjk, punct: a.punct + p.punct, symbol: a.symbol + p.symbol }), { nonWS: 0, readable: 0, bad: 0, cjk: 0, punct: 0, symbol: 0 });
  const symbolRatio = tot.nonWS ? tot.symbol / tot.nonWS : 0;
  const wholeGarbled = tot.symbol * WHOLE_SYMBOL_DEN >= tot.nonWS * WHOLE_SYMBOL_NUM;
  const allPages = per.map((_, i) => i + 1);
  const common = { pageCount: per.length, nNoText, nFew, nGarbled, symbolRatio, total: tot, per };
  if (badPages.length === per.length) {
    /* 每一页都按页判成了读不出或乱码：整篇需识别，原因按页取（两种按多的那种写，一样多写「每一页都是图片」） */
    const reason = nGarbled === 0 ? "每一页都是图片" : (nNoText + nFew === 0 ? "读出来的文字是乱码" : "整篇都读不出（图片页 " + (nNoText + nFew) + "，乱码页 " + nGarbled + "）");
    return { status: "需识别", reason, ocrPages: badPages, by: "page", ...common };
  }
  if (wholeGarbled) {
    /* ④ 不是每一页都坏，但整篇合计字母、数字、汉字以外的字符占到三成以上：整篇算乱码，每一页都按要识别算 */
    return { status: "需识别", reason: "读出来的文字是乱码", ocrPages: allPages, by: "whole", ...common };
  }
  return { status: "能读出文字", reason: "", ocrPages: badPages, by: null, ...common };
}
