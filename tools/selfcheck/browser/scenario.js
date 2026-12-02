/* 浏览器自测的场景：像使用者一样从「设置」走到「上传」，把 04 的 P4、P14、P27、P30、P31、ER26、ER42、ER43 各走一遍，
   外加测试报告第 4 节 4 条轻微缺陷的回归（E2 崩溃后马上重开、G 里点勾选框、J 里的页面文字、M 一次选 62 个）。
   J 段（v0.4，第 3 步第二段）走到第 3 步「处理」：正常出卡片、查看原文、处理中改 Key 被锁、停止和继续、停止后改 Key 的确认、
   刷新回来接着做、处理新增的 N 篇、失败和四种出错的文案、重试成功、不带它继续、需识别的篇「等待」加原因、Key 无效自动停下、
   限流和网络断开时顶部的说明、自动降并发，每种模拟场景至少触发一次。
   K 段（v0.5，第 2 步「接真厂商」，2026-12-02）普通模式：DeepSeek 可选并默认选中、文字模型可以选、单价表和时段表、「还没有 Key？」的
   DeepSeek 链接和预计花费、没有 Key 时「测试连接」不可点；这一段把页面的 fetch 换成假函数，不发真实网络请求。A 段的说明文字跟着改了。
   run.js 调用 run(page, env)；env = { url, samples, fixtures, check, browser }。 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const READY = "window.fgm && window.fgm.ready";
const st = page => page.eval("window.fgm.getState()");
const toasts = page => page.eval("Array.from(document.querySelectorAll('#toasts .toast')).map(function(t){ return t.textContent; })");
const text = (page, sel) => page.eval("(document.querySelector(" + JSON.stringify(sel) + ") || {}).textContent || ''");
const has = (s, k) => String(s == null ? "" : s).indexOf(k) >= 0;
const READONLY = "已经有一个窗口在用这批文献，请回到原来的窗口";
const STORAGE = "浏览器存储空间不够，已停止保存新的结果";
const BROWSER = "请用电脑上最新版的 Chrome 或 Edge 打开";
const PRIVACY = "文献只在你的浏览器里解析，只发送给你选定的模型厂商，不上传到别的服务器；关闭页面后，文献正文和分析结果清除，标签和笔记留在你的浏览器里。";

async function waitToast(page, k, ms = 6000) {
  return page.waitFor("Array.from(document.querySelectorAll('#toasts .toast')).some(function(t){ return t.textContent.includes(" + JSON.stringify(k) + "); })", ms, 150);
}
async function waitCheckingDone(page, ms = 300000) {
  return page.waitFor(() => window.fgm.getState().checking === 0, ms, 400);
}
/* 会话是改完 300 毫秒以后才写进 IndexedDB 的：刷新、关标签页、开第二个窗口以前先等它写完 */
async function waitSaved(page, ms = 10000) {
  return page.waitFor(() => window.fgm.getState().savePending === false, ms, 100);
}
const byCode = (state, code) => state.files.find(f => new RegExp("^" + code + "[^0-9]").test(f.name));

/* 页面文字里的开发口吻（测试报告缺陷 4）：把 frame.js、placeholder.js 的注释去掉以后，看还有没有「开发步」；
   hints 是 frame.js 里 footState 各步「下一步」旁边的话（第 3 至 7 步那 5 条是纯字符串） */
function devWordsInSources() {
  const ui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "web", "app", "ui");
  const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const bad = [];
  let frame = "";
  for (const name of ["frame.js", "placeholder.js"]) {
    const src = fs.readFileSync(path.join(ui, name), "utf8");
    if (name === "frame.js") frame = src;
    if (has(strip(src), "开发步")) bad.push(name);
  }
  const hints = Array.from(frame.matchAll(/return \[true, "下一步", false, "([^"]*)"\]/g)).map(m => m[1]);
  return { bad, hints };
}
/* 第 3 步「处理」用的小工具（J 段） */
const RUN = page => page.eval("window.fgm.getRun()");
const waitRun = (page, expr, ms = 60000, step = 150) => page.waitFor("(function(){ var r = window.fgm.getRun(); return " + expr + "; })()", ms, step);
const itemOf = (r, code) => (r.items || []).find(i => new RegExp("^" + code + "[^0-9]").test(i.name));
const samplePath = (samples, code) => samples.find(p => new RegExp("[\\\\/]" + code + "[^0-9]").test(p));
/* 测试条上改卡片场景：按篇（N17:timeout 这种写法）、全局、延迟，都从界面上填 */
async function setMock(page, { file, global, delay }) {
  if (file !== undefined) await page.type("#mockFile", file);
  if (global !== undefined) await page.setSelect("#mockScenario", global);
  if (delay !== undefined) await page.type("#mockDelay", delay);
  await page.wait(200);
  return page.eval("window.fgm.mock.scenarios");
}
/* 真实点一下，等到 cond 为真；等不到就再点一次（最多 3 回）。鼠标按下和松开之间碰上页面重画会丢掉点击（页面已经推迟了重画），这里再兜一层 */
async function clickUntil(page, sel, cond, tries = 3, ms = 5000) {
  for (let i = 0; i < tries; i++) {
    const c = await page.click(sel);
    if (c === "disabled" || c === false) { await page.wait(250); continue; }
    if (await page.waitFor(cond, ms, 150)) return true;
    await page.wait(250);
  }
  return !!(await page.waitFor(cond, 300, 100));
}
/* 「清空并重来」→ 第 1 步 → 测试连接 → 下一步到第 2 步 */
async function resetToStep2(page) {
  const okReset = await clickUntil(page, "#mockReset", "document.getElementById('modal').classList.contains('on')", 2, 3000);
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '清空'; }).click()");
  await page.waitFor("window.fgm.getState().files.length === 0 && window.fgm.getState().step === 1", 10000);
  await page.wait(150);
  const okTest = await clickUntil(page, '[data-act="test"]', "window.fgm.getState().tested === true", 3, 5000);
  if (!okReset || !okTest) {
    const d = await page.eval("(function(){ var b = document.querySelector('[data-act=\"test\"]'); return { btn: b ? b.outerHTML.slice(0, 100) : null, modal: document.getElementById('modal').className, testRes: (document.getElementById('testRes') || {}).textContent, toasts: Array.from(document.querySelectorAll('#toasts .toast')).map(function(t){ return t.textContent; }), dead: window.fgm.getState().dead, mockTest: (document.getElementById('mockTest') || {}).value, ev: window.__ev || null }; })()");
    console.log("resetToStep2 诊断：" + JSON.stringify({ okReset, okTest, d }).slice(0, 1800) + " | errors " + JSON.stringify(page.errors()));
  }
  await clickUntil(page, "#btnNext", "window.fgm.getState().step === 2", 2, 3000);
  await page.wait(200);
  return okReset && okTest;
}
/* 加文件：codes 里是样本编号（如 "A2"）或者完整路径（fixtures 里的 garbage.pdf 这种），等检查完 */
async function upload(page, samples, codes) {
  const list = codes.map(c => (/[\\/]/.test(c) ? c : samplePath(samples, c)));
  await page.files("#fileIn", list);
  await page.waitFor("window.fgm.getState().files.length === " + list.length + " && window.fgm.getState().checking === 0", 120000, 300);
  return (await st(page)).files;
}
/* 处理期间盯着页面顶部和 pipeline 的 banner，记出现过哪些话，直到 until(r) 为真 */
async function watchRun(page, until, ms = 90000) {
  const seen = new Set();
  const t0 = Date.now();
  for (;;) {
    const r = await RUN(page);
    if (r.banner) seen.add(r.banner);
    const t = await page.eval("(document.getElementById('topMsg') || {}).textContent || ''");
    if (t) seen.add("顶部：" + t.slice(0, 40));
    if (until(r) || Date.now() - t0 > ms) return { r, seen: Array.from(seen) };
    await page.wait(120);
  }
}
const cardNames = page => page.eval("Array.from(document.querySelectorAll('#step3 .card .nm')).map(function(e){ return e.textContent.slice(0, 3).replace(/_$/, ''); })");
const cardOf = (page, code) => page.eval("(function(){ var cs = Array.from(document.querySelectorAll('#step3 .card')); var c = cs.find(function(x){ return /^" + code + "[^0-9]/.test((x.querySelector('.nm') || {}).textContent || ''); }); return c ? c.textContent : ''; })()");

