/* 文字规范化：摘录和原文比对之前，两边都先过一遍（04 的 P9 第②条）。
   统一这些：空格和换行；全角和半角的标点、数字、字母；英文的大小写；英文的连字（ﬁ、ﬂ）；
   行末断词处的连字符。其余必须逐字一致。
   v0.2（2026-12-02，W07 的缺陷）：英文的弯引号和各种破折号、省略号也统一成直引号、短横线和三个点。
   PDF 读出的文字和模型照抄的文字常常只在引号、破折号的写法上不同（“ ” 和 "，— 和 -），不算改写。 */

/* 英文的弯引号、书名号、各种破折号和减号、省略号：统一成直引号、短横线、三个点 */
const PUNCT = {
  "“": '"', "”": '"', "„": '"', "‟": '"', "«": '"', "»": '"', "＂": '"',
  "‘": "'", "’": "'", "‚": "'", "‹": "'", "›": "'", "´": "'", "`": "'",
  "—": "-", "–": "-", "−": "-", "―": "-", "‒": "-", "﹘": "-", "‐": "-", "‑": "-",
  "…": "...",
};

/* 英文连字：P9 点名 ﬁ（U+FB01）、ﬂ（U+FB02）两个；这里把同一组拉丁连字都列上，免得 ﬀ、ﬃ 漏掉 */
const LIGATURES = {
  "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st",
};
/* 零宽字符和软连字符：不占位置，显示不出来，比对时去掉
   （U+00AD 软连字符、U+200B 零宽空格、U+200C/D 零宽连接符、U+2060 词连接符、U+FEFF 字节序标记） */
const ZERO_WIDTH_RE = /[\u00AD\u200B\u200C\u200D\u2060\uFEFF]/;
const WS_RE = /\s/u;
/* 行末断词处的连字符：字母 + 连字符 + 可选空格 + 换行 + 可选空白 + 小写字母，例如 "exam-\nple" */
const LINE_END_HYPHEN_RE = /([A-Za-z])-[ \t]*\r?\n[ \t]*(?=[a-z])/g;

/* 全角（U+FF01 至 U+FF5E）转半角 */
function fromFullWidth(ch) {
  const c = ch.charCodeAt(0);
  if (c >= 0xFF01 && c <= 0xFF5E) return String.fromCharCode(c - 0xFEE0);
  return ch;
}

/* 规范化，并记下每个输出字符在原字符串里的下标。
   返回 { text, map }：text 不含空白；map[i] 是 text[i] 在原文里的下标。 */
export function normalizeWithMap(text) {
  const s = String(text ?? "").normalize("NFC");
  /* 先找出要跳过的连字符下标 */
  const skip = new Set();
  for (const m of s.matchAll(LINE_END_HYPHEN_RE)) skip.add(m.index + 1);
  let out = "";
  const map = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (skip.has(i) || WS_RE.test(ch) || ZERO_WIDTH_RE.test(ch)) continue;
    let r = LIGATURES[ch] || PUNCT[ch] || fromFullWidth(ch);
    r = r.toLowerCase();
    for (const rc of r) { out += rc; map.push(i); }
  }
  return { text: out, map };
}

/* 规范化后的文字（不含空白），用来比对 */
export function normalizeText(text) {
  return normalizeWithMap(text).text;
}
