/* 第 1 步「设置」这一屏（04 的 4.2、TB101、TB102 的页面部分）。
   厂商还没有定（04 的 P1），普通模式下三家候选都列出来但不可选，模型框空着，「测试连接」不可点；
   ?mock=1 时多一个「模拟接口（测试用）」，选它就能走通「测试连接」。
   不编造任何厂商的模型名和价格。
   v0.2（第 3 步第二段）：处理进行中锁住厂商、模型、Key，旁边写明「处理结束后才能修改」（P2）；
   「还没有 Key？」的三步说明（注册、充值、复制 Key）搭好结构，写明预计花费的口径（P48 第③条），厂商网站的链接和金额等厂商选定以后补；
   Key 改了以后告诉处理流程（ctx.process.noteSettings），停止后改过的继续以前要确认。
   v0.3（2026-12-02，外观重做）：设置盒子里厂商、模型并排，Key 和「测试连接」各占一整行（只加了 class，文字、控件、行为没动）。 */

import { escapeHtml as esc } from "../core/util.js";
import { MIN_BROWSER_LABEL } from "../core/util.js";
import { LOCK_MSG } from "../core/process-util.js";
import { READONLY_MSG } from "./state.js";

const CANDIDATES = ["DeepSeek", "火山方舟", "阿里百炼"];
const TERMS = {
  "API Key": "调用大模型时要填的凭证，花的是谁的额度就用谁的。",
};
/* 「还没有 Key？」里预计花费的口径（04 的 P48 第③条）：按 58 篇样本、用价格较低的模型估。数字要等厂商选定、有了单价表才有 */
const COST_BASIS = "按 58 篇样本、用价格较低的模型估";
const VENDOR_PENDING = "首版接哪一家厂商还没有定，选定以后补上";
const $ = id => document.getElementById(id);

function term(name) {
  return '<span class="term" data-term="' + esc(name) + '" title="' + esc(TERMS[name] || "") + '">' + esc(name) + '<sup>ⓘ</sup></span><span class="texp">（' + esc((TERMS[name] || "").replace(/。$/, "")) + "）</span>";
}

export function renderSettings(ctx) {
  const { S, settings, mock } = ctx;
  const isMock = mock && settings.vendor === "mock";
  const canTest = isMock && !!settings.key;
  /* 处理进行中不能改厂商、模型、Key（P2）：锁住，旁边写明原因 */
  const lock = !!(ctx.process && S.started && !ctx.process.lockInfo().allowed);
  const dis = lock ? " disabled" : "";
  const v = CANDIDATES.map(n => '<option disabled>' + esc(n) + "</option>").join("");
  const vendor = mock
    ? '<option value=""' + (isMock ? "" : " selected") + '>请选择</option><option value="mock"' + (isMock ? " selected" : "") + ">模拟接口（测试用）</option>" + v
    : '<option selected>首版接哪一家还没有定</option>' + v;
  const vendorExp = mock
    ? "首版接哪一家厂商还没有定（三家候选里对比以后定）。测试模式只能选模拟接口。"
    : "首版接哪一家厂商还没有定：三家候选（DeepSeek、火山方舟、阿里百炼）对比以后定。定下来以前只能先填 Key，不能测试连接。";
  const model = isMock ? "<option selected>模拟接口（测试用）</option>" : '<option selected>—（厂商定了以后再选）</option>';
  let h = '<h1>1 设置</h1><p class="lead">先选好模型，填上你自己的 ' + term("API Key") + "，连得上再往下走。</p>";
  /* v0.3（外观）：盒子里厂商、模型并排一行（.form 两列网格），Key、测试各占一整行（.span2）；只加了 class，文字和控件没动 */
  h += '<div class="box form"><label class="fld"><span class="t">厂商</span><select data-bind="vendor"' + dis + ">" + vendor + "</select><span class=\"exp\">" + esc(vendorExp) + "</span></label>";
  h += '<label class="fld"><span class="t">模型</span><select disabled>' + model + "</select></label>";
  h += '<label class="fld span2"><span class="t">API Key</span><div class="row"><input type="' + (S.keyShow ? "text" : "password") + '" data-live="key" id="keyIn" value="' + esc(settings.key) + '" placeholder="粘贴你的 Key" autocomplete="off" spellcheck="false"' + dis + ">" +
    '<button type="button" data-act="keyShow">' + (S.keyShow ? "隐藏" : "显示") + '</button><button type="button" data-act="keyClear"' + dis + ">清除 Key</button></div>" +
    (lock ? '<span class="exp" id="lockMsg">' + esc(LOCK_MSG) + "。想改，先回到「处理」点「停止处理」。</span>" : '<span class="exp">Key 只保存在你的电脑上，可随时修改或清除。</span>') + "</label>";
  h += '<div class="row span2"><button type="button" class="primary" data-act="test"' + (canTest ? "" : " disabled") + '>测试连接</button><span class="small muted">会分别测文字模型和看图模型，各发一次很短的请求。</span></div><div id="testRes" class="span2">' + testResHtml(S) + "</div></div>";
  /* 「还没有 Key？」的三步说明（TB102）：结构照原型；厂商网站的链接和金额现在没有（厂商没有选定），如实写 */
  h += '<details id="helpBox"' + (S.helpOpen ? " open" : "") + '><summary>还没有 Key？</summary><p>照下面三步做：</p><ol class="help-steps">' +
    "<li><b>注册</b>：在厂商的网站注册（用手机号或邮箱）。" + esc(VENDOR_PENDING) + "，注册页的链接到时补在这里。</li>" +
    "<li><b>充值</b>：在厂商的充值页充值。预计花费的口径：" + esc(COST_BASIS) + "，跑一次大约多少钱。具体金额要等厂商选定、有了单价表才算得出来，现在还没有算。</li>" +
    "<li><b>复制 Key</b>：在厂商平台的 API Key 页面新建一个 Key，复制后粘贴到上面的输入框。</li></ol>" +
    '<p class="small muted">这一版还没有接任何厂商，上面的链接和金额选定厂商以后补上；页面上不会出现编造的价格。</p></details>';
  h += '<p class="small muted">支持的浏览器：电脑上最新版的 Chrome 或 Edge，最低版本 ' + esc(MIN_BROWSER_LABEL) + "。</p>";
  return h;
}

