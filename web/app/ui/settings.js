/* 第 1 步「设置」这一屏（04 的 4.2、TB101 的页面部分）。
   厂商还没有定（04 的 P1），普通模式下三家候选都列出来但不可选，模型框空着，「测试连接」不可点；
   ?mock=1 时多一个「模拟接口（测试用）」，选它就能走通「测试连接」。
   不编造任何厂商的模型名和价格。 */

import { escapeHtml as esc } from "../core/util.js";
import { MIN_BROWSER_LABEL } from "../core/util.js";
import { READONLY_MSG } from "./state.js";

const CANDIDATES = ["DeepSeek", "火山方舟", "阿里百炼"];
const TERMS = {
  "API Key": "调用大模型时要填的凭证，花的是谁的额度就用谁的。",
};

function term(name) {
  return '<span class="term" data-term="' + esc(name) + '" title="' + esc(TERMS[name] || "") + '">' + esc(name) + '<sup>ⓘ</sup></span><span class="texp">（' + esc((TERMS[name] || "").replace(/。$/, "")) + "）</span>";
}

export function renderSettings(ctx) {
  const { S, settings, mock } = ctx;
  const isMock = mock && settings.vendor === "mock";
  const canTest = isMock && !!settings.key;
  const v = CANDIDATES.map(n => '<option disabled>' + esc(n) + "</option>").join("");
  const vendor = mock
    ? '<option value=""' + (isMock ? "" : " selected") + '>请选择</option><option value="mock"' + (isMock ? " selected" : "") + ">模拟接口（测试用）</option>" + v
    : '<option selected>首版接哪一家还没有定</option>' + v;
  const vendorExp = mock
    ? "首版接哪一家厂商还没有定（三家候选里对比以后定）。测试模式只能选模拟接口。"
    : "首版接哪一家厂商还没有定：三家候选（DeepSeek、火山方舟、阿里百炼）对比以后定。定下来以前只能先填 Key，不能测试连接。";
  const model = isMock ? "<option selected>模拟接口（测试用）</option>" : '<option selected>—（厂商定了以后再选）</option>';
  let h = '<h1>1 设置</h1><p class="lead">先选好模型，填上你自己的 ' + term("API Key") + "，连得上再往下走。</p>";
  h += '<div class="box"><label class="fld"><span class="t">厂商</span><select data-bind="vendor">' + vendor + "</select><span class=\"exp\">" + esc(vendorExp) + "</span></label>";
  h += '<label class="fld"><span class="t">模型</span><select disabled>' + model + "</select></label>";
  h += '<label class="fld"><span class="t">API Key</span><div class="row"><input type="' + (S.keyShow ? "text" : "password") + '" data-live="key" id="keyIn" value="' + esc(settings.key) + '" placeholder="粘贴你的 Key" autocomplete="off" spellcheck="false">' +
    '<button type="button" data-act="keyShow">' + (S.keyShow ? "隐藏" : "显示") + '</button><button type="button" data-act="keyClear">清除 Key</button></div><span class="exp">Key 只保存在你的电脑上，可随时修改或清除。</span></label>';
  h += '<div class="row"><button type="button" class="primary" data-act="test"' + (canTest ? "" : " disabled") + '>测试连接</button><span class="small muted">会分别测文字模型和看图模型，各发一次很短的请求。</span></div><div id="testRes">' + testResHtml(S) + "</div></div>";
  h += '<details><summary>还没有 Key？</summary><p class="small muted">首版接哪一家厂商还没有定。注册、充值、复制 Key 的办法，等厂商定了再补在这里。</p></details>';
  h += '<p class="small muted">支持的浏览器：电脑上最新版的 Chrome 或 Edge，最低版本 ' + esc(MIN_BROWSER_LABEL) + "。</p>";
  return h;
}

function testResHtml(S) {
  if (!S.testRes) return "";
  return S.testRes.ok ? '<div class="box green">' + esc(S.testRes.msg) + "</div>" : '<div class="box red">' + esc(S.testRes.msg) + "</div>";
}

export function initSettings(ctx) {
  const { frame, S } = ctx;
  frame.act("keyShow", () => { S.keyShow = !S.keyShow; frame.renderStep(1); });
  frame.act("keyClear", () => {
    frame.confirmBox("清除以后，要用模型的功能都不能用，直到你重新填入 Key。确定清除吗？", "清除", async () => {
      await ctx.setSettings({ key: "" });
      S.tested = false; S.testRes = null;
      ctx.changed(); frame.renderStep(1); frame.renderFoot();
    });
  });
  frame.act("test", async (ds, btn) => {
    if (S.readOnly) { frame.toast(READONLY_MSG, "err"); return; }
    const key = (ctx.settings.key || "").trim();
    if (!key) { S.tested = false; S.testRes = { ok: false, msg: "还没有填 Key。请先粘贴你的 API Key。" }; ctx.changed(); frame.renderStep(1); frame.renderFoot(); return; }
    btn.disabled = true; btn.textContent = "正在测试…";
    const kind = ctx.mock ? (document.getElementById("mockTest")?.value || "") : "";
    let res;
    if (ctx.mock && ctx.settings.vendor === "mock") res = await ctx.mockTest(kind);
    else res = { ok: false, msg: "首版接哪一家厂商还没有定，现在不能测试连接。" };
    S.testRes = { ok: res.ok, msg: res.msg };
    S.tested = !!res.ok;
    ctx.changed(); frame.renderStep(1); frame.renderFoot();
  });
  frame.live("key", async (ds, el) => {
    await ctx.setSettings({ key: el.value });
    S.tested = false; S.testRes = null;
    /* 只改输入框，不重画整屏（重画会丢光标） */
    const btn = document.querySelector('[data-act="test"]');
    if (btn && ctx.mock) btn.disabled = !(ctx.settings.vendor === "mock" && el.value.trim());
    frame.renderFoot();
  });
  frame.bind("vendor", async (ds, el) => {
    await ctx.setSettings({ vendor: el.value, model: "" });
    S.tested = false; S.testRes = null;
    ctx.changed(); frame.renderStep(1); frame.renderFoot();
  });
}
