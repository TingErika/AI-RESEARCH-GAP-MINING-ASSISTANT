/* 解析模型返回的内容，并按 04 的 P10 判定合格不合格。纯函数。
   不合格的情况（P10）：缺了必填的项；页码超出这篇文献的页数；引用了本次清单里没有的文献；引用了不存在的摘录编号（汇总时）；
   格式读不出来；该用简体中文的地方不是简体中文（概括）；模型拒答，或者返回空的内容。
   不合格的这一次结果不采用，由调用方自动重新请求（调度器）。 */

import { normalizeText } from "./normalize.js";

export const CARD_ITEMS = Object.freeze(["研究问题", "数据或材料", "方法", "主要结论", "作者自己提到的不足与未来方向"]);
export const NOT_FOUND = "文中未找到";

/* 不合格的原因（给页面和日志看的中文） */
export const INVALID = Object.freeze({
  FORMAT: "格式读不出来",
  MISSING: "缺了必填的项",
  PAGE: "页码超出这篇文献的页数",
  REF: "引用了本次清单里没有的文献",
  QUOTE: "汇总时引用了不存在的摘录",
  LANGUAGE: "该用中文的地方不是简体中文",
  REFUSE: "模型拒答",
  EMPTY: "返回空的内容",
});

/* ---------- 取出 JSON ---------- */

/* 去掉 ``` 围栏、前后废话，取第一个 { 到最后一个 } 之间的文字解析；解析不了返回 null */
export function extractJson(content) {
  if (content == null) return null;
  let s = String(content).trim();
  if (!s) return null;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

/* 拒答的常见说法（中英文都列几个） */
const REFUSAL_RE = /抱歉[，,。 ]*(我|我们)?(不能|无法|没法|不方便)|对不起[，,。 ]*(我|我们)?(不能|无法)|我不能(帮助|协助|提供)|无法(帮助|协助)(你|您)|(I'?m sorry|I am sorry|Sorry)[^\n]{0,40}(can(?:not|'?t)|unable|not able)|I (?:cannot|can'?t|won'?t|will not) (?:help|assist|provide|fulfill)|against (?:my|the) (?:guidelines|policy)/i;
export function looksLikeRefusal(content) {
  const s = String(content || "").trim();
  if (!s) return false;
  /* 内容里有完整 JSON 的不算拒答 */
  if (extractJson(s)) return false;
  return REFUSAL_RE.test(s);
}

/* ---------- 语言判定 ---------- */
const HAN_RE = /\p{Script=Han}/u;
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/* 常见的繁体专用字（简体里写法不同的）。只收两种写法明确不同的字，像「著」「于」这种两边通用或容易误伤的不收 */
const TRAD_ONLY = "們個這為說對與學會時問體實現發經國產業動過還種關係進點樣應開無電計術員報組織變間機圖數結題義規則響認識語類調資濟討論顯較於並將從來後麼據預測勞長範圍統檢驗歸衝擊創崗職構轉傳觀導減靈習務壓區別單獨億萬戶幣財費價額營銷運輸網絡軟庫設標準誤讀寫聽見覺幫辦讓給兒頭該處幾兩沒滿當雖盡難輕廣權責訴訟罰錢銀賬債漲買賣貿順風場廠礦鐵鋼氣線車輛飛儲貨郵遞裝載積溫濕乾澇災盪戰爭軍隊帥槍彈藥醫療護細針劑診斷屬親團議談簽約條項劃審稅匯兌換鈔紙貸補貼貧窮參罷脹譯訊際腦頁瀏覽尋雲復製貴賤樂歡憂慮聞觸懷決選擇緣禍隨級總節欄態狀況釋錯";
const TRAD_RE = new RegExp("[" + TRAD_ONLY + "]", "u");

/* 该用简体中文的地方（概括、主题名、缺口描述、选题题目）：至少有一个汉字，没有日文假名、韩文，没有繁体专用字 */
export function isSimplifiedChinese(text) {
  const s = String(text ?? "");
  if (!s.trim()) return false;
  if (!HAN_RE.test(s)) return false;
  if (KANA_RE.test(s)) return false;
  if (TRAD_RE.test(s)) return false;
  return true;
}

/* 英文摘录：有拉丁字母、没有汉字（P48 第⑤条：英文摘录要由模型翻译成中文） */
export function isEnglishQuote(text) {
  const s = String(text ?? "");
  return /[A-Za-z]/.test(s) && !HAN_RE.test(s);
}

/* ---------- 解析一张卡片 ---------- */

