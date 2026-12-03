/* 第 1 步「设置」这一屏（04 的 4.2、TB101、TB102 的页面部分）。
   v0.1（第 1 步）：厂商没有定，三家候选都列出来但不可选，模型框空着，「测试连接」不可点；?mock=1 时多一个「模拟接口（测试用）」。
   v0.5（第 4 步，2026-12-02 顺手做的）：「还没有 Key？」的三步各给自己的页面链接（注册、充值、API Key）。
   v0.2（第 3 步第二段）：处理进行中锁住厂商、模型、Key，旁边写明「处理结束后才能修改」（P2）；「还没有 Key？」的三步说明搭好结构；
     Key 改了以后告诉处理流程（ctx.process.noteSettings）。
   v0.3（2026-12-02，外观重做）：设置盒子里厂商、模型并排，Key 和「测试连接」各占一整行（只加了 class）。
   v0.4（2026-12-02，第 2 步「接真厂商」）：DeepSeek 官方可以选（厂商配置在 core/vendors.js），火山方舟、阿里百炼仍列着但「还没有验证，暂不可选」；
     选了 DeepSeek 以后文字模型可以选（默认 deepseek-flash，另一个 deepseek-v4-pro），看图模型固定 deepseek-flash（写在旁边）；
     厂商下面多一个折叠面板「单价和时段」（单价表、时段表，照 DeepSeek 官网 2026 年 12 月的数，注明「实际以厂商账单为准」）；
     「测试连接」在真实模式下发真实请求（core/connect.js：文字一次、看图一次），成功、失败各有中文说明，失败时说明是哪一个模型不通；
     「还没有 Key？」按 TB102 写 DeepSeek 的三步说明，带开放平台的链接，预计花费按 04 的 P6 的估法用代码算出一个范围并写明是估算。
     测试模式（?mock=1）还是只能选模拟接口，不显示单价和金额（测试报告的「没有编造价格」那一项照旧）。 */

import { escapeHtml as esc } from "../core/util.js";
import { MIN_BROWSER_LABEL } from "../core/util.js";
import { LOCK_MSG } from "../core/process-util.js";
import { READONLY_MSG } from "./state.js";
import { createModel } from "../core/model.js";
import { runConnectionTest } from "../core/connect.js";
import { VENDOR_ORDER, getVendor, isSelectable, listModels, defaultTextModel, visionModelOf, priceRows, PRICE_NOTE, PEAK_RULE, isPeakTime, beijingTimeText, estimateRunCost, estimateSentence } from "../core/vendors.js";

const TERMS = {
  "API Key": "调用大模型时要填的凭证，花的是谁的额度就用谁的。",
};
const $ = id => document.getElementById(id);
const VENDOR_PENDING = "首版厂商用 DeepSeek 官方；火山方舟、阿里百炼还没有验证，暂不可选";
const TEST_TIMEOUT_MS = 30000;

function term(name) {
  return '<span class="term" data-term="' + esc(name) + '" title="' + esc(TERMS[name] || "") + '">' + esc(name) + '<sup>ⓘ</sup></span><span class="texp">（' + esc((TERMS[name] || "").replace(/。$/, "")) + "）</span>";
}

function vendorOptions(mock, vendor) {
  /* 三家候选的顺序固定在 vendors.js；可选的才带 value */
  const opts = VENDOR_ORDER.map(id => {
    const v = getVendor(id);
    const sel = vendor === id ? " selected" : "";
    return isSelectable(id) && !mock ? '<option value="' + id + '"' + sel + ">" + esc(v.name) + "</option>" : '<option disabled>' + esc(v.name) + "</option>";
  }).join("");
  if (!mock) return opts;
  return '<option value=""' + (vendor === "mock" ? "" : " selected") + '>请选择</option><option value="mock"' + (vendor === "mock" ? " selected" : "") + ">模拟接口（测试用）</option>" + opts;
}

