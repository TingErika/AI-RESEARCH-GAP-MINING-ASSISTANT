/* 自测：util.js（转义、格式化、浏览器支持判断） */
import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml, formatMB, formatSize, formatMoney, formatTokens, formatDuration,
  browserProblem, MIN_BROWSER, MIN_BROWSER_LABEL, UNSUPPORTED_BROWSER_MESSAGE,
} from "../../web/app/core/util.js";

const CHROME = v => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + v + ".0.0.0 Safari/537.36";
const EDGE = v => CHROME(v) + " Edg/" + v + ".0.0.0";

test("escapeHtml：五个字符都转义，空值给空串，普通文字不变", () => {
  assert.equal(escapeHtml("<a href=\"x\">&'</a>"), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(123), "123");
  assert.equal(escapeHtml("人工智能 与 employment"), "人工智能 与 employment");
  assert.equal(escapeHtml("<img src=x onerror=alert(1)>"), "&lt;img src=x onerror=alert(1)&gt;");
});

test("格式化：文件大小、金额、token 数、用时（写法照原型）", () => {
  assert.equal(formatMB(0), "0 KB");
  assert.equal(formatMB(0.5), "512 KB");
  assert.equal(formatMB(1.5), "1.5 MB");
  assert.equal(formatMB(12.34), "12 MB");
  assert.equal(formatSize(0), "0 KB");
  assert.equal(formatSize(500), "0 KB");            /* 原型的算法：不到 512 字节四舍五入成 0 KB */
  assert.equal(formatSize(600), "1 KB");
  assert.equal(formatSize(1.5 * 1048576), "1.5 MB");
  assert.equal(formatSize(20.5 * 1048576), "21 MB");
  assert.equal(formatMoney(0), "0.00 元");
  assert.equal(formatMoney(0.354), "0.35 元");
  assert.equal(formatMoney(0.999), "1.00 元");
  assert.equal(formatMoney(12.34), "12.3 元");
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(8500), "8500");
  assert.equal(formatTokens(123456), "12.3 万");
  assert.equal(formatDuration(0), "不到 1 秒");
  assert.equal(formatDuration(0.5), "不到 1 秒");
  assert.equal(formatDuration(45), "45 秒");
  assert.equal(formatDuration(720), "12 分钟");
  assert.equal(formatDuration(7500), "2 小时 5 分钟");
});

test("browserProblem：电脑上够新的 Chrome 和 Edge 没问题", () => {
  assert.equal(browserProblem(CHROME(MIN_BROWSER.chrome), 1400), null);
  assert.equal(browserProblem(CHROME(MIN_BROWSER.chrome + 10), 1400), null);
  assert.equal(browserProblem(EDGE(MIN_BROWSER.edge), 1400), null);
});

test("browserProblem：不是 Chrome 或 Edge、版本太低、手机、窄屏幕、Opera 都给同一句提示，并带原因", () => {
  const firefox = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0";
  const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  const android = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36";
  const opera = CHROME(150) + " OPR/135.0.0.0";
  const cases = [
    [browserProblem(firefox, 1400), "不是 Chrome 或 Edge"],
    [browserProblem(safari, 1400), "不是 Chrome 或 Edge"],
    [browserProblem(opera, 1400), "不是 Chrome 或 Edge"],
    [browserProblem(CHROME(MIN_BROWSER.chrome - 1), 1400), "低于支持的最低版本"],
    [browserProblem(EDGE(MIN_BROWSER.edge - 1), 1400), "低于支持的最低版本"],
    [browserProblem(iphone, 390), "手机"],
    [browserProblem(android, 412), "手机"],
    [browserProblem(CHROME(150), 600), "窄屏幕"],
    [browserProblem("", 1400), "不是 Chrome 或 Edge"],
  ];
  for (const [p, word] of cases) {
    assert.ok(p, "应该有提示");
    assert.equal(p.message, UNSUPPORTED_BROWSER_MESSAGE);
    assert.equal(p.message, "请用电脑上最新版的 Chrome 或 Edge 打开");
    assert.ok(p.reason.includes(word), "原因里应该说明：" + word + "，实际：" + p.reason);
  }
  assert.ok(browserProblem(CHROME(MIN_BROWSER.chrome - 1), 1400).reason.includes(String(MIN_BROWSER.chrome)));
  assert.ok(browserProblem(firefox, 1400).reason.includes(MIN_BROWSER_LABEL));
});