export async function run(page, env) {
  const { check, url, samples, fixtures, browser } = env;
  const URL_MOCK = url + "?mock=1";

  /* ================= A. 设置 ================= */
  await page.goto(URL_MOCK, 800);
  check("打开 ?mock=1 以后页面能起来", await page.waitFor(READY, 20000));
  let s = await st(page);
  check("打开网页就在第 1 步「设置」", s.step === 1 && s.files.length === 0);
  check("「下一步」不可点，旁边写明「还差：测试连接还没成功」", s.foot[2] === false && has(s.foot[3], "测试连接"), s.foot[3]);
  check("测试条只在 ?mock=1 下出现", await page.eval("!document.getElementById('mockBar').classList.contains('hidden')"));
  const vendor = await page.eval("(function(){ var o = Array.from(document.querySelector('select[data-bind=\"vendor\"]').options); return o.map(function(x){ return x.textContent + (x.disabled ? '[不可选]' : '[可选]') + (x.value ? '=' + x.value : ''); }); })()");
  check("厂商下拉：DeepSeek、火山方舟、阿里百炼都列出来但不可选；模拟接口可选", vendor.some(x => x.startsWith("DeepSeek[不可选]")) && vendor.some(x => x.startsWith("火山方舟[不可选]")) && vendor.some(x => x.startsWith("阿里百炼[不可选]")) && vendor.some(x => x === "模拟接口（测试用）[可选]=mock"), vendor.join(" | "));
  check("旁边写明首版厂商用 DeepSeek 官方、另外两家还没有验证（测试模式只能选模拟接口）", (t => has(t, "首版厂商用 DeepSeek 官方") && has(t, "测试模式只能选模拟接口") && has(t, "火山方舟、阿里百炼还没有验证，暂不可选"))(await text(page, "#step1")));
  check("模型框空着、不可选", await page.eval("(function(){ var s = document.querySelectorAll('#step1 select')[1]; return s.disabled && /^—/.test(s.options[0].textContent); })()"));
  check("没选厂商、没填 Key 时「测试连接」不可点", await page.eval("document.querySelector('[data-act=\"test\"]').disabled"));
  check("Key 默认用圆点掩住，旁边有「显示」「清除 Key」", (await page.eval("document.getElementById('keyIn').type")) === "password" && has(await text(page, "#step1"), "显示") && has(await text(page, "#step1"), "清除 Key"));
  check("写明「Key 只保存在你的电脑上，可随时修改或清除」", has(await text(page, "#step1"), "Key 只保存在你的电脑上，可随时修改或清除"));
  check("每一屏底部有文献数据去向的那句话（P48 原句）", (await text(page, "#privacy")) === PRIVACY);
  check("页面写明最低浏览器版本", has(await text(page, "#step1"), "Chrome 140、Edge 140"));
  check("没有编造模型名和价格：第 1 屏里没有「元」", !has(await text(page, "#step1"), " 元"));
  await page.shot("01-settings-empty.png");

  await page.setSelect('select[data-bind="vendor"]', "mock");
  const typed = await page.type("#keyIn", "mock-key-123456");
  s = await st(page);
  check("选了模拟接口、键入 Key 以后 Key 存进本机（不显示明文）", typed === "mock-key-123456" && s.settings.hasKey && s.settings.vendor === "mock");
  await page.click('[data-act="keyShow"]');
  check("点「显示」以后 Key 显示出来", (await page.eval("document.getElementById('keyIn').type")) === "text" && (await page.eval("document.getElementById('keyIn').value")) === "mock-key-123456");
  await page.shot("02-settings-key-shown.png");
  await page.click('[data-act="keyShow"]');
  check("再点「隐藏」又掩住", (await page.eval("document.getElementById('keyIn').type")) === "password");

  await page.setSelect("#mockTest", "vision");
  await page.click('[data-act="test"]');
  await page.waitFor("window.fgm.getState().testRes !== null && window.fgm.getState().tested === false", 10000);
  s = await st(page);
  check("测试连接：看图模型不能用时，说明是看图模型", has(s.testRes.msg, "看图模型不能用") && has(s.testRes.msg, "文字模型可以连接") && has(await text(page, "#testRes"), "连接失败"), s.testRes.msg);
  await page.shot("03-settings-test-vision-fail.png");
  await page.setSelect("#mockTest", "chat");
  await page.click('[data-act="test"]');
  await page.waitFor("window.fgm.getState().tested === false", 10000);
  s = await st(page);
  check("测试连接：文字模型不能用时，说明是文字模型", has(s.testRes.msg, "文字模型不能用") && has(s.testRes.msg, "看图模型可以连接"), s.testRes.msg);
  await page.setSelect("#mockTest", "net");
  await page.click('[data-act="test"]');
  await page.waitFor("window.fgm.getState().tested === false", 10000);
  check("测试连接：网络断开有中文说明和处理办法", has((await st(page)).testRes.msg, "网络断开"));
  await page.setSelect("#mockTest", "");
  await page.click('[data-act="test"]');
  check("测试连接成功", await page.waitFor("window.fgm.getState().tested === true", 10000));
  s = await st(page);
  check("测试成功后「下一步」可以点", s.foot[2] === true);
  check("显示「连接成功：文字模型、看图模型都能连接。」", has(await text(page, "#testRes"), "连接成功：文字模型、看图模型都能连接。"));
  await page.shot("04-settings-tested.png");
  await page.click("#btnNext");
  s = await st(page);
  check("点「下一步」进第 2 步「上传」", s.step === 2 && s.maxStep === 2);
  check("步骤条上第 1 步可以点回去", await page.eval("document.querySelector('#stepper li[data-n=\"1\"]').classList.contains('done')"));

  /* ================= B. 上传：边界文件 ================= */
  check("有拖放区和「选择 PDF 文件」按钮，清单是空的", !!(await page.rect("#drop")) && has(await text(page, "#step2"), "清单是空的"));
  await page.shot("05-upload-empty.png");
  await page.files("#fileIn", [fixtures.notPdf]);
  await waitToast(page, "只支持 PDF");
  s = await st(page);
  check("非 PDF：拒绝，提示「只支持 PDF」，不进清单", s.files.length === 0 && (await toasts(page)).some(t => has(t, "只支持 PDF")), (await toasts(page)).join(" / "));
  await page.files("#fileIn", [fixtures.tooBig]);
  await waitToast(page, "不能超过 50 MB");
  s = await st(page);
  check("超过 50 MB：不进清单，提示「单个文件不能超过 50 MB」", s.files.length === 0 && (await toasts(page)).some(t => has(t, "单个文件不能超过 50 MB")));
  await page.dropFolder();
  await waitToast(page, "不是文件夹");
  check("拖进来文件夹：不读取，提示「请拖入 PDF 文件，不是文件夹」", (await toasts(page)).some(t => has(t, "请拖入 PDF 文件，不是文件夹")));
  await page.shot("06-upload-rejections.png");

  await page.files("#fileIn", [fixtures.textEn, fixtures.textEnCopy, fixtures.encrypted, fixtures.garbage]);
  await waitCheckingDone(page, 30000);
  s = await st(page);
  const enc = s.files.find(f => f.name === "encrypted.pdf"), gar = s.files.find(f => f.name === "garbage.pdf"), en = s.files.find(f => f.name === "text-en.pdf");
  check("内容完全相同的副本只算一份，提示「有 1 个文件重复，只算了一份」", s.files.length === 3 && !!en && (await toasts(page)).some(t => has(t, "有 1 个文件重复，只算了一份")), (await toasts(page)).join(" / "));
  check("英文样本：能读出文字", en && en.status === "能读出文字" && en.pageCount === 1, en && en.status);
  check("带密码的：读取状态「带密码」，旁边有中文说明和「重试」", enc && enc.status === "带密码" && has(enc.why, "设了打开密码") && (await page.eval("!!document.querySelector('tr[data-file=\"" + enc.id + "\"] [data-act=\"retryOpen\"]')")));
  check("已损坏的：读取状态「已损坏」，旁边有中文说明和「重试」", gar && gar.status === "已损坏" && has(gar.why, "文件不完整") && (await page.eval("!!document.querySelector('tr[data-file=\"" + gar.id + "\"] [data-act=\"retryOpen\"]')")));
  check("打不开的两篇没有「查看原文」", !(await page.eval("!!document.querySelector('tr[data-file=\"" + enc.id + "\"] [data-act=\"see\"]')")) && !(await page.eval("!!document.querySelector('tr[data-file=\"" + gar.id + "\"] [data-act=\"see\"]')")));
  check("少于 20 篇时提示「文献少于 20 篇，缺口和选题的依据可能偏少」", has(await text(page, "#step2"), "文献少于 20 篇，缺口和选题的依据可能偏少"));
  const estText = await page.eval("(document.querySelector('#step2 .box:not(.amber)') || {}).textContent || ''");
  check("预计费用和预计用时写「暂时估不出来」，没有编数字", has(estText, "暂时估不出来") && !has(estText, " 元") && !has(estText, "分钟"));
  check("有全文的 2 篇（能读出文字 + 带密码不算）：只有 1 篇可用，所以「开始分析」不可点，写「至少要有 2 篇有全文的文献才能找缺口」", (await page.eval("document.querySelector('[data-act=\"start\"]').disabled")) && has(await text(page, "#step2"), "至少要有 2 篇有全文的文献才能找缺口"));
  await page.clips("08-upload-boundaries", 1400);

  /* 重试：带密码的给密码 */
  await page.click('tr[data-file="' + enc.id + '"] [data-act="retryOpen"]');
  check("点带密码那一篇的「重试」：弹出让填密码", await page.eval("document.getElementById('modal').classList.contains('on') && !!document.getElementById('retryPw')"));
  await page.type("#retryPw", "test");
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '重试'; }).click()");
  await page.waitFor("window.fgm.getState().files.find(function(f){ return f.name === 'encrypted.pdf'; }).status === '能读出文字'", 20000);
  check("给对密码后这一篇能读出文字", true);
  await page.click('tr[data-file="' + gar.id + '"] [data-act="retryOpen"]');
  await waitToast(page, "还是打不开");
  check("已损坏的「重试」：还是打不开，提示可以取消勾选或不带它继续", (await toasts(page)).some(t => has(t, "还是打不开") && has(t, "不带它继续")));
  s = await st(page);
  const startDis = await page.eval("document.querySelector('[data-act=\"start\"]').disabled");
  const startHint = await page.eval("(document.querySelector('[data-act=\"start\"]').parentElement.querySelector('span') || {}).textContent || ''");
  check("现在有 2 篇可用：「开始分析」可以点，提示文献很少", !startDis && has(startHint, "文献很少"), (startDis ? "不可点" : "可点") + "：" + startHint);
  /* 取消勾选一篇 → 不可点 */
  await page.check('tr[data-file="' + enc.id + '"] input[type=checkbox]', false);
  check("取消勾选一篇后，可用的只剩 1 篇，「开始分析」又不可点", (await page.eval("document.querySelector('[data-act=\"start\"]').disabled")) && has(await text(page, "#step2"), "至少要有 2 篇"));
  await page.check('tr[data-file="' + enc.id + '"] input[type=checkbox]', true);
  /* 清除 Key 以后（ER42） */
  await page.click('#stepper li[data-n="1"]');
  await page.click('[data-act="keyClear"]');
  check("点「清除 Key」先弹确认", await page.eval("document.getElementById('modal').classList.contains('on')"));
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '清除'; }).click()");
  await page.wait(300);
  s = await st(page);
  check("清除以后 Key 没了、要重新测试连接", !s.settings.hasKey && s.tested === false && s.foot[2] === false);
  await page.click('#stepper li[data-n="2"]');
  check("清除 Key 以后「开始分析」不可点，提示「先回到设置那一步填好 Key」（ER42）", (await page.eval("document.querySelector('[data-act=\"start\"]').disabled")) && has(await text(page, "#step2"), "先回到设置那一步填好 Key"));
  await page.click('#stepper li[data-n="1"]');
  await page.type("#keyIn", "mock-key-123456");
  await page.click('[data-act="test"]');
  await page.waitFor("window.fgm.getState().tested === true", 10000);
  await page.click('#stepper li[data-n="2"]');

  /* ================= B2. 58 篇样本 ================= */
  await page.eval("document.getElementById('mockStorage').checked = false");
  await page.click("#mockReset");
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '清空'; }).click()");
  await page.wait(600);
  s = await st(page);
  check("测试条「清空并重来」以后清单为空、Key 还在、回到第 1 步", s.files.length === 0 && s.settings.hasKey && s.step === 1, "step " + s.step);
  /* 新的一轮：重新测试连接、下一步 */
  await page.click('[data-act="test"]');
  await page.waitFor("window.fgm.getState().tested === true", 10000);
  await page.click("#btnNext");
  await page.wait(300);
  const t0 = Date.now();
  await page.files("#fileIn", samples);
  /* v0.2 起先给每个文件算指纹、去重（P4 ②③），算完才一起进清单：等到清单里有 58 条再看 */
  const listed58 = await page.waitFor("window.fgm.getState().files.length === 58", 60000, 50);
  s = await st(page);
  check("58 篇加进来（先算指纹去重，再一起进清单），先都是「检查中」", listed58 && s.files.length === 58 && s.checking > 0, s.files.length + " 篇，检查中 " + s.checking);
  await page.shot("09-upload-58-checking.png");
  await waitCheckingDone(page, 300000);
  const parseSec = ((Date.now() - t0) / 1000).toFixed(1);
  s = await st(page);
  const pages = s.files.reduce((a, f) => a + f.pageCount, 0);
  const nText = s.files.filter(f => f.status === "能读出文字").length, nOcr = s.files.filter(f => f.status === "需识别").length;
  check("58 篇都检查完：清单 58 条", s.files.length === 58 && s.checking === 0, parseSec + " 秒");
  check("读取状态：49 篇能读出文字、9 篇需识别（和第一段 Node 里的结果、01 的检查结果一致）", nText === 49 && nOcr === 9, nText + " / " + nOcr);
  check("页数合计 1947（和第一段一致，N18 按 pdf.js 的 24 页）", pages === 1947, String(pages));
  const n17 = byCode(s, "N17"), n25 = byCode(s, "N25"), n01 = byCode(s, "N01"), w08 = byCode(s, "W08");
  check("N17 至 N25「需识别」原因「每一页都是图片」", n17.status === "需识别" && n17.reason === "每一页都是图片" && n25.status === "需识别" && n25.reason === "每一页都是图片");
  check("N01「需识别」原因「读出来的文字是乱码」（04 v0.5 整篇合计的规则），11 页都按要识别算", n01.status === "需识别" && n01.reason === "读出来的文字是乱码" && n01.pageCount === 11 && n01.ocrPageCount === 11, n01.status + "：" + n01.reason + "，要识别 " + n01.ocrPageCount + " / " + n01.pageCount + " 页");
  check("W08 写「有 1 页需识别」", w08.status === "能读出文字" && w08.ocrPageCount === 1);
  check("每条都有指纹", s.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256)));
  const step2 = await text(page, "#step2");
  check("「需识别」那一段只写原因，没有编造的钱和时间", has(step2, "9 篇读不出文字，标为「需识别」") && has(step2, "每一页都是图片，或者读出来的文字是乱码") && has(step2, "共 168 页") && !has(step2, "大约要多花") && !has(step2, " 元"));
  check("「开始分析」可以点", !(await page.eval("document.querySelector('[data-act=\"start\"]').disabled")));
  const clips = await page.clips("10-upload-58", 1400);
  check("长页面截图 " + clips.names.length + " 段（要自己看）", true, "页面高 " + clips.full);

  /* ================= C. 查看原文 ================= */
  const a1 = byCode(s, "A1");
  await page.click('tr[data-file="' + a1.id + '"] [data-act="see"]');
  check("点「查看原文」：原文栏展开、画出第 1 页", await page.waitFor("document.getElementById('reader').classList.contains('open') && !!document.querySelector('#pageView canvas')", 30000));
  check("原文栏显示文件名和「第 1 / 47 页」", has(await text(page, "#readerTitle"), "A1_") && has(await text(page, "#pgInfo"), "第 1 / 47 页"));
  await page.wait(400);
  await page.shot("11-reader-A1.png");
  for (const code of ["A1", "W07", "B3"]) {
    const f = byCode(await st(page), code);
    const t = await page.eval("window.fgm.docText(" + JSON.stringify(f.id) + ", 1)");
    const m = t.slice(120, 900).match(/[一-鿿][一-鿿，。、]{17,40}/) || t.slice(120, 900).match(/[A-Z][A-Za-z ,\-]{24,60}/);
    const quote = m ? m[0] : t.slice(150, 190);
    await page.eval("window.fgm.openReader(" + JSON.stringify({ fileId: f.id, page: 1, quote, verified: true }) + ")");
    const okHl = await page.waitFor("document.querySelector('#pageView canvas') && window.fgm.getState().reader.highlights > 0", 30000);
    await page.wait(300);
    const r = (await st(page)).reader;
    check("标亮 " + code + "：第 1 页的一句原文（" + quote.slice(0, 18) + "…）标出 " + r.highlights + " 块", okHl && r.highlights > 0, "块数 " + r.highlights);
    await page.shotRect("#reader", "12-reader-hl-" + code + ".png");
  }
  const f1 = byCode(await st(page), "A1");
  const t1 = await page.eval("window.fgm.docText(" + JSON.stringify(f1.id) + ", 1)");
  const q1 = (t1.slice(120, 900).match(/[一-鿿][一-鿿，。、]{17,40}/) || [""])[0];
  await page.eval("window.fgm.openReader(" + JSON.stringify({ fileId: f1.id, page: 1, quote: q1, verified: false }) + ")");
  await page.wait(800);
  check("未核实的摘录：只跳页不标亮，说明「未核实」", (await st(page)).reader.highlights === 0 && has(await text(page, "#readerNote"), "未核实"));
  await page.shotRect("#reader", "13-reader-unverified.png");
  const n17f = byCode(await st(page), "N17");
  await page.eval("window.fgm.openReader(" + JSON.stringify({ fileId: n17f.id, page: 1, quote: "任意", verified: true }) + ")");
  const ocrOk = await page.waitFor("document.querySelector('#pageView canvas')", 60000);
  await page.wait(500);
  check("扫描件（N17 第 1 页）：页面画出来了，不标亮，提示「识别可能有错，请对照原图」", ocrOk && (await st(page)).reader.highlights === 0 && has(await text(page, "#readerNote"), "识别可能有错，请对照原图"));
  await page.shotRect("#reader", "14-reader-ocr-N17.png");
  const n19f = byCode(await st(page), "N19");
  await page.eval("window.fgm.openReader(" + JSON.stringify({ fileId: n19f.id, page: 3 }) + ")");
  check("扫描件（N19 第 3 页）也能画", await page.waitFor("document.querySelector('#pageView canvas') && window.fgm.getState().reader.page === 3", 60000));
  await page.shotRect("#reader", "15-reader-ocr-N19-p3.png");
  await page.click("#pgNext");
  check("「下一页」翻到第 4 页", await page.waitFor("window.fgm.getState().reader.page === 4 && document.querySelector('#pageView canvas')", 30000) && has(await text(page, "#pgInfo"), "第 4 / 19 页"));
  await page.click("#pgPrev");
  check("「上一页」回到第 3 页", await page.waitFor("window.fgm.getState().reader.page === 3 && document.querySelector('#pageView canvas')", 30000));
  await page.click("#readerMaxBtn");
  check("「放大」成整屏", await page.waitFor("document.getElementById('readerMax').classList.contains('on') && !!document.querySelector('#readerMaxPage canvas')", 60000));
  await page.shot("16-reader-max.png");
  await page.click("#readerMaxClose");
  check("「关闭放大」", await page.eval("!document.getElementById('readerMax').classList.contains('on')"));
  await page.click("#readerClose");
  /* 收起有 0.2 秒的宽度过渡：等它真的收成窄条再量 */
  const narrowed = await page.waitFor("document.getElementById('reader').getBoundingClientRect().width <= 50", 5000, 50);
  check("「收起」以后原文栏收成窄条", (await page.eval("!document.getElementById('reader').classList.contains('open') && !document.getElementById('readerStrip').classList.contains('hidden')")) && narrowed, "宽度 " + (await page.eval("document.getElementById('reader').getBoundingClientRect().width")));
  await page.shot("17-upload-58-reader-closed.png");

  /* ================= D. 文献清单抽屉 ================= */
  /* 抽屉滑进来有 0.2 秒的过渡，点「关闭」以前要等它停住，否则按钮还在屏幕外 */
  await page.click("#btnLib");
  await page.wait(350);
  check("页眉「文献清单」打开抽屉，列出 58 条（文件名、读取状态、大小、页数、查看）", await page.eval("document.getElementById('drawer').classList.contains('on') && document.querySelectorAll('#drawerBody tbody tr').length === 58 && /文件名.*读取状态.*大小.*页数.*原文/.test(document.querySelector('#drawerBody thead').textContent)"));
  check("抽屉里的「关闭」按钮在屏幕内", await page.eval("(function(){ var r = document.getElementById('drawerClose').getBoundingClientRect(); return r.right <= window.innerWidth && r.width > 1; })()"));
  await page.shot("18-drawer.png");
  await page.eval("document.querySelector('#drawerBody [data-act=\"see\"]').click()");
  check("抽屉里点「查看」：抽屉关、原文栏打开", await page.waitFor("document.getElementById('reader').classList.contains('open') && !document.getElementById('drawer').classList.contains('on') && !!document.querySelector('#pageView canvas')", 30000));
  await page.click("#readerClose");
  await page.click("#btnLib");
  await page.wait(350);
  await page.click("#drawerClose");
  check("「关闭」抽屉", await page.eval("!document.getElementById('drawer').classList.contains('on')"));

  /* ================= E. 刷新 ================= */
  await waitSaved(page);
  await page.reload(800);
  await page.waitFor(READY, 20000);
  await page.wait(600);
  s = await st(page);
  check("刷新以后清单还在（58 条）、每篇的文字都在、提示「页面被重新加载过」", s.files.length === 58 && s.checking === 0 && (await toasts(page)).some(t => has(t, "页面被重新加载过")) && !!(await page.eval("window.fgm.docText(" + JSON.stringify(s.files[0].id) + ", 1)")), (await toasts(page)).join(" / "));
  check("刷新以后还在第 2 步、「开始分析」还能点", s.step === 2 && !(await page.eval("document.querySelector('[data-act=\"start\"]').disabled")));
  await page.shot("19-after-reload.png");
  const w05 = s.files.find(f => /^W05/.test(f.name));
  await page.eval("window.fgm.openReader(" + JSON.stringify({ fileId: w05.id, page: 157 }) + ")");
  check("刷新后从 IndexedDB 取文件字节画原文（W05 第 157 页）", await page.waitFor("document.querySelector('#pageView canvas') && window.fgm.getState().reader.page === 157", 60000));
  await page.shotRect("#reader", "20-reader-W05-p157.png");
  await page.click("#readerClose");

  /* ================= E2. 浏览器进程被强行结束，马上重开（测试报告缺陷 1；04 的 P14 方案一、ER43、P45） ================= */
  /* 窗口锁（fgm.tab.v1）每 2 秒记一次；强行结束收不到 pagehide，锁留着。v0.1 靠「锁 6 秒没更新才算不在」，所以 6 秒内重开就被当成第二个窗口。
     v0.2 起新窗口先问一声（BroadcastChannel），没人应答就不算。这里真的 kill 进程，用同一个配置目录重开 */
  await waitSaved(page);
  const lockBefore = await page.eval("JSON.parse(localStorage.getItem('fgm.tab.v1') || 'null')");
  const lockAgeAtKill = lockBefore ? Date.now() - lockBefore.ts : -1;
  const killedAt = Date.now();
  await browser.kill();
  await browser.relaunch();
  const tl = (await (await fetch("http://127.0.0.1:" + browser.port + "/json/list")).json()).filter(t => t.type === "page");
  page = await browser.page();
  const reopenMs = Date.now() - killedAt;
  await page.goto(URL_MOCK, 800);
  await page.waitFor(READY, 20000);
  const readyMs = Date.now() - killedAt;
  /* 新页面导航开始的时刻（performance.timeOrigin）减去锁的时间 = 页面起来时锁有多旧；不到 6000 毫秒，按 v0.1 的办法会被当成第二个窗口 */
  const ageAtLoad = await page.eval("Math.round(performance.timeOrigin)") - (lockBefore ? lockBefore.ts : 0);
  s = await st(page);
  check("强行结束以后重开的浏览器里只有 1 个标签页（about:blank），没有自动恢复上一次的页面", tl.length === 1 && tl[0].url === "about:blank", tl.map(t => t.url).join(","));
  check("浏览器进程被强行结束后 " + (reopenMs / 1000).toFixed(1) + " 秒内重开（页面起来用了 " + (readyMs / 1000).toFixed(1) + " 秒；锁在 kill 时 " + lockAgeAtKill + " 毫秒旧、页面载入时 " + ageAtLoad + " 毫秒旧，不到 6000）：不是只能看的，58 条都在、还在第 2 步，提示「页面被重新加载过」",
    !!lockBefore && reopenMs < 3000 && ageAtLoad < 6000 && s.readOnly === false && s.files.length === 58 && s.checking === 0 && s.step === 2 && (await toasts(page)).some(t => has(t, "页面被重新加载过")) && !has(await text(page, "#topMsg"), READONLY),
    "readOnly=" + s.readOnly + " files=" + s.files.length + " step=" + s.step + " toasts=" + (await toasts(page)).join(" / "));
  await page.shot("19b-crash-quick-reopen.png");
  check("重开的窗口能改：取消勾选一篇生效", await (async () => { const f = (await st(page)).files[0]; await page.check('tr[data-file="' + f.id + '"] input[type=checkbox]', false); const ok = (await st(page)).files[0].checked === false; await page.check('tr[data-file="' + f.id + '"] input[type=checkbox]', true); return ok; })());

  /* ================= F. 关闭后重开 ================= */
  await waitSaved(page);
  await browser.closePage(page);
  page = await browser.newPage(URL_MOCK);
  await page.waitFor(READY, 20000);
  await page.wait(500);
  s = await st(page);
  check("关掉标签页再打开：上一次的文献清除（清单为空），Key 保留，回到第 1 步", s.files.length === 0 && s.settings.hasKey && s.step === 1, "files " + s.files.length + " key " + s.settings.hasKey);
  check("重开后输入框里还有 Key（圆点掩住）", (await page.eval("document.getElementById('keyIn').value")) === "mock-key-123456" && (await page.eval("document.getElementById('keyIn').type")) === "password");
  await page.shot("21-after-reopen.png");
  await page.click('[data-act="test"]');
  await page.waitFor("window.fgm.getState().tested === true", 10000);
  await page.click("#btnNext");
  await page.files("#fileIn", [samples.find(p => /A2_/.test(p)), samples.find(p => /B2_/.test(p))]);
  await waitCheckingDone(page, 60000);
  check("重开后加了 2 篇", (await st(page)).files.length === 2);

  /* ================= G. 两个窗口（ER43） ================= */
  await waitSaved(page);
  const pageB = await browser.newPage(URL_MOCK);
  await pageB.waitFor(READY, 20000);
  await pageB.wait(800);
  let sb = await st(pageB);
  const lockB = await pageB.eval("localStorage.getItem('fgm.tab.v1')"), lockA = await page.eval("localStorage.getItem('fgm.tab.v1')");
  check("后开的窗口只能看：顶部提示「已经有一个窗口在用这批文献，请回到原来的窗口」", sb.readOnly === true && has(await text(pageB, "#topMsg"), READONLY), "readOnly=" + sb.readOnly + " files=" + sb.files.length + " 锁(B里看到)=" + lockB + " 锁(A里看到)=" + lockA);
  await pageB.click('[data-act="pick"]');
  await pageB.wait(300);
  sb = await st(pageB);
  check("后开的窗口点「选择 PDF 文件」被拦住，提示同一句，文件输入框没有打开", (await pageB.takeFileChoosers()).length === 0 && (await toasts(pageB)).some(t => has(t, READONLY)));
  await pageB.eval("window.fgm.addFiles([{name: 'x.pdf', size: 100, file: new File([new Uint8Array(10)], 'x.pdf')}])");
  await pageB.wait(300);
  check("后开的窗口用程序接口加文件也被拦住", (await st(pageB)).files.length === 2 && (await toasts(pageB)).some(t => has(t, READONLY)));
  /* 测试报告缺陷 2（ER43「不能改任何东西」）：只能看的窗口里真实点一下勾选框，状态不变，勾选框的样子也不能变（v0.1 会变成没勾） */
  const chkSel = 'input[data-bind="chk"][data-id="' + sb.files[0].id + '"]';
  const nChk = (await toasts(pageB)).length;
  await pageB.click(chkSel);
  await pageB.wait(250);
  const visualChk = await pageB.eval("(document.querySelector(" + JSON.stringify(chkSel) + ") || {}).checked");
  const stateChk = (await st(pageB)).files[0].checked;
  check("只能看的窗口里点勾选框：提示同一句、状态不变，勾选框的样子也不变（还是勾着）", visualChk === true && stateChk === true && (await toasts(pageB)).slice(nChk).some(t => has(t, READONLY)), "样子=" + visualChk + " 状态=" + stateChk);
  await pageB.shot("22b-second-window-checkbox-unchanged.png");
  await pageB.click('tr[data-file="' + sb.files[0].id + '"] [data-act="see"]');
  check("后开的窗口可以查看原文", await pageB.waitFor("!!document.querySelector('#pageView canvas')", 30000));
  await pageB.shot("22-second-window-readonly.png");
  await pageB.click("#readerClose");
  await browser.closePage(pageB);
  s = await st(page);
  check("先开的窗口不受影响，仍然能改", s.readOnly === false);

  /* ================= H. 存储空间不够（ER26） ================= */
  await page.eval("document.getElementById('mockBar').scrollIntoView()");
  await page.check("#mockStorage", true);
  await page.files("#fileIn", [samples.find(p => /A3_/.test(p))]);
  await page.waitFor("window.fgm.getState().storageFull === true", 30000);
  await waitCheckingDone(page, 60000);
  s = await st(page);
  check("存储空间不够：顶部提示「浏览器存储空间不够，已停止保存新的结果」", has(await text(page, "#topMsg"), STORAGE) && has(await text(page, "#topMsg"), "已经保存的结果都还在"));
  check("之前保存的 2 篇都还在，新加的那篇在清单里但没存进去", s.files.length === 3 && (await page.eval("window.fgm.docText(" + JSON.stringify(s.files[0].id) + ", 1)")) !== null && (await page.eval("window.fgm.docText(" + JSON.stringify(s.files[2].id) + ", 1)")) === null);
  await page.shot("23-storage-full.png");
  await page.check("#mockStorage", false);

  /* ================= I. 浏览器不支持（P30、ER27） ================= */
  await page.ua("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0");
  await page.reload(800);
  await page.waitFor(READY, 20000);
  check("用 Firefox 打开：页面顶部提示「请用电脑上最新版的 Chrome 或 Edge 打开」，不拦着", await page.eval("!document.getElementById('browserNote').classList.contains('hidden')") && has(await text(page, "#browserNote"), BROWSER) && (await st(page)).step >= 1);
  await page.shot("24-browser-note.png");
  await page.clearUserAgent();
  await page.reload(800);
  await page.waitFor(READY, 20000);
  check("换回 Chrome 的标识后不再提示", await page.eval("document.getElementById('browserNote').classList.contains('hidden')"));

  /* ================= J. 第 3 步「处理」（第 3 步第二段；04 的 4.4、TB107 至 TB110、TB118、TB120、P2、P3、P32、P34、P39、P48）================= */
  /* 这一屏的自动重新请求在网址上把间隔设成 2 秒、单次超时 1 秒（mockRetryDelay、mockTimeout），不然一次要等 10、30、60 秒。
     模拟场景都从测试条上填（按篇 N17:timeout 这种写法、全局、延迟），每种场景至少触发一次 */
  await waitSaved(page);
  await page.goto(url + "?mock=1&mockRetryDelay=2&mockTimeout=1", 800);
  await page.waitFor(READY, 20000);
  await page.wait(400);
  /* 诊断用：记到达 document 的鼠标事件（J 段出错时打印） */
  await page.eval("window.__ev = []; ['mousedown','mouseup','click'].forEach(function(t){ document.addEventListener(t, function(e){ window.__ev.push(t + ' ' + (e.target.outerHTML || '').slice(0, 50) + ' @' + e.clientX + ',' + e.clientY + ' vp=' + window.innerWidth + 'x' + window.innerHeight + ' sy=' + window.scrollY); }, true); });");
  check("测试条上有卡片场景的设置：全局场景下拉、按篇填写框、延迟；写明现在的重新请求间隔和超时", await page.eval("!!document.getElementById('mockScenario') && !!document.getElementById('mockFile') && !!document.getElementById('mockDelay')") && has(await text(page, "#mockNote"), "重新请求间隔 2 秒") && has(await text(page, "#mockNote"), "单次超时 1 秒"), await text(page, "#mockNote"));
  check("模拟接口的配置从网址来：重新请求间隔 2 秒、超时 1 秒", (await page.eval("window.fgm.mock.numbers.retryDelaySec")) === 2 && (await page.eval("window.fgm.mock.numbers.timeoutSec")) === 1);

  /* ---- J1. 正常出卡片：顺序、标识、核实状态、解释文字、5 项、查看原文、结束后的用量和费用 ---- */
  await resetToStep2(page);
  s = await st(page);
  check("J1 准备：「清空并重来」以后在第 2 步、清单为空、测试连接成功、「开始分析」不可点（还没有文献）", s.step === 2 && s.files.length === 0 && s.tested === true && s.foot[0] === false, "step " + s.step + " files " + s.files.length + " tested " + s.tested + " readOnly " + s.readOnly + " foot " + JSON.stringify(s.foot));
  const cfg1 = await setMock(page, { file: "N17:timeout,W05:refuse", global: "", delay: "200" });
  check("测试条上按篇填 N17:timeout,W05:refuse、延迟 200：配置立刻生效，说明里写出来", !!cfg1.byName.N17 && cfg1.byName.N17 === "timeout" && cfg1.byName.W05 === "refuse" && cfg1.delayMs === 200 && has(await text(page, "#mockNote"), "N17→超时") && has(await text(page, "#mockNote"), "延迟：200 毫秒"), JSON.stringify(cfg1));
  await page.type("#mockFile", "");
  const cfgCleared = await page.eval("window.fgm.mock.scenarios");
  check("测试条上清掉按篇设置：配置跟着清空", Object.keys(cfgCleared.byName).length === 0 && cfgCleared.delayMs === 200, JSON.stringify(cfgCleared) + " | 输入框 " + JSON.stringify(await page.eval("document.getElementById('mockFile').value")) + " | step " + (await st(page)).step);
  await upload(page, samples, ["N06", "A9", "W07", "A3", "A7", "A1"]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  await page.wait(250);
  s = await st(page);
  const t3 = await text(page, "#step3");
  check("点「开始分析」进第 3 屏「处理」：开始处理，有「停止处理」，写「已处理 N 篇 / 共 N 篇」「预计剩余时间」；「下一步」不可点，旁边写「还差：还有 N 篇在处理」", s.step === 3 && s.maxStep === 3 && s.foot[2] === false && has(s.foot[3], "还差：还有") && has(t3, "停止处理") && has(t3, "已处理") && has(t3, "共 6 篇") && has(t3, "预计剩余时间") && !has(t3, "开发步"), s.foot[3] + " | " + t3.slice(0, 60));
  check("第 3 屏有提醒语「处理期间不要关闭页面、不要让电脑休眠」（原句）和「正在识别的篇」这一项（现在没有识别功能，照实写）", has(t3, "处理期间不要关闭页面、不要让电脑休眠") && has(t3, "正在识别的篇：没有。") && !has(t3, "识别中"));
  check("要点卡片区域有一处「AI 生成」标识和「处理完一篇显示一篇，可以先翻看。」；核实状态的解释文字在卡片上方", (await page.eval("Array.from(document.querySelectorAll('#step3 .row .ai-tag')).filter(function(e){ return e.textContent === 'AI 生成'; }).length")) === 1 && has(t3, "处理完一篇显示一篇，可以先翻看。") && has(t3, "「已核实」只表示这句话出自原文（识别页是出自识别出的文字），不表示它一定支撑这条结论。"));
  await page.shot("25-step3-running.png");
  const fin1 = await waitRun(page, "r.status === 'finished'", 60000);
  await page.wait(300);
  const r1 = await RUN(page);
  s = await st(page);
  const names1 = await cardNames(page);
  check("处理结束：6 篇都已完成、0 篇失败；卡片按页数从少到多出（N06 4 页、A9 15、W07 15、A3 24、A7 30、A1 47）", fin1 && r1.done === 6 && r1.total === 6 && r1.failed === 0 && names1.join(",") === "N06,A9,W07,A3,A7,A1", names1.join(",") + " | done " + r1.done + "/" + r1.total);
  const cardsInfo = await page.eval("(function(){ return Array.from(document.querySelectorAll('#step3 .card')).filter(function(c){ return c.querySelector('.card-title'); }).map(function(c){ return { nm: (c.querySelector('.nm') || {}).textContent.slice(0, 3), items: Array.from(c.querySelectorAll('.it b')).map(function(b){ return b.textContent; }), ai: c.querySelectorAll('.it .small.muted').length, quotes: c.querySelectorAll('.it .ex:not(.miss)').length, verified: c.querySelectorAll('.vf.y').length, unverified: c.querySelectorAll('.vf.n').length, pages: c.querySelectorAll('.it .meta').length, see: c.querySelectorAll('[data-act=\"seeQuote\"]').length }; }); })()");
  const ITEMS = ["研究问题", "数据或材料", "方法", "主要结论", "作者自己提到的不足与未来方向"];
  check("每张卡片 5 项（研究问题、数据或材料、方法、主要结论、作者自己提到的不足与未来方向），每项带原文摘录、页码、「查看原文」，概括旁写「AI 生成」", cardsInfo.length === 6 && cardsInfo.every(c => JSON.stringify(c.items) === JSON.stringify(ITEMS) && c.ai === 5 && c.see === 5 && c.quotes >= 4), JSON.stringify(cardsInfo.map(c => [c.nm, c.items.length, c.ai, c.quotes, c.see])));
  check("每条摘录有核实状态：中文文献 5 条「已核实」、0 条「未核实」；已核实的条数和 pipeline 记的一致", cardsInfo.filter(c => c.nm !== "W07").every(c => c.verified === 5 && c.unverified === 0) && cardsInfo.every(c => { const it = itemOf(r1, c.nm); return it && it.verifiedCount === c.verified; }), JSON.stringify(cardsInfo.map(c => [c.nm, c.verified, c.unverified])));
  const w07 = cardsInfo.find(c => c.nm === "W07");
  const w07text = await cardOf(page, "W07");
  check("英文文献（W07）：英文摘录后面有中文翻译，旁标「AI 翻译」；写「英文摘录保留原文，后面附中文翻译（AI 翻译）。」", !!w07 && (await page.eval("(function(){ var cs = Array.from(document.querySelectorAll('#step3 .card')); var c = cs.find(function(x){ return /^W07[^0-9]/.test((x.querySelector('.nm') || {}).textContent || ''); }); return c ? c.querySelectorAll('.tr .ai-tag').length : 0; })()")) >= 3 && has(w07text, "AI 翻译") && has(w07text, "英文摘录保留原文，后面附中文翻译（AI 翻译）。"), w07text.slice(0, 120));
  const t3f = await text(page, "#step3");
  check("处理结束后显示实际用量和费用：输入、输出 tokens，费用按「测试用」假单价算，用时；模拟单价标明「测试用」", has(t3f, "处理结束。实际用量：输入") && has(t3f, "tokens") && has(t3f, "费用：") && has(t3f, "测试用假单价") && has(t3f, "用时约") && r1.usage.total.requests > 6 && r1.usage.priceText.indexOf("测试用") >= 0, t3f.slice(t3f.indexOf("处理结束。"), t3f.indexOf("处理结束。") + 140));
  check("处理结束：「下一步」可以点，旁边写「勾选的文献都处理完了，可以进入下一步」", s.foot[2] === true && has(s.foot[3], "勾选的文献都处理完了"), s.foot[3]);
  await page.shot("26-step3-finished.png");
  const clips3 = await page.clips("27-step3-cards", 1400);
  check("第 3 屏长页面截图 " + clips3.names.length + " 段（要自己看）", true, "页面高 " + clips3.full);
  /* 查看原文：已核实的跳到那一页并标亮 */
  await page.click('#step3 [data-act="seeQuote"]');
  check("点卡片上的「查看原文」：原文栏打开、跳到摘录所在页并标亮，说明「黄色标亮的是这句摘录」", await page.waitFor("document.getElementById('reader').classList.contains('open') && window.fgm.getState().reader.highlights > 0 && !!document.querySelector('#pageView canvas')", 30000) && has(await text(page, "#readerNote"), "黄色标亮的是这句摘录"), JSON.stringify((await st(page)).reader));
  await page.wait(400);
  await page.shot("28-step3-see-quote.png");
  await page.click("#readerClose");
  await page.wait(400);
  await clickUntil(page, "#btnNext", "window.fgm.getState().step === 4", 2, 3000);
  s = await st(page);
  check("点「下一步」进第 4 屏「确认」（还是占位，「这一步还没有做」）；「下一步」不可点", s.step === 4 && s.maxStep === 4 && has(await text(page, "#step4"), "这一步还没有做") && s.foot[2] === false && has(s.foot[3], "还差"));
  await clickUntil(page, '#stepper li[data-n="3"]', "window.fgm.getState().step === 3", 2, 3000);
  check("从第 4 屏回到第 3 屏，卡片还在", (await st(page)).step === 3 && (await cardNames(page)).length === 6);

  /* ---- J2. 处理中改 Key 被锁；停止和继续；停止后改 Key，继续前出确认（P2、P3、TB120） ---- */
  await resetToStep2(page);
  await setMock(page, { file: "", delay: "800" });
  await upload(page, samples, ["A2", "A3", "A7", "A8", "A9", "B2", "B3", "B4"]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  await page.wait(150);
  await clickUntil(page, '#stepper li[data-n="1"]', "window.fgm.getState().step === 1", 2, 3000);
  s = await st(page);
  const lock1 = await page.eval("(function(){ var k = document.getElementById('keyIn'); var v = document.querySelector('select[data-bind=\"vendor\"]'); return { keyDisabled: k.disabled, vendorDisabled: v.disabled, clearDisabled: document.querySelector('[data-act=\"keyClear\"]').disabled, lockMsg: (document.getElementById('lockMsg') || {}).textContent || '', testDisabled: document.querySelector('[data-act=\"test\"]').disabled }; })()");
  await page.eval("(function(){ var k = document.getElementById('keyIn'); k.value = 'hacked-key'; k.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await page.wait(200);
  check("处理进行中回到设置：Key 填写框、厂商选择框、「清除 Key」都锁住，旁边写「处理结束后才能修改」；程序改输入框也不生效（Key 还是原来的 15 位）", lock1.keyDisabled && lock1.vendorDisabled && lock1.clearDisabled && has(lock1.lockMsg, "处理结束后才能修改") && (await st(page)).settings.keyLength === 15, JSON.stringify(lock1));
  await page.shot("29-step1-locked.png");
  await clickUntil(page, '#stepper li[data-n="3"]', "window.fgm.getState().step === 3", 2, 3000);
  check("处理进行中可以回到第 3 屏看（P2「往回走」）", (await st(page)).step === 3);
  await waitRun(page, "r.done >= 1", 30000);
  const beforeStop = await RUN(page);
  const cardsBefore = (await cardNames(page)).length;
  await clickUntil(page, '[data-act="stop"]', "window.fgm.getRun().status === 'stopped'", 2, 4000);
  await waitRun(page, "r.status === 'stopped' && r.inflight === 0", 20000);
  await page.wait(1500);
  const afterStopA = await RUN(page);
  await page.wait(2500);
  const afterStopB = await RUN(page);
  s = await st(page);
  const t3s = await text(page, "#step3");
  const stopParts = { stopped: afterStopB.status === "stopped", box: !!(await page.eval("document.getElementById('stoppedBox') && document.getElementById('stoppedBox').textContent.indexOf('继续处理') >= 0")), resumeBtn: !!(await page.eval("document.querySelector('[data-act=\"resume\"]')")), noStopBtn: !(await page.eval("document.querySelector('[data-act=\"stop\"]')")), foot: s.foot[2] === false && has(s.foot[3], "已停止。点「继续处理」接着做") };
  check("点「停止处理」：状态「已停止」，写「点「继续处理」从没做完的那一篇接着做」，出现「继续处理」、「停止处理」消失；「下一步」不可点，旁边写「已停止。点「继续处理」接着做」", Object.values(stopParts).every(Boolean), JSON.stringify(stopParts) + " | " + t3s.slice(0, 80));
  check("停止以后不再有新的请求（停止后 " + (afterStopB.requests - afterStopA.requests) + " 次；停时有 " + (afterStopB.requests - beforeStop.requests) + " 次在途、都返回了），已出的 " + cardsBefore + " 张卡片还在", afterStopB.requests === afterStopA.requests && (await cardNames(page)).length >= cardsBefore && cardsBefore >= 1, "requests " + beforeStop.requests + " → " + afterStopA.requests + " → " + afterStopB.requests);
  await page.shot("30-step3-stopped.png");
  /* 停止以后可以改 Key：改了再点「继续处理」先出确认（P2） */
  await clickUntil(page, '#stepper li[data-n="1"]', "window.fgm.getState().step === 1", 2, 3000);
  check("停止以后回到设置：Key 可以改了，没有「处理结束后才能修改」", await page.eval("!document.getElementById('keyIn').disabled && !document.getElementById('lockMsg')"));
  await page.type("#keyIn", "mock-key-987654");
  await page.wait(300);
  await clickUntil(page, '#stepper li[data-n="3"]', "window.fgm.getState().step === 3", 2, 3000);
  check("停止后改了 Key：pipeline 记下「设置改过」，继续以前要确认", (await RUN(page)).settingsChanged === true && (await RUN(page)).needsConfirm === true);
  await clickUntil(page, '[data-act="resume"]', "document.getElementById('modal').classList.contains('on')", 2, 3000);
  await page.wait(300);
  const modalTxt = await text(page, "#modalBox");
  const modalOn = await page.eval("document.getElementById('modal').classList.contains('on')");
  check("点「继续处理」先出确认框，原句「剩下的文献将用新的模型处理，费用按新的单价算」", modalOn && has(modalTxt, "剩下的文献将用新的模型处理，费用按新的单价算"), modalTxt);
  await page.shot("31-step3-resume-confirm.png");
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '取消'; }).click()");
  await page.wait(400);
  check("点「取消」不继续：还是「已停止」", (await RUN(page)).status === "stopped");
  await clickUntil(page, '[data-act="resume"]', "document.getElementById('modal').classList.contains('on')", 2, 3000);
  await page.wait(300);
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '确定'; }).click()");
  check("点「确定」才继续：状态回到「处理中」", await waitRun(page, "r.status === 'running'", 5000));
  const fin2 = await waitRun(page, "r.status === 'finished'", 90000);
  const r2 = await RUN(page);
  check("继续以后从没做完的接着做：8 篇都已完成，停止前的卡片都还在（" + cardsBefore + " 张），设置改过的标记清掉", fin2 && r2.done === 8 && r2.total === 8 && r2.failed === 0 && (await cardNames(page)).length === 8 && r2.settingsChanged === false, "done " + r2.done + "/" + r2.total + " | names " + (await cardNames(page)).join(","));
  await page.shot("32-step3-resumed-finished.png");

  /* ---- J3. 处理到一半刷新，回来接着做（4.4「刷新或中断」、TB111）；处理结束后追加文件，点「处理新增的 N 篇」（P32） ---- */
  await resetToStep2(page);
  await setMock(page, { file: "", delay: "800" });
  await upload(page, samples, ["A9", "B2", "B3", "N06"]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  await waitRun(page, "r.done >= 1", 30000);
  const rBefore = await RUN(page);
  const doneBefore = rBefore.items.filter(i => i.proc === "done").map(i => i.name.slice(0, 3));
  await waitSaved(page);
  await page.reload(800);
  await page.waitFor(READY, 20000);
  await page.wait(600);
  /* 刷新以后测试条按网址重置（延迟不再有）；场景和延迟只在网址上，这里把延迟填回去，后面的请求不要太快也不要超过超时 */
  await setMock(page, { file: "", delay: "800" });
  const rAfter = await RUN(page);
  s = await st(page);
  check("处理到一半刷新：回到第 3 屏，处理接着做（不用手点），提示「页面被重新加载过，接着处理没做完的文献」；刷新前已完成的 " + doneBefore.length + " 篇（" + doneBefore.join("、") + "）卡片还在", s.step === 3 && ["running", "finished"].includes(rAfter.status) && (await toasts(page)).some(t => has(t, "接着处理没做完")) && doneBefore.every(n => (rAfter.items.find(i => i.name.startsWith(n)) || {}).proc === "done"), "status " + rAfter.status + " | toasts " + (await toasts(page)).join(" / "));
  await page.shot("33-step3-after-reload.png");
  await waitRun(page, "r.status === 'finished'", 60000);
  check("刷新回来接着做完：4 篇都已完成", (await RUN(page)).done === 4 && (await cardNames(page)).length === 4, "done " + (await RUN(page)).done);
  /* 处理结束以后追加文件 */
  await clickUntil(page, '#stepper li[data-n="2"]', "window.fgm.getState().step === 2", 2, 3000);
  await upload(page, samples, ["N26", "N27"]);
  await clickUntil(page, "#btnNext", "window.fgm.getState().step === 3", 2, 3000);
  await page.wait(300);
  s = await st(page);
  const t3n = await text(page, "#step3");
  check("处理结束后回到「上传」追加 2 篇，回到处理：出现「处理新增的 2 篇」，不自动处理；「下一步」不可点，旁边写还有 2 篇新增的没有处理", s.step === 3 && has(t3n, "处理新增的 2 篇") && (await RUN(page)).pendingNew === 2 && (await RUN(page)).done === 4 && s.foot[2] === false && has(s.foot[3], "2 篇新增"), s.foot[3]);
  await page.shot("34-step3-pending-new.png");
  await clickUntil(page, '[data-act="processNew"]', "window.fgm.getRun().pendingNew === 0", 2, 4000);
  const fin3 = await waitRun(page, "r.status === 'finished' && r.pendingNew === 0", 60000);
  await page.wait(300);
  s = await st(page);
  check("点「处理新增的 2 篇」：新增的处理完，6 篇都已完成，按钮消失，「下一步」可以点", fin3 && (await RUN(page)).done === 6 && !has(await text(page, "#step3"), "处理新增的") && s.foot[2] === true, "done " + (await RUN(page)).done);

  /* ---- J4. 失败、四种出错的文案（TB118）、重试成功、不带它继续、需识别的篇「等待」加原因、限流和网络断开时顶部的说明、自动降并发 ---- */
  await resetToStep2(page);
  await setMock(page, { file: "A2:error,B2:network,W07:quota", delay: "0" });
  await upload(page, samples, ["A2", "B2", "W07", "N17", fixtures.garbage, fixtures.encrypted]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  const w4 = await watchRun(page, r => r.status === "finished" || r.status === "stopped", 90000);
  const r4 = w4.r;
  await page.wait(400);   /* 结束以后这一屏 60 毫秒后才重画，等它画完再读页面 */
  s = await st(page);
  const fA2 = itemOf(r4, "A2"), fB2 = itemOf(r4, "B2"), fW07 = itemOf(r4, "W07"), fN17 = itemOf(r4, "N17"), fG = itemOf(r4, "garbage"), fE = itemOf(r4, "encrypted");
  check("自动重新请求 3 次仍不行按失败：接口报错（A2）、网络断开（B2）、调用次数超限（W07）各发 4 次", fA2.proc === "fail" && fA2.fail.kind === "error" && fA2.requestAttempts === 4 && fB2.proc === "fail" && fB2.fail.kind === "network" && fB2.requestAttempts === 4 && fW07.proc === "fail" && fW07.fail.kind === "rate_limit" && fW07.requestAttempts === 4, [fA2, fB2, fW07].map(i => i.proc + ":" + (i.fail || {}).kind + ":" + i.requestAttempts).join(" | "));
  const cA2 = await cardOf(page, "A2"), cB2 = await cardOf(page, "B2"), cW07 = await cardOf(page, "W07"), cG = await cardOf(page, "garbage"), cE = await cardOf(page, "encrypted"), cN17 = await cardOf(page, "N17");
  const skipBtns0 = await page.eval("document.querySelectorAll('#step3 [data-act=\"skip\"]').length");
  check("出错的篇在那一篇上标出「失败」，有中文说明和处理办法、「重试」；第一回失败没有「不带它继续」的按钮", [cA2, cB2, cW07, cG, cE].every(c => has(c, "失败") && has(c, "处理失败：") && has(c, "处理办法：") && has(c, "重试")) && skipBtns0 === 0, "不带它继续的按钮 " + skipBtns0 + " 个 | " + [cA2, cB2, cW07, cG, cE].map(c => c.indexOf("处理失败：") >= 0 && c.indexOf("处理办法：") >= 0).join(",") + " | " + cE.slice(0, 160));
  check("TB118 四种出错在篇目上各有中文说明和处理办法：Key 无效见 J5；网络断开「网络断开。自动重新请求 3 次仍不通，网络恢复后才能接着处理」；调用次数超限「厂商限制了调用次数，正在自动等待」；文件损坏「文件不完整，或者不是有效的 PDF，打不开，做不了要点卡片。」", has(cB2, "网络断开") && has(cB2, "自动重新请求 3 次仍不通，网络恢复后才能接着处理") && has(cB2, "检查网络") && has(cW07, "调用次数超限") && has(cW07, "厂商限制了调用次数，正在自动等待") && has(cW07, "不用手动重新请求") && has(cG, "文件损坏") && has(cG, "文件不完整，或者不是有效的 PDF，打不开，做不了要点卡片。") && has(cG, "可以「重试」；仍失败可以取消勾选，或者不带它继续"), (cB2 + " || " + cW07 + " || " + cG).slice(0, 300));
  check("带密码的篇也有说明「这篇 PDF 设了打开密码，读不出文字，做不了要点卡片。」和处理办法", has(cE, "带密码") && has(cE, "这篇 PDF 设了打开密码，读不出文字，做不了要点卡片。") && has(cE, "回到「上传」给这一篇填密码再「重试」"), cE.slice(0, 120));
  check("需识别的篇（N17）：处理状态「等待」加原因「需要识别，识别功能做好以后再处理」，不算失败、不计入剩余，这一步不受它挡", fN17.proc === "wait" && fN17.waitReason === "需要识别，识别功能做好以后再处理" && fN17.fail === null && r4.ocrWaiting === 1 && r4.failed === 5 && has(cN17, "等待") && has(cN17, "需要识别，识别功能做好以后再处理") && has(await text(page, "#ocrLine"), "需识别的 1 篇在等待：N17"), cN17.slice(0, 100) + " | failed " + r4.failed + " ocrWaiting " + r4.ocrWaiting);
  check("限流时页面顶部说明「厂商限制了调用次数，正在自动等待」（ER10），网络断开时「网络断开，网络恢复后自动接着处理」（ER11），并且自动降了并发（现在 " + r4.concurrency + "）", w4.seen.some(t => has(t, "厂商限制了调用次数，正在自动等待")) && w4.seen.some(t => has(t, "网络断开，网络恢复后自动接着处理")) && r4.concurrency < 3, w4.seen.join(" || "));
  check("还有没重试过的失败篇：「下一步」不可点，旁边写「还差：5 篇失败了，点「重试」，或者「不带它继续」」", s.foot[2] === false && has(s.foot[3], "还差：5 篇失败"), s.foot[3]);
  await page.shot("35-step3-failures.png");
  const clips4 = await page.clips("36-step3-failures", 1400);
  check("出错篇目的长页面截图 " + clips4.names.length + " 段（要自己看）", true, "页面高 " + clips4.full);
  /* 重试成功：把 B2 的场景去掉，点「重试」 */
  const reqBeforeRetry = r4.requests;
  await setMock(page, { file: "A2:error,W07:quota" });
  await clickUntil(page, '#step3 [data-act="retry"][data-id="' + fB2.id + '"]', "window.fgm.getRun().items.find(function(i){ return i.id === '" + fB2.id + "'; }).retries === 1", 2, 3000);
  await waitRun(page, "(window.fgm.getRun().items.find(function(i){ return i.id === '" + fB2.id + "'; }) || {}).proc === 'done'", 30000);
  const rB2 = await RUN(page);
  check("一篇失败后改好再点「重试」：只重做这一篇，重试成功出了卡片（retries 记 1），别的篇不动", itemOf(rB2, "B2").proc === "done" && itemOf(rB2, "B2").retries === 1 && !!rB2.cards[fB2.id] && itemOf(rB2, "A2").proc === "fail" && rB2.requests > reqBeforeRetry, "requests " + reqBeforeRetry + " → " + rB2.requests);
  /* 重试仍失败：A2 还是报错，点「重试」再失败一次，出现「不带它继续」 */
  await clickUntil(page, '#step3 [data-act="retry"][data-id="' + fA2.id + '"]', "window.fgm.getRun().items.find(function(i){ return i.id === '" + fA2.id + "'; }).retries === 1", 2, 3000);
  await waitRun(page, "(window.fgm.getRun().items.find(function(i){ return i.id === '" + fA2.id + "'; }) || {}).retries === 1 && (window.fgm.getRun().items.find(function(i){ return i.id === '" + fA2.id + "'; }) || {}).proc === 'fail'", 30000);
  await page.wait(300);
  const cA2b = await cardOf(page, "A2");
  const skipBtnA2 = await page.eval("!!document.querySelector('#step3 [data-act=\"skip\"][data-id=\"" + fA2.id + "\"]')");
  check("重试仍失败：这一篇还是失败，出现「不带它继续」的按钮（只重试过一次的才有）", skipBtnA2 && itemOf(await RUN(page), "A2").retries === 1 && (await page.eval("document.querySelectorAll('#step3 [data-act=\"skip\"]').length")) === 1, cA2b.slice(0, 80));
  await clickUntil(page, '#step3 [data-act="skip"][data-id="' + fA2.id + '"]', "window.fgm.getRun().items.find(function(i){ return i.id === '" + fA2.id + "'; }).skip === true", 2, 3000);
  await page.wait(300);
  const rSkip = await RUN(page);
  check("点「不带它继续」：这一篇保持失败、不计入总数和剩余（共 5 篇；B2 已重试成功，失败的是 W07、garbage、encrypted 3 篇），按钮消失；页面上照常标出", itemOf(rSkip, "A2").skip === true && itemOf(rSkip, "A2").proc === "fail" && rSkip.total === 5 && rSkip.failed === 3 && !(await page.eval("!!document.querySelector('#step3 [data-act=\"skip\"][data-id=\"" + fA2.id + "\"]')")) && has(await cardOf(page, "A2"), "失败"), "total " + rSkip.total + " failed " + rSkip.failed);
  /* 带密码的「重试」先问密码 */
  await clickUntil(page, '#step3 [data-act="retry"][data-id="' + fE.id + '"]', "document.getElementById('modal').classList.contains('on')", 2, 3000);
  await page.wait(300);
  check("带密码的篇点「重试」：先出密码框（这一篇带密码）", await page.eval("document.getElementById('modal').classList.contains('on')") && has(await text(page, "#modalBox"), "这一篇带密码") && !!await page.eval("document.getElementById('retryPw')"));
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '取消'; }).click()");
  await page.shot("37-step3-after-skip.png");

  /* ---- J5. Key 无效时整批自动停下，改好以后继续；余额不足同样（主会话代定；ER08、ER09） ---- */
  await resetToStep2(page);
  await setMock(page, { file: "A9:bad_key", delay: "300" });
  await upload(page, samples, ["A9", "B2", "B3", "A3", "A7", "A8"]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  const stopped5 = await waitRun(page, "r.status === 'stopped' && r.inflight === 0", 30000);
  await page.wait(800);
  const r5 = await RUN(page);
  s = await st(page);
  const t5 = await text(page, "#step3");
  const top5 = await text(page, "#topMsg");
  check("第一篇因 Key 无效失败：整批自动停下，状态「已停止」并写原因「Key 无效」；页面顶部说明「处理已自动停止：Key 无效」和处理办法", stopped5 && r5.status === "stopped" && r5.stopReason && r5.stopReason.kind === "bad_key" && has(t5, "已停止") && has(t5, "Key 无效") && has(top5, "处理已自动停止：Key 无效") && has(top5, "改 Key 后再试"), top5.slice(0, 120));
  check("不再发新的请求：一共 " + r5.requests + " 次，全部是 A9（1 次）和同时在做的 B3、B2 发的；A3、A7、A8 一次都没发", r5.requests === itemOf(r5, "A9").requestAttempts + itemOf(r5, "B3").requestAttempts + itemOf(r5, "B2").requestAttempts && itemOf(r5, "A9").requestAttempts === 1 && ["A3", "A7", "A8"].every(c => itemOf(r5, c).requestAttempts === 0 && itemOf(r5, c).proc === "wait") && itemOf(r5, "A9").fail.kind === "bad_key", r5.items.map(i => i.name.slice(0, 2) + ":" + i.proc + ":" + i.requestAttempts).join(" "));
  check("停下以后：「继续处理」可以点；「下一步」不可点，旁边写「已停止：Key 无效。改好以后点「继续处理」」；设置可以改了", await page.eval("!document.querySelector('[data-act=\"resume\"]').disabled") && s.foot[2] === false && has(s.foot[3], "已停止：Key 无效") && r5.canEditSettings === true, s.foot[3]);
  await page.shot("38-step3-auto-stop.png");
  const cA9 = await cardOf(page, "A9");
  check("Key 无效的篇上的说明：「Key 无效。处理已自动停止，不再发新的请求；已完成的文献都在…」，处理办法「改 Key 后再试。」", has(cA9, "Key 无效。处理已自动停止，不再发新的请求") && has(cA9, "改 Key 后再试"), cA9.slice(0, 120));
  await setMock(page, { file: "" });
  await clickUntil(page, '[data-act="resume"]', "window.fgm.getRun().status !== 'stopped'", 2, 4000);
  const fin5 = await waitRun(page, "r.status === 'finished'", 60000);
  const r5b = await RUN(page);
  check("改好以后点「继续处理」：从没做完的接着做，因这个原因失败的 A9 也接着做，6 篇都已完成", fin5 && r5b.done === 6 && r5b.total === 6 && itemOf(r5b, "A9").proc === "done" && r5b.stopReason === null, "done " + r5b.done + " | " + r5b.items.map(i => i.name.slice(0, 2) + ":" + i.proc).join(" "));
  /* 余额不足 */
  await resetToStep2(page);
  await setMock(page, { file: "N06:no_balance", delay: "0" });
  await upload(page, samples, ["N06", "N26"]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  await waitRun(page, "r.status === 'stopped' && r.inflight === 0", 30000);
  await page.wait(300);
  const r5c = await RUN(page);
  check("Key 余额不足同样整批自动停下：顶部「处理已自动停止：Key 余额不足」，篇目上写「Key 的余额不足。处理已自动停止」，处理办法去充值", r5c.status === "stopped" && r5c.stopReason.kind === "no_balance" && has(await text(page, "#topMsg"), "处理已自动停止：Key 余额不足") && has(await cardOf(page, "N06"), "Key 的余额不足。处理已自动停止") && has(await cardOf(page, "N06"), "充值"), (await text(page, "#topMsg")).slice(0, 100));
  await setMock(page, { file: "" });
  await clickUntil(page, '[data-act="resume"]', "window.fgm.getRun().status !== 'stopped'", 2, 4000);
  check("充值以后点「继续处理」：从没做完的接着做，因这个原因失败的 N06 也重做，2 篇都已完成", (await waitRun(page, "r.status === 'finished'", 30000)) && (await RUN(page)).done === 2 && (await RUN(page)).failed === 0, "done " + (await RUN(page)).done + " failed " + (await RUN(page)).failed);

  /* ---- J6. 其余模拟场景各触发一次：超时、拒答、空、格式读不出来、缺项、页码超出、繁体中文、编造摘录、清单外文献、只 1 条能核实、汇总时改写、限流一次后正常 ---- */
  await resetToStep2(page);
  await setMock(page, { file: "N06:timeout,N26:refuse,N27:empty,N28:invalid-format,N29:invalid-missing,N30:invalid-page,N31:invalid-language,N32:invalid-fabricated,N33:invalid-ref,N34:one-verified,A9:summary-bad,A3:rate_limit", delay: "0" });
  await upload(page, samples, ["N06", "N26", "N27", "N28", "N29", "N30", "N31", "N32", "N33", "N34", "A9", "A3"]);
  await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
  const w6 = await watchRun(page, r => r.status === "finished" || r.status === "stopped", 150000);
  const r6 = w6.r;
  await page.wait(400);
  const k6 = code => { const i = itemOf(r6, code); return i ? (i.proc + ":" + (i.fail ? i.fail.kind + "/" + i.fail.title + "/" + i.fail.message : "v" + i.verifiedCount + "/" + (r6.cards[i.id] ? r6.cards[i.id].tooFewEvidence : "-"))) : "?"; };
  check("超时（mockTimeout 1 秒）：按 180 秒超时处理，自动重新请求 3 次仍不行按失败「模型响应太慢」，说明「超过 180 秒没有返回，按超时处理。自动重新请求 3 次（间隔 10、30、60 秒）仍不行。」", itemOf(r6, "N06").fail.kind === "timeout" && itemOf(r6, "N06").requestAttempts === 4 && itemOf(r6, "N06").fail.message === "超过 180 秒没有返回，按超时处理。自动重新请求 3 次（间隔 10、30、60 秒）仍不行。", k6("N06"));
  check("拒答、返回空、格式读不出来、缺项、页码超出、清单外的文献：都归「模型返回的内容不合格」，说明里写明原因，各发 4 次", ["N26", "N27", "N28", "N29", "N30", "N33"].every(c => itemOf(r6, c).proc === "fail" && itemOf(r6, c).fail.kind === "invalid" && itemOf(r6, c).fail.title === "模型返回的内容不合格" && itemOf(r6, c).requestAttempts === 4) && has(itemOf(r6, "N26").fail.message, "模型拒答") && has(itemOf(r6, "N27").fail.message, "返回空的内容") && has(itemOf(r6, "N28").fail.message, "格式读不出来") && has(itemOf(r6, "N29").fail.message, "缺了必填的项") && has(itemOf(r6, "N30").fail.message, "页码超出这篇文献的页数") && has(itemOf(r6, "N33").fail.message, "引用了本次清单里没有的文献"), ["N26", "N27", "N28", "N29", "N30", "N33"].map(k6).join(" | "));
  check("该用中文却不是简体中文（繁体）：不合格，原因「该用中文的地方不是简体中文」", itemOf(r6, "N31").fail.kind === "invalid" && has(itemOf(r6, "N31").fail.message, "该用中文的地方不是简体中文"), k6("N31"));
  const dom32 = await page.eval("(function(){ var cs = Array.from(document.querySelectorAll('#step3 .card')); var c = cs.find(function(x){ return /^N32[^0-9]/.test((x.querySelector('.nm') || {}).textContent || ''); }); return c ? [c.querySelectorAll('.vf.n').length, c.querySelectorAll('.vf.y').length, c.textContent.indexOf('能用的证据太少') >= 0, c.textContent.indexOf('已自动重新请求一次') >= 0].join(',') : 'no card'; })()");
  check("编造的摘录（P10 查不出）：卡片出来但 5 条都「未核实」，自动重新请求一次仍不到 3 条，卡片上写「能用的证据太少」", itemOf(r6, "N32").proc === "done" && r6.cards[itemOf(r6, "N32").id].verifiedCount === 0 && r6.cards[itemOf(r6, "N32").id].tooFewEvidence === true && dom32 === "5,0,true,true", k6("N32") + " | 卡片上 [未核实, 已核实, 太少, 重新请求过] = " + dom32);
  check("只返回 1 条能核实的（ER48）：卡片 1 条「已核实」、4 条「未核实」，写「能用的证据太少」", itemOf(r6, "N34").proc === "done" && r6.cards[itemOf(r6, "N34").id].verifiedCount === 1 && r6.cards[itemOf(r6, "N34").id].tooFewEvidence === true, k6("N34"));
  check("分段汇总的结果不合格（ER47）：说明「分段汇总的结果不合格：汇总时引用了不存在的摘录」", itemOf(r6, "A9").fail.kind === "invalid" && has(itemOf(r6, "A9").fail.message, "分段汇总的结果不合格：汇总时引用了不存在的摘录"), k6("A9"));
  check("限流一次后正常：第一回 429 以后自动等待、降并发，重新请求就正常出卡片（摘录都核实）", itemOf(r6, "A3").proc === "done" && itemOf(r6, "A3").requestAttempts >= 2 && !itemOf(r6, "A3").fail && r6.cards[itemOf(r6, "A3").id].verifiedCount >= 3 && w6.seen.some(t => has(t, "厂商限制了调用次数，正在自动等待")), k6("A3") + " | " + w6.seen.filter(t => has(t, "厂商限制")).join(" || "));
  check("这 12 篇：3 篇出卡片（编造摘录的、只 1 条能核实的、限流后正常的），9 篇失败；「下一步」不可点", r6.done === 3 && r6.failed === 9 && (await st(page)).foot[2] === false, "done " + r6.done + " failed " + r6.failed);
  await page.shot("39-step3-scenarios.png");
  const clips6 = await page.clips("40-step3-scenarios", 1400);
  check("场景批量的长页面截图 " + clips6.names.length + " 段（要自己看）", true, "页面高 " + clips6.full);

  /* ---- 第 4 至 7 屏还是占位；页面文字里没有「开发步」；来回走 ---- */
  const phAll = await page.eval("(async function(){ var m = await import('/app/ui/placeholder.js'); return [4,5,6,7].map(function(n){ return m.renderPlaceholder({ S: { started: true, files: [] } }, n); }); })()");
  check("第 4 至 7 屏的占位文字：都写「这一步还没有做」，没有「开发步」这类字", phAll.length === 4 && phAll.every(t => has(t, "这一步还没有做") && !has(t, "开发步")), phAll.map(t => t.replace(/<[^>]+>/g, "").slice(0, 36)).join(" | "));
  const srcScan = devWordsInSources();
  check("frame.js、placeholder.js 去掉注释以后没有「开发步」；「下一步」旁边第 4 至 7 步的 4 条话都以「还差」开头（第 3 步的话由处理流程给）", srcScan.bad.length === 0 && srcScan.hints.length === 4 && srcScan.hints.every(h => /^还差/.test(h)), JSON.stringify(srcScan));
  check("第 5 至 7 步在步骤条上还不能点", await page.eval("document.querySelector('#stepper li[data-n=\"5\"]').classList.contains('done') === false && document.querySelector('#stepper li[data-n=\"7\"]').classList.contains('cur') === false"));
  await clickUntil(page, '#stepper li[data-n="2"]', "window.fgm.getState().step === 2", 2, 3000);
  check("能从第 3 屏回到第 2 屏；页脚变成「回到处理」", (await st(page)).step === 2 && (await text(page, "#btnNext")) === "回到处理");
  await clickUntil(page, "#btnNext", "window.fgm.getState().step === 3", 2, 3000);
  check("「回到处理」回到第 3 屏", (await st(page)).step === 3);
  const sweep = await sweepAll(page, check);
  check("每一屏的按钮、输入框都真实点过一遍，没反应的有 " + sweep.dead.length + " 个", sweep.dead.length === 0, sweep.dead.join("；") || ("共点了 " + sweep.n + " 个"));

  /* ================= K. 普通模式（不带 ?mock=1） ================= */
  /* v0.5（第 2 步）：普通模式下 DeepSeek 可以选、模型框可以选、单价表和「还没有 Key？」能看到。
     这一段绝对不能发真实网络请求：页面起来以后把 window.fetch 换成只会记下来的假函数，不点「测试连接」，结束前核对 fetch 的调用次数是 0 */
  /* 先关掉测试模式的页面：它关掉时记「已关闭」，普通模式的页面打开时就是空清单、第 1 步，不会接着上一次的清单走 */
  await waitSaved(page);
  await browser.closePage(page);
  await new Promise(r => setTimeout(r, 400));
  const pageN = await browser.newPage(url);
  await pageN.waitFor(READY, 20000);
  /* 普通模式和测试模式是同一个来源，本机设置是共用的：先清掉前面测试模式留下的设置（Key、厂商），重新打开，从「第一次打开」的状态开始查 */
  await pageN.eval("localStorage.removeItem('fgm.settings.v1'); 1");
  await pageN.reload(800);
  await pageN.waitFor(READY, 20000);
  await pageN.eval("window.__realFetch = []; window.fetch = function(u){ window.__realFetch.push(String(u)); return Promise.reject(new Error('自测：普通模式不联网')); }; 1");
  await pageN.wait(500);
  const sn = await pageN.eval("(function(){ var o = Array.from(document.querySelector('select[data-bind=\"vendor\"]').options); return o.map(function(x){ return x.textContent + (x.disabled ? '[不可选]' : '[可选]') + (x.value ? '=' + x.value : '') + (x.selected ? '[选中]' : ''); }); })()");
  check("普通模式：没有测试条；厂商下拉里没有「模拟接口」；DeepSeek 可选并默认选中，火山方舟、阿里百炼不可选", (await pageN.eval("document.getElementById('mockBar').classList.contains('hidden')")) && !sn.some(x => has(x, "模拟接口")) && sn.some(x => x === "DeepSeek[可选]=deepseek[选中]") && sn.filter(x => has(x, "不可选")).length === 2 && (await st(pageN)).settings.vendor === "deepseek", sn.join(" | "));
  check("普通模式：上一次的文献已清除，在第 1 步", (await st(pageN)).step === 1 && (await st(pageN)).files.length === 0);
  const s1 = await text(pageN, "#step1");
  const modelOpts = await pageN.eval("(function(){ var s = document.querySelector('select[data-bind=\"model\"]'); return s ? { disabled: s.disabled, value: s.value, opts: Array.from(s.options).map(function(x){ return x.value; }) } : null; })()");
  check("普通模式：文字模型可以选，默认 deepseek-flash，另一个是 deepseek-v4-pro；旁边写明看图模型固定是 deepseek-flash", !!modelOpts && modelOpts.disabled === false && modelOpts.value === "deepseek-flash" && modelOpts.opts.join(",") === "deepseek-flash,deepseek-v4-pro" && has(s1, "看图模型固定是 deepseek-flash"), JSON.stringify(modelOpts));
  check("普通模式：单价表和时段表能看到（两个模型、空闲和高峰两列、时段规则、「按 2026 年 12 月的单价，实际以厂商账单为准」）", has(s1, "单价和时段") && has(s1, "按 2026 年 12 月的单价，实际以厂商账单为准") && has(s1, "空闲时段") && has(s1, "高峰时段") && has(s1, "9:00 至 12:00、14:00 至 18:00") && has(s1, "价格是高峰的一半") && has(s1, "0.02") && has(s1, "27") && has(s1, "deepseek-v4-pro"), "");
  check("普通模式：「还没有 Key？」里有 DeepSeek 开放平台的链接和预计花费的范围，写明是估算", has(s1, "还没有 Key？") && has(s1, "https://platform.deepseek.com") && has(s1, "按 58 篇样本、用价格较低的模型估，跑一次大约") && /大约 \d+(\.\d+)? 至 \d+(\.\d+)? 元/.test(s1) && has(s1, "这是估算") && (await pageN.eval("document.querySelectorAll('#helpBox a[href=\"https://platform.deepseek.com\"]').length")) >= 1, "");
  check("普通模式：没有 Key 时「测试连接」不可点，「下一步」不可点", (await pageN.eval("document.querySelector('[data-act=\"test\"]').disabled")) && (await st(pageN)).foot[2] === false);
  await pageN.shot("26-normal-mode.png");
  await pageN.type("#keyIn", "sk-anything-not-real");
  check("普通模式：填了 Key 以后「测试连接」可以点（这一段不点它，不发真实请求）", !(await pageN.eval("document.querySelector('[data-act=\"test\"]').disabled")));
  check("普通模式：填了 Key 以前「下一步」还是不可点（测试连接还没成功）", (await st(pageN)).foot[2] === false && has((await st(pageN)).foot[3], "测试连接"));
  await pageN.setSelect('select[data-bind="model"]', "deepseek-v4-pro");
  await pageN.wait(200);
  check("普通模式：改选文字模型 deepseek-v4-pro 以后存进设置，看图模型还是 deepseek-flash", (await st(pageN)).settings.model === "deepseek-v4-pro" && has(await text(pageN, "#step1"), "看图模型固定是 deepseek-flash"));
  await pageN.eval("document.getElementById('priceBox').open = true; document.getElementById('helpBox').open = true; document.getElementById('priceBox').scrollIntoView({block: 'start'}); 1");
  await pageN.wait(300);
  await pageN.shot("27-normal-mode-price-help.png");
  check("普通模式：这一段没有发出任何真实网络请求（页面的 fetch 没有被调用）", (await pageN.eval("window.__realFetch.length")) === 0, JSON.stringify(await pageN.eval("window.__realFetch")));
  await browser.closePage(pageN);

  /* ================= M. 一次选 62 个（测试报告缺陷 3；04 的 P4 ②③） ================= */
  /* 61 个内容不同的小 PDF（doc-01 至 doc-61：把 text-en.pdf 里「0123456789」换成等长的编号，字节数不变）加 1 个和 doc-01 字节相同的 doc-62。
     要求：先按内容去重（doc-62 不算），再按文件名排序，前 60 个进清单；doc-61 不进清单也不检查；清单从头到尾不超过 60 条（v0.1 会先列 62 条再截） */
  const manyDir = path.join(path.dirname(fixtures.textEn), "many");
  fs.mkdirSync(manyDir, { recursive: true });
  const basePdf = fs.readFileSync(fixtures.textEn, "latin1");
  const many = [];
  for (let i = 1; i <= 61; i++) {
    const file = path.join(manyDir, "doc-" + String(i).padStart(2, "0") + ".pdf");
    fs.writeFileSync(file, Buffer.from(basePdf.replace("0123456789", String(i).padStart(10, "0")), "latin1"));
    many.push(file);
  }
  const dup62 = path.join(manyDir, "doc-62.pdf");
  fs.writeFileSync(dup62, fs.readFileSync(many[0]));
  many.push(dup62);
  const pageM = await browser.newPage(URL_MOCK);
  await pageM.waitFor(READY, 20000);
  /* K 段的普通模式页面改过本机设置（厂商、Key）：这里显式选回模拟接口、填回 Key，不靠上一次留下的 */
  await pageM.setSelect('select[data-bind="vendor"]', "mock");
  await pageM.type("#keyIn", "mock-key-123456");
  await pageM.wait(200);
  await pageM.click('[data-act="test"]');
  await pageM.waitFor("window.fgm.getState().tested === true", 10000);
  await pageM.click("#btnNext");
  await pageM.wait(200);
  const probe = () => pageM.eval("(function(){ var s = window.fgm.getState(); return { n: s.files.length, c: s.checking, saw61: s.files.some(function(f){ return f.name === 'doc-61.pdf'; }), toasts: Array.from(document.querySelectorAll('#toasts .toast')).map(function(t){ return t.textContent; }) }; })()");
  const t62 = Date.now();
  await pageM.files("#fileIn", many);
  /* 选进去以后每 40 毫秒看一眼清单，直到检查完：记第一次看到的条数、最多到过几条、doc-61 有没有出现过、出现过哪些提示 */
  const seen = { first: null, max: 0, saw61: false, toasts: new Set(), polls: 0 };
  let pm = null;
  for (let i = 0; i < 600; i++) {
    pm = await probe();
    seen.polls++;
    if (pm.n && seen.first === null) seen.first = pm.n;
    if (pm.n > seen.max) seen.max = pm.n;
    if (pm.saw61) seen.saw61 = true;
    pm.toasts.forEach(t => seen.toasts.add(t));
    if (pm.n && pm.c === 0) break;
    await pageM.wait(40);
  }
  const sm = await st(pageM);
  const kpi = await pageM.eval("(document.querySelector('#step2 .kpis b') || {}).textContent");
  check("一次选 62 个（61 个不同 + 1 个重复）：清单从一开始就是 60 条（看了 " + seen.polls + " 次：第一次 " + seen.first + " 条，最多 " + seen.max + " 条），检查完还是 60 条", sm.files.length === 60 && seen.first === 60 && seen.max === 60, JSON.stringify({ first: seen.first, max: seen.max, polls: seen.polls }) + " 最终 " + sm.files.length);
  check("按文件名排序排在前面的 60 个进了（doc-01 至 doc-60）；doc-61 从没出现在清单里（不进也不检查），doc-62 是重复的不算", !seen.saw61 && !sm.files.some(f => f.name === "doc-61.pdf" || f.name === "doc-62.pdf") && sm.files[0].name === "doc-01.pdf" && sm.files[59].name === "doc-60.pdf", sm.files.map(f => f.name).filter(n => /^doc-(0[1-2]|59|60|61|62)\.pdf$/.test(n)).join(","));
  check("提示「一次最多 60 篇，有 1 篇没有加入」和「有 1 个文件重复，只算了一份」；顶部「60 已加入」", Array.from(seen.toasts).some(t => has(t, "一次最多 60 篇，有 1 篇没有加入")) && Array.from(seen.toasts).some(t => has(t, "有 1 个文件重复，只算了一份")) && kpi === "60", Array.from(seen.toasts).join(" / ") + " | kpi=" + kpi);
  check("进清单的 60 篇都检查完、都「能读出文字」、指纹 60 个各不相同；用时 " + ((Date.now() - t62) / 1000).toFixed(1) + " 秒", sm.checking === 0 && sm.files.every(f => f.status === "能读出文字" && /^[0-9a-f]{64}$/.test(f.sha256)) && new Set(sm.files.map(f => f.sha256)).size === 60, sm.files.filter(f => f.status !== "能读出文字").length + " 篇不是能读出文字");
  await pageM.shot("27-over-60.png");
  const errsM = pageM.errors();
  await browser.closePage(pageM);

  /* ================= L. 控制台 ================= */
  const errs = [...page.errors(), ...errsM];
  check("控制台没有报错、没有警告（" + errs.length + " 条）", errs.length === 0, errs.slice(0, 8).join(" || "));
  return { errors: errs, sweep };
}

/* 把当前页面上能点的都真实点一遍：button、summary、a、select、checkbox、文本框。记录点了没反应的。
   页面点一下会重画，所以每次点之前重新枚举，按「种类 + 第几个」找到当前的那个元素 */
async function sweepAll(page, check) {
  const dead = [];
  const done = [];
  let n = 0;
  const SELECTOR = "#app button:not([disabled]), #app summary, #app a[href], #app select:not([disabled]), #app input[type=checkbox]:not([disabled]), #app input:not([type=checkbox]):not([type=file]):not([disabled]), #readerStrip, #wizardFoot button:not([disabled]), #mockBar button, #mockBar select, #mockBar input";
  const ZONE = "el.closest('#step3') ? '#3' : el.closest('#step2') ? '#2' : el.closest('#step1') ? '#1' : el.closest('#drawer') ? '#d' : el.closest('#reader') ? '#r' : el.closest('#mockBar') ? '#m' : el.closest('#top') ? '#top' : el.closest('#wizardFoot') ? '#foot' : ''";
  /* 没有尺寸的、看不见的（原文栏收起时里面的按钮）、在屏幕左右之外的，不算可点 */
  const SKIP = `(function(el){ var r = el.getBoundingClientRect(); if (r.width < 1 && el.type !== 'file') return true; if (el.type !== 'file' && (getComputedStyle(el).visibility === 'hidden' || r.right <= 0 || r.left >= window.innerWidth)) return true; return false; })`;
  /* 枚举当前页面上可点的元素；给了 k 就给那个元素打上标记，返回它的信息（外面用 "(" + ENUM + ")(k)" 调用，所以结尾不能带 ()） */
  const ENUM = `(function(k){
    var seen = {}, found = null;
    Array.from(document.querySelectorAll(${JSON.stringify(SELECTOR)})).forEach(function(el){
      if (${SKIP}(el)) return;
      var key = (el.dataset.act || el.dataset.bind || el.tagName.toLowerCase()) + (${ZONE});
      seen[key] = (seen[key] || 0) + 1;
      var id = key + '@' + seen[key];
      if (k !== undefined && id === k) { el.setAttribute('data-sweep-now', '1'); found = { id: id, text: (el.textContent || el.value || '').trim().slice(0, 14) }; }
    });
    return k === undefined ? Object.values(seen).length : found; })`;
  const LIST = `(function(){
    var seen = {}, out = [];
    Array.from(document.querySelectorAll(${JSON.stringify(SELECTOR)})).forEach(function(el){
      if (${SKIP}(el)) return;
      var key = (el.dataset.act || el.dataset.bind || el.tagName.toLowerCase()) + (${ZONE});
      seen[key] = (seen[key] || 0) + 1; if (seen[key] > 2) return;
      out.push(key + '@' + seen[key] + ' ' + (el.textContent || el.value || '').trim().slice(0, 14));
    });
    return out; })()`;
  const sig = () => page.eval("JSON.stringify({ len: document.body.innerHTML.length, toasts: document.querySelectorAll('#toasts .toast').length, st: window.fgm.getState(), modal: document.getElementById('modal').classList.contains('on'), drawer: document.getElementById('drawer').classList.contains('on'), max: document.getElementById('readerMax').classList.contains('on'), reader: document.getElementById('reader').classList.contains('open') })");
  /* 每点一个以前先把页面恢复原样：关掉弹层、抽屉、放大、原文栏，回到这一屏；
     上一轮点掉的勾选框重新勾上（不勾回来的话「开始分析」会变成不可点，枚举时在、点时找不到）；
     「模拟存储空间不够」去掉（勾着的话后面的动作都存不进去） */
  const cleanup = async step => {
    await page.eval("(function(){ document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'})); document.getElementById('drawer').classList.remove('on'); if (document.getElementById('reader').classList.contains('open')) document.getElementById('readerClose').click(); if (window.fgm.getState().step !== " + step + ") document.querySelector('#stepper li[data-n=\"" + step + "\"]').click(); return 1; })()");
    /* 原文栏真的收起了再往下（它展开、收起有 0.2 秒的过渡） */
    await page.waitFor("window.fgm.getState().readerOpen === false", 3000, 100);
    for (let i = 0; i < 70; i++) {
      const n = await page.eval("(function(){ var m = document.getElementById('mockStorage'); if (m.checked) { m.click(); return 1; } var c = document.querySelector('#step2 input[data-bind=\"chk\"]:not(:checked)'); if (!c) return 0; c.click(); return 1; })()");
      if (!n) break;
      await page.wait(80);
    }
  };
  for (const step of [1, 2, 3]) {
    await page.eval("document.querySelector('#stepper li[data-n=\"" + step + "\"]').click()");
    await page.wait(300);
    const list = await page.eval(LIST);
    for (const item of list) {
      const k = item.split(" ")[0];
      await cleanup(step);
      await page.wait(250);
      const before = await sig();
      page.takeFileChoosers();
      const found = await page.eval("(" + ENUM + ")(" + JSON.stringify(k) + ")");
      if (!found) { dead.push("第 " + step + " 屏 " + item + "（枚举时在，点的时候找不到）"); continue; }
      let clicked = false;
      try { clicked = await page.click('[data-sweep-now]'); } catch (e) { clicked = false; }
      await page.eval("document.querySelectorAll('[data-sweep-now]').forEach(function(e){ e.removeAttribute('data-sweep-now'); })");
      if (clicked === "disabled") continue;
      /* 点完以后 1 秒内每 50 毫秒看一次页面有没有变（有的动作先变一下再变回来，例如「正在测试…」） */
      let changed = !clicked;
      for (let i = 0; i < 20 && !changed; i++) { await page.wait(50); if ((await sig()) !== before) changed = true; }
      const chooser = page.takeFileChoosers().length;
      /* 文本框：点进去获得焦点也算有反应 */
      const focused = await page.eval("!!(document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.closest('#app, #mockBar'))");
      n++;
      done.push("第 " + step + " 屏 " + item);
      if (!changed && !chooser && !focused) dead.push("第 " + step + " 屏 " + item);
    }
    await cleanup(step);
  }
  return { n, dead, done };
}