/* normalizeItem：整理成统一的样子；返回 { item, text, quote, page, notFound } 或 null（这一项读不出来） */
function normalizeItem(raw, nameFallback) {
  if (!raw || typeof raw !== "object") return null;
  const text = typeof raw.text === "string" ? raw.text.trim() : (typeof raw.summary === "string" ? raw.summary.trim() : "");
  const quoteRaw = typeof raw.quote === "string" ? raw.quote : (typeof raw.excerpt === "string" ? raw.excerpt : "");
  let quote = quoteRaw.trim();
  let page = raw.page;
  /* 只有明确写了 notFound 或摘录是「文中未找到」才算找不到；摘录空着算缺项（P10） */
  const notFound = raw.notFound === true || quote === NOT_FOUND;
  if (notFound) { quote = NOT_FOUND; page = null; }
  else {
    if (typeof page === "string" && page.trim() !== "" && /^\d+$/.test(page.trim())) page = Number(page.trim());
    if (typeof page === "string" && /^第\s*\d+\s*页$/.test(page.trim())) page = Number(page.replace(/\D/g, ""));
  }
  const ref = typeof raw.ref === "string" ? raw.ref : (typeof raw.source === "string" ? raw.source : (typeof raw.文献 === "string" ? raw.文献 : ""));
  return { item: typeof raw.item === "string" && raw.item.trim() ? raw.item.trim() : nameFallback, text, quote, page: page == null ? null : page, notFound, ref: ref || null };
}

/* parseCard(content, { pageCount, allowedRefs, fromQuotes })
   返回 { ok: true, card } 或 { ok: false, kind, reason }。card = { items: [5 项，按 CARD_ITEMS 的顺序], notFoundCount }
   pageCount：这篇的页数（null 表示不知道，不查页码范围）
   allowedRefs：本次清单里的文献名和编号（null 表示不查）
   fromQuotes：汇总时输入的摘录 [{ quote, page }]，输出的每一条非「文中未找到」项都必须和其中一条逐字一致（规范化后）且页码相同 */
export function parseCard(content, { pageCount = null, allowedRefs = null, fromQuotes = null } = {}) {
  const fail = (kind, detail) => ({ ok: false, kind, reason: INVALID[kind] + (detail ? "：" + detail : "") });
  const s = String(content ?? "").trim();
  if (!s) return fail("EMPTY");
  if (looksLikeRefusal(s)) return fail("REFUSE");
  const obj = extractJson(s);
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.items)) return fail("FORMAT");
  const rawItems = obj.items.map((r, i) => normalizeItem(r, CARD_ITEMS[i])).filter(Boolean);
  if (rawItems.length !== CARD_ITEMS.length) return fail("MISSING", "应为 " + CARD_ITEMS.length + " 项，读到 " + rawItems.length + " 项");
  /* 按 5 项的名字对回去；模型改了名字的，按顺序对 */
  const items = CARD_ITEMS.map((name, i) => {
    const exact = rawItems.find(r => r.item === name);
    return exact || rawItems[i];
  });
  if (items.some(r => !r)) return fail("MISSING");
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    it.item = CARD_ITEMS[i];
    if (it.notFound) { if (!it.text) it.text = NOT_FOUND; continue; }
    if (!it.text) return fail("MISSING", CARD_ITEMS[i] + "没有概括");
    if (!it.quote) return fail("MISSING", CARD_ITEMS[i] + "没有摘录");
    if (typeof it.page !== "number" || !Number.isInteger(it.page) || it.page < 1) return fail("PAGE", CARD_ITEMS[i] + "的页码「" + it.page + "」不是正整数");
    if (pageCount != null && it.page > pageCount) return fail("PAGE", CARD_ITEMS[i] + "写了第 " + it.page + " 页，这篇共 " + pageCount + " 页");
    if (!isSimplifiedChinese(it.text)) return fail("LANGUAGE", CARD_ITEMS[i]);
    if (allowedRefs && it.ref && !allowedRefs.includes(it.ref)) return fail("REF", it.ref);
    if (fromQuotes) {
      const q = normalizeText(it.quote);
      if (!fromQuotes.some(f => f.page === it.page && normalizeText(f.quote) === q)) return fail("QUOTE", CARD_ITEMS[i]);
    }
    delete it.ref;
  }
  const notFoundCount = items.filter(it => it.notFound).length;
  return { ok: true, card: { items, notFoundCount } };
}

/* 解析翻译（P48 第⑤条）：返回 { ok: true, translations: [n 句简体中文] } 或 { ok: false, kind, reason } */
export function parseTranslations(content, n) {
  const fail = (kind, detail) => ({ ok: false, kind, reason: INVALID[kind] + (detail ? "：" + detail : "") });
  const s = String(content ?? "").trim();
  if (!s) return fail("EMPTY");
  if (looksLikeRefusal(s)) return fail("REFUSE");
  const obj = extractJson(s);
  if (!obj) return fail("FORMAT");
  let arr = Array.isArray(obj) ? obj : obj.translations ?? obj.translation;
  if (!Array.isArray(arr)) return fail("FORMAT", "没有 translations");
  if (n != null && arr.length !== n) return fail("MISSING", "应为 " + n + " 句，读到 " + arr.length + " 句");
  const out = arr.map(x => (typeof x === "string" ? x : (x && typeof x.text === "string" ? x.text : "")).trim());
  if (out.some(t => !t)) return fail("MISSING", "有空句");
  const bad = out.findIndex(t => !isSimplifiedChinese(t));
  if (bad >= 0) return fail("LANGUAGE", "第 " + (bad + 1) + " 句");
  return { ok: true, translations: out };
}

/* 把卡片整理成要显示的 5 项（给存储和页面）：去掉内部字段 */
export function publicCard(card) {
  return { items: card.items.map(({ ref, ...rest }) => rest), notFoundCount: card.notFoundCount };
}