function vendorExplain(mock, vendor) {
  if (mock) return "首版厂商用 DeepSeek 官方（正常模式下可以选）。测试模式只能选模拟接口；火山方舟、阿里百炼还没有验证，暂不可选。";
  if (isSelectable(vendor)) return "首版厂商是 " + getVendor(vendor).name + " 官方，已经接上。火山方舟、阿里百炼还没有验证，暂不可选。";
  return VENDOR_PENDING + "。";
}

function modelHtml(mock, vendor, textModel, dis) {
  if (mock) return '<label class="fld"><span class="t">模型</span><select disabled><option selected>' + (vendor === "mock" ? "模拟接口（测试用）" : "—（厂商定了以后再选）") + "</option></select></label>";
  if (!isSelectable(vendor)) return '<label class="fld"><span class="t">模型</span><select disabled><option selected>—（厂商定了以后再选）</option></select></label>';
  const models = listModels(vendor);
  const cur = models.some(m => m.id === textModel) ? textModel : defaultTextModel(vendor);
  const opts = models.map(m => {
    const note = m.vision ? "价格较低，带图像理解" : "价格较高，没有图像理解";
    return '<option value="' + esc(m.id) + '"' + (m.id === cur ? " selected" : "") + ">" + esc(m.id) + "（" + esc(m.fullName) + "，" + note + "）</option>";
  }).join("");
  const vision = visionModelOf(vendor);
  return '<label class="fld"><span class="t">模型</span><select data-bind="model"' + dis + ">" + opts + "</select>" +
    '<span class="exp">这里选的是文字模型，用来整理要点卡片、归类、找缺口、出选题。看图模型固定是 ' + esc(vision) + "（只有它带图像理解），用来识别扫描件；文字模型选别的也不影响看图。</span></label>";
}

/* 单价表和时段表（04 的 P7 第④条、P11）：只在选了可选的厂商时显示 */
function pricePanel(vendor) {
  if (!isSelectable(vendor)) return "";
  const v = getVendor(vendor);
  const rows = priceRows(vendor);
  if (!rows.length) return "";
  const body = rows.map((r, i) => "<tr" + (i > 0 && rows[i - 1].model !== r.model ? ' class="sep"' : "") + "><td>" + (i === 0 || rows[i - 1].model !== r.model ? esc(r.model) : "") + "</td><td>" + esc(r.item) + "</td><td>" + r.offPeak + "</td><td>" + r.peak + "</td></tr>").join("");
  const peak = isPeakTime(vendor);
  return '<details id="priceBox"' + ">" + '<summary>单价和时段（' + esc(v.name) + " 官方，" + esc(PRICE_NOTE) + "）</summary>" +
    '<table class="price"><thead><tr><th>模型</th><th>项目</th><th>空闲时段</th><th>高峰时段</th></tr></thead><tbody>' + body + "</tbody></table>" +
    '<p class="small">单价是每百万 token 多少元（元 / 百万 token）。' + esc(PEAK_RULE.peak) + "；" + esc(PEAK_RULE.offPeak) + "。</p>" +
    '<p class="small">现在是北京时间 ' + esc(beijingTimeText()) + "，属于" + (peak ? "高峰时段" : "空闲时段") + "。厂商改价后由开发者更新网页、重新发布。</p>" +
    '<p class="small muted">价格出处：<a href="' + esc(v.pricingUrl) + '" target="_blank" rel="noopener">' + esc(v.pricingUrl) + "</a></p></details>";
}

