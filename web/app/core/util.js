/* 通用工具：转义、格式化、浏览器支持判断。
   ES 模块：网页里用 <script type="module"> 加载，Node 里直接 import。
   写法照 05-原型/index.html 的 esc、fmtMB、fmtSize、fmtMoney、fmtT、browserProblem。 */

/* ---------- 转义：所有要显示到页面上的文字都经过它（04 的 P40、TB121） ---------- */

const ESCAPE_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ESCAPE_MAP[c]);
}

/* 随机编号（文件、窗口等的 id），写法照原型 */
export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/* ---------- 格式化（写法照原型） ---------- */

/* 字节数 -> "12.3 MB" / "850 KB" */
export function formatMB(m) {
  return m >= 1 ? (m >= 10 ? m.toFixed(0) : m.toFixed(1)) + " MB" : Math.round(m * 1024) + " KB";
}
export function formatSize(bytes) {
  return formatMB((Number(bytes) || 0) / 1048576);
}
/* 元 -> "0.35 元" / "12.4 元" */
export function formatMoney(yuan) {
  const y = Number(yuan) || 0;
  return (y < 1 ? y.toFixed(2) : y.toFixed(1)) + " 元";
}
/* token 数 -> "8500" / "12.5 万" */
export function formatTokens(n) {
  const v = Number(n) || 0;
  return v >= 10000 ? Math.round(v / 1000) / 10 + " 万" : String(Math.round(v));
}
/* 秒 -> "不到 1 秒" / "45 秒" / "12 分钟" / "2 小时 5 分钟" */
export function formatDuration(seconds) {
  const s = Number(seconds) || 0;
  if (s < 1) return "不到 1 秒";
  if (s < 60) return Math.round(s) + " 秒";
  const min = Math.round(s / 60);
  if (min < 60) return min + " 分钟";
  return Math.floor(min / 60) + " 小时 " + (min % 60) + " 分钟";
}

/* ---------- 浏览器支持（04 的 P30、ER27） ----------
   网页里写明支持的最低版本号。用低于它的 Chrome 或 Edge、其它浏览器、手机打开时，
   页面顶部提示「请用电脑上最新版的 Chrome 或 Edge 打开」，不拦着。
   定 140 的依据：pdf.js 6.5 的正式版用到 Uint8Array.fromBase64 / toHex（Chrome 140 起才有），
   还有 Promise.withResolvers（119）、Promise.try（128）、Math.sumPrecise（136）。 */

export const MIN_BROWSER = Object.freeze({ chrome: 140, edge: 140 });
export const MIN_BROWSER_LABEL = "Chrome 140、Edge 140";
export const UNSUPPORTED_BROWSER_MESSAGE = "请用电脑上最新版的 Chrome 或 Edge 打开";

/* 返回 null 表示没问题；否则返回 { message: 顶部提示的原句, reason: 原因 } */
export function browserProblem(ua, width) {
  ua = String(ua || "");
  const problem = reason => ({ message: UNSUPPORTED_BROWSER_MESSAGE, reason });
  const mobile = /Mobile|Android|iPhone|iPad|iPod/i.test(ua);
  if (mobile) return problem("手机不做适配，请换成电脑打开。");
  if (typeof width === "number" && width > 0 && width < 900) return problem("窄屏幕不做适配，请把浏览器窗口放宽，或者换成电脑打开。");
  if (/OPR\/|Opera/i.test(ua)) return problem("现在用的不是 Chrome 或 Edge（支持的最低版本：" + MIN_BROWSER_LABEL + "）。");
  const edg = ua.match(/Edg\/(\d+)/);
  const chr = edg ? null : ua.match(/Chrome\/(\d+)/);
  if (!edg && !chr) return problem("现在用的不是 Chrome 或 Edge（支持的最低版本：" + MIN_BROWSER_LABEL + "）。");
  const name = edg ? "Edge" : "Chrome";
  const ver = Number((edg || chr)[1]);
  const min = edg ? MIN_BROWSER.edge : MIN_BROWSER.chrome;
  if (ver < min) return problem("现在的 " + name + " 版本 " + ver + " 低于支持的最低版本 " + min + "，请更新浏览器。");
  return null;
}