function testResHtml(S) {
  if (!S.testRes) return "";
  return S.testRes.ok ? '<div class="box green">' + esc(S.testRes.msg) + "</div>" : '<div class="box red">' + esc(S.testRes.msg) + "</div>";
}

export function initSettings(ctx) {
  const { frame, S } = ctx;
  const locked = () => {
    if (!ctx.process || !S.started) return false;
    const r = ctx.process.lockInfo();
    if (!r.allowed) { frame.toast(r.reason || LOCK_MSG, "warn"); frame.renderStep(1); return true; }
    return false;
  };
  /* 设置改了以后告诉处理流程：停止后改过 Key 或模型的，继续以前要确认（P2） */
  const noteSettings = () => { try { ctx.process?.noteSettings(); } catch { /* 处理流程还没接上 */ } };
  /* 「还没有 Key？」展开的状态留着，重画时不收起来 */
  $("wizard").addEventListener("toggle", e => { if (e.target && e.target.id === "helpBox") S.helpOpen = !!e.target.open; }, true);
  frame.act("keyShow", () => { S.keyShow = !S.keyShow; frame.renderStep(1); });
  frame.act("keyClear", () => {
    if (locked()) return;
    frame.confirmBox("清除以后，要用模型的功能都不能用，直到你重新填入 Key。确定清除吗？", "清除", async () => {
      await ctx.setSettings({ key: "" });
      S.tested = false; S.testRes = null;
      noteSettings();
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
    if (locked()) return;
    await ctx.setSettings({ key: el.value });
    S.tested = false; S.testRes = null;
    noteSettings();
    /* 只改输入框，不重画整屏（重画会丢光标） */
    const btn = document.querySelector('[data-act="test"]');
    if (btn && ctx.mock) btn.disabled = !(ctx.settings.vendor === "mock" && el.value.trim());
    frame.renderFoot();
  });
  frame.bind("vendor", async (ds, el) => {
    if (locked()) return;
    await ctx.setSettings({ vendor: el.value, model: "" });
    S.tested = false; S.testRes = null;
    noteSettings();
    ctx.changed(); frame.renderStep(1); frame.renderFoot();
  });
}