/* 「还没有 Key？」（TB102）：选了 DeepSeek 写它的三步说明（带开放平台链接、预计花费）；没有选厂商时只写结构 */
function helpHtml(vendor, open) {
  if (isSelectable(vendor)) {
    const v = getVendor(vendor);
    const est = estimateRunCost(vendor, defaultTextModel(vendor), { peak: false });
    const sentence = est ? esc(estimateSentence(est)) : "暂时估不出来";
    const a = (url, text) => '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(text || url) + "</a>";
    const link = a(v.platformUrl);
    /* v0.5（第 4 步顺手做的）：三步各给自己的页面链接（注册、充值、API Key），开放平台首页留着做总入口 */
    const pg = v.pages || {};
    const signup = pg.signup ? "：" + a(pg.signup) : "：" + link;
    const topUp = pg.topUp ? "：" + a(pg.topUp) : "";
    const apiKeys = pg.apiKeys ? "：" + a(pg.apiKeys) : "";
    return '<details id="helpBox"' + (open ? " open" : "") + '><summary>还没有 Key？</summary><p>照下面三步做（厂商是 ' + esc(v.name) + " 官方，开放平台：" + link + "）：</p><ol class=\"help-steps\">" +
      "<li><b>注册</b>：在 " + esc(v.name) + " 开放平台注册（用手机号或邮箱）" + signup + "。</li>" +
      "<li><b>充值</b>：在 " + esc(v.name) + " 开放平台的充值页充值" + topUp + "。预计花费的口径：" + sentence + "。" + (est ? esc(est.note) : "有了单价表以后才能算。") + "</li>" +
      "<li><b>复制 Key</b>：在 " + esc(v.name) + " 开放平台的 API Key 页面新建一个 Key" + apiKeys + "，复制后粘贴到上面的输入框。</li></ol>" +
      '<p class="small muted">单价和时段见上面的「单价和时段」面板。页面上不会出现编造的价格。</p></details>';
  }
  return '<details id="helpBox"' + (open ? " open" : "") + '><summary>还没有 Key？</summary><p>照下面三步做：</p><ol class="help-steps">' +
    "<li><b>注册</b>：在厂商的网站注册（用手机号或邮箱）。" + esc(VENDOR_PENDING) + "；选了 DeepSeek 以后，这里会给出注册、充值、复制 Key 的链接和预计花费。</li>" +
    "<li><b>充值</b>：在厂商的充值页充值。预计花费的口径：按 58 篇样本、用价格较低的模型估，跑一次大约多少钱。具体金额要在选了 DeepSeek 以后才算得出来。</li>" +
    "<li><b>复制 Key</b>：在厂商平台的 API Key 页面新建一个 Key，复制后粘贴到上面的输入框。</li></ol>" +
    '<p class="small muted">火山方舟、阿里百炼还没有验证，暂时不接；页面上不会出现编造的价格。</p></details>';
}
export function renderSettings(ctx) {
  const { S, settings, mock } = ctx;
  const isMock = mock && settings.vendor === "mock";
  const vendor = settings.vendor;
  const selectable = !mock && isSelectable(vendor);
  const textModel = settings.model || defaultTextModel(vendor);
  const canTest = (isMock || selectable) && !!settings.key;
  /* 处理进行中不能改厂商、模型、Key（P2）：锁住，旁边写明原因 */
  const lock = !!(ctx.process && S.started && !ctx.process.lockInfo().allowed);
  const dis = lock ? " disabled" : "";
  let h = '<h1>1 设置</h1><p class="lead">先选好模型，填上你自己的 ' + term("API Key") + "，连得上再往下走。</p>";
  h += '<div class="box form"><label class="fld"><span class="t">厂商</span><select data-bind="vendor"' + dis + ">" + vendorOptions(mock, vendor) + "</select><span class=\"exp\">" + vendorExplain(mock, vendor) + "</span></label>";
  h += modelHtml(mock, vendor, textModel, dis);
  h += '<label class="fld span2"><span class="t">API Key</span><div class="row"><input type="' + (S.keyShow ? "text" : "password") + '" data-live="key" id="keyIn" value="' + esc(settings.key) + '" placeholder="粘贴你的 Key" autocomplete="off" spellcheck="false"' + dis + ">" +
    '<button type="button" data-act="keyShow">' + (S.keyShow ? "隐藏" : "显示") + '</button><button type="button" data-act="keyClear"' + dis + ">清除 Key</button></div>" +
    (lock ? '<span class="exp" id="lockMsg">' + esc(LOCK_MSG) + "。想改，先回到「处理」点「停止处理」。</span>" : '<span class="exp">Key 只保存在你的电脑上，可随时修改或清除。</span>') + "</label>";
  h += '<div class="row span2"><button type="button" class="primary" data-act="test"' + (canTest ? "" : " disabled") + '>测试连接</button><span class="small muted">会分别测文字模型和看图模型，各发一次很短的请求。</span></div><div id="testRes" class="span2">' + testResHtml(S) + "</div></div>";
  h += pricePanel(vendor);
  h += helpHtml(vendor, S.helpOpen);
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
  const canTestNow = () => !!ctx.settings.key && ((ctx.mock && ctx.settings.vendor === "mock") || (!ctx.mock && isSelectable(ctx.settings.vendor)));
  const resetTest = () => { S.tested = false; S.testRes = null; };
  /* 「还没有 Key？」展开的状态留着，重画时不收起来 */
  $("wizard").addEventListener("toggle", e => { if (e.target && e.target.id === "helpBox") S.helpOpen = !!e.target.open; }, true);
  frame.act("keyShow", () => { S.keyShow = !S.keyShow; frame.renderStep(1); });
  frame.act("keyClear", () => {
    if (locked()) return;
    frame.confirmBox("清除以后，要用模型的功能都不能用，直到你重新填入 Key。确定清除吗？", "清除", async () => {
      await ctx.setSettings({ key: "" });
      resetTest();
      noteSettings();
      ctx.changed(); frame.renderStep(1); frame.renderFoot();
    });
  });
  frame.act("test", async (ds, btn) => {
    if (S.readOnly) { frame.toast(READONLY_MSG, "err"); return; }
    const key = (ctx.settings.key || "").trim();
    if (!key) { resetTest(); S.testRes = { ok: false, msg: "还没有填 Key。请先粘贴你的 API Key。" }; ctx.changed(); frame.renderStep(1); frame.renderFoot(); return; }
    btn.disabled = true; btn.textContent = "正在测试…";
    let res;
    if (ctx.mock && ctx.settings.vendor === "mock") res = await ctx.mockTest(document.getElementById("mockTest")?.value || "");
    else if (isSelectable(ctx.settings.vendor)) {
      /* 真实厂商：按 core/vendors.js 的配置发真实请求（文字一次、看图一次） */
      const vendor = ctx.settings.vendor;
      const model = createModel({ provider: vendor, apiKey: key, model: ctx.settings.model || defaultTextModel(vendor), timeoutMs: TEST_TIMEOUT_MS });
      const r = await runConnectionTest(model, { timeoutMs: TEST_TIMEOUT_MS });
      const suffix = "（文字模型 " + (ctx.settings.model || defaultTextModel(vendor)) + "，看图模型 " + visionModelOf(vendor) + "）";
      res = { ok: r.ok, msg: r.msg + suffix };
    } else res = { ok: false, msg: "还没有选定厂商，现在不能测试连接。" };
    S.testRes = { ok: res.ok, msg: res.msg };
    S.tested = !!res.ok;
    ctx.changed(); frame.renderStep(1); frame.renderFoot();
  });
  frame.live("key", async (ds, el) => {
    if (locked()) return;
    await ctx.setSettings({ key: el.value });
    resetTest();
    noteSettings();
    /* 只改输入框，不重画整屏（重画会丢光标） */
    const btn = document.querySelector('[data-act="test"]');
    if (btn) btn.disabled = !canTestNow();
    frame.renderFoot();
  });
  frame.bind("vendor", async (ds, el) => {
    if (locked()) return;
    const vendor = el.value;
    await ctx.setSettings({ vendor, model: (!ctx.mock && isSelectable(vendor)) ? defaultTextModel(vendor) : "" });
    resetTest();
    noteSettings();
    ctx.changed(); frame.renderStep(1); frame.renderFoot();
  });
  frame.bind("model", async (ds, el) => {
    if (locked()) return;
    await ctx.setSettings({ model: el.value });
    resetTest();
    noteSettings();
    ctx.changed(); frame.renderStep(1); frame.renderFoot();
  });
}
