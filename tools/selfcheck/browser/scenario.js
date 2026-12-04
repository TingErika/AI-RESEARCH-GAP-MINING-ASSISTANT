/* 浏览器自测的场景（v0.14，第 7 步，同步 step7-v0.3）：像使用者一样从「设置」走到「上传」，把 04 的 P4、P14、P27、P30、P31、ER26、ER42、ER43 各走一遍，
   外加测试报告第 4 节 4 条轻微缺陷的回归（E2 崩溃后马上重开、G 里点勾选框、J 里的页面文字、M 一次选 62 个）。
   J 段（v0.4，第 3 步第二段）走到第 3 步「处理」：正常出卡片、查看原文、处理中改 Key 被锁、停止和继续、停止后改 Key 的确认、
   刷新回来接着做、处理新增的 N 篇、失败和四种出错的文案、重试成功、不带它继续、需识别的篇「等待」加原因、Key 无效自动停下、
   限流和网络断开时顶部的说明、自动降并发，每种模拟场景至少触发一次。
   K 段（v0.5，第 2 步「接真厂商」，2026-12-02）普通模式：DeepSeek 可选并默认选中、文字模型可以选、单价表和时段表、「还没有 Key？」的
   DeepSeek 链接和预计花费、没有 Key 时「测试连接」不可点；这一段把页面的 fetch 换成假函数，不发真实网络请求。A 段的说明文字跟着改了。
   N 段（v0.8，第 4 步「归类、缺口、选题」，2026-12-03）测试模式：从第 3 步处理完走到第 6 步出选题——归类确认、每条缺口 2 篇以上支撑、选题数量和 7 项、
   F-03 回归在 finished 刚出现时记录 DOM disabled 和事件计数，只 jsClick 一次进入确认，不用 clickUntil 重试。
   查看原文（文件、页码和标亮都核对）、改了归类只重算后半段、疑似同一版本的标记、上传屏只能查看、各种出错场景各一次、「AI 生成」标识；
   生成中和重算中的按钮都取真实中间状态，不用恒真断言；另走一遍低证据提示和不相关文献恢复。
   O 段（v0.9）：N17 扫描件与 N06/A9 文字文献真实经 pdf.js 逐页画 PNG、模拟 vision 识别，核停继续/刷新去重/识别原文不标亮并走到候选选题；
   另走空白+单页失败、整篇失败重试和存储不足。所有模型响应都是模拟，普通模式 fetch 仍为 0。
   P 段（v0.11）：真实下载 Word/Markdown 并读字节；报告/题录预览、失败重试、原生离开确认、重算 dirty、连续证据导航；AC64 双编号。
   run.js 调用 run(page, env)；env = { url, samples, fixtures, check, browser }。 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipStore } from "../../../web/app/core/docx.js";
import { runStep7 } from "./step7.js";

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

/* savePending 只表示 300ms 防抖定时器已发出，不代表异步事务已提交；第二个窗口必须读真实会话。 */
async function waitSessionFiles(page, count, ms = 10000) {
  return page.waitFor("(async function(){ var db=await new Promise(function(res,rej){var q=indexedDB.open('fgm.v1');q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}}); var row=await new Promise(function(res,rej){var q=db.transaction('state').objectStore('state').get('session');q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}}); var n=(row&&row.v&&row.v.files||[]).length; db.close(); return n === " + count + "; })()", ms, 100);
}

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
  return { bad, hints, directExport: has(frame, '直接去导出') && has(frame, '本屏可直接导出') };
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
async function checkFileUntil(page, id, value) {
  for (let i = 0; i < 3; i++) {
    await page.check('tr[data-file="' + id + '"] input[type=checkbox]', value);
    if (await page.waitFor("window.fgm.getState().files.some(function(f){ return f.id === " + JSON.stringify(id) + " && f.checked === " + value + "; })", 3000, 50)) return true;
  }
  return false;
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
  await page.eval("window.__watchTopHistory=[]; window.__watchTopObserver = new MutationObserver(function(){ var t=(document.getElementById('topMsg')||{}).textContent||''; if(t && window.__watchTopHistory[window.__watchTopHistory.length-1]!==t) window.__watchTopHistory.push(t); }); window.__watchTopObserver.observe(document.getElementById('topMsg'),{childList:true,subtree:true,characterData:true}); 1");
  const t0 = Date.now();
  try {
    for (;;) {
      const r = await RUN(page);
      if (r.banner) seen.add(r.banner);
      const observed = await page.eval("window.__watchTopHistory || []");
      const t = await page.eval("(document.getElementById('topMsg') || {}).textContent || ''");
      for (const text of observed) if (text) seen.add("顶部：" + text.slice(0, 80));
      if (t) seen.add("顶部：" + t.slice(0, 80));
      if (until(r) || Date.now() - t0 > ms) return { r, seen: Array.from(seen) };
      await page.wait(100);
    }
  } finally { await page.eval("window.__watchTopObserver?.disconnect(); 1"); }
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
  check("预计费用和预计用时按实际页数给出范围；模拟金额明确写测试用假单价", has(estText, "预计费用") && /约 \d+(\.\d+)? 至 \d+(\.\d+)? 元/.test(estText) && has(estText, "分钟") && has(estText, "测试用假单价") && has(estText, "不会真实扣费"), estText.slice(0, 220));
  check("有全文的 2 篇（能读出文字 + 带密码不算）：只有 1 篇可用，所以「开始分析」不可点，写「至少要有 2 篇有全文的文献才能找缺口」", (await page.eval("document.querySelector('[data-act=\"start\"]').disabled")) && has(await text(page, "#step2"), "至少要有 2 篇有全文的文献才能找缺口"));
  await page.clips("08-upload-boundaries", 1400);

  /* 重试：带密码的给密码 */
  await page.click('tr[data-file="' + enc.id + '"] [data-act="retryOpen"]');
  check("点带密码那一篇的「重试」：弹出让填密码", await page.eval("document.getElementById('modal').classList.contains('on') && !!document.getElementById('retryPw')"));
  await page.type("#retryPw", "test");
  await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '重试'; }).click()");
  const passwordOk = await page.waitFor("window.fgm.getState().files.find(function(f){ return f.name === 'encrypted.pdf'; }).status === '能读出文字'", 20000);
  check("给对密码后这一篇能读出文字", passwordOk);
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
  /* parseOne 先把 checking 置 false，保存该篇后才 changed/render；等最终 DOM 也收到完成状态，不能只读状态就截图。 */
  await page.waitFor("window.fgm.getState().checking === 0 && window.fgm.getEstimate().ok && !document.getElementById('step2').textContent.includes('这些文献还没有取得实际页数')", 30000, 100);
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
  const uploadTextParts = { reason: has(step2, "9 篇读不出文字，标为「需识别」"), why: has(step2, "每一页都是图片，或者读出来的文字是乱码"), pages: has(step2, "共 168 页"), extra: has(step2, "预计多约"), timeCompare: has(step2, "总预计用时由约"), cost: /约 \d+(\.\d+)? 至 \d+(\.\d+)? 元/.test(step2), image: has(step2, "图片输入"), analysis: has(step2, "归类、合并、找缺口、出选题"), mockPrice: has(step2, "测试用假单价") };
  check("「需识别」写明原因、168 页及多花费用/时间；总估算含五类分项和假单价说明", Object.values(uploadTextParts).every(Boolean), JSON.stringify(uploadTextParts) + " | " + step2.slice(-900));
  const est58 = await page.eval("window.fgm.getEstimate()");
  const unchecked58 = [];
  for (const f of s.files.filter(f => f.status === "需识别")) unchecked58.push(await checkFileUntil(page, f.id, false));
  const estNoOcr = await page.eval("window.fgm.getEstimate()");
  check("真实点击取消勾选 9 篇扫描件：预计费用和时间都变小；重新勾选后恢复", est58.ok && estNoOcr.ok && unchecked58.every(Boolean) && estNoOcr.counts.ocrPages === 1 && estNoOcr.cost.high < est58.cost.high && estNoOcr.minutes.high < est58.minutes.high, JSON.stringify({ before: [est58.cost, est58.minutes], after: [estNoOcr.cost, estNoOcr.minutes] }));
  const rechecked58 = [];
  for (const f of s.files.filter(f => f.status === "需识别")) rechecked58.push(await checkFileUntil(page, f.id, true));
  check("9 篇扫描件重新勾选后，勾选状态和估算恢复到原值", rechecked58.every(Boolean) && (await page.eval("window.fgm.getEstimate()")).counts.ocrPages === est58.counts.ocrPages, JSON.stringify(rechecked58));
  s = await st(page);
  check("「开始分析」可以点", !(await page.eval("document.querySelector('[data-act=\"start\"]').disabled")));
  const clips = await page.clips("10-upload-58", 1400);
  check("长页面截图实际生成 " + clips.names.length + " 段（还要逐张看）", clips.full > 0 && clips.names.length === Math.ceil(clips.full / 1400), "页面高 " + clips.full);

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
  const savedTwoG = await waitSessionFiles(page, 2, 15000);
  const pageB = await browser.newPage(URL_MOCK);
  await pageB.waitFor(READY, 20000);
  await pageB.wait(800);
  let sb = await st(pageB);
  const lockB = await pageB.eval("localStorage.getItem('fgm.tab.v1')"), lockA = await page.eval("localStorage.getItem('fgm.tab.v1')");
  check("后开的窗口只能看：顶部提示「已经有一个窗口在用这批文献，请回到原来的窗口」", sb.readOnly === true && has(await text(pageB, "#topMsg"), READONLY), "readOnly=" + sb.readOnly + " files=" + sb.files.length + " 持久化两篇=" + savedTwoG + " 锁(B里看到)=" + lockB + " 锁(A里看到)=" + lockA);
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
  check("第 3 屏有提醒语「处理期间不要关闭页面、不要让电脑休眠」（原句）和真实识别状态；本批没有扫描页时写没有", has(t3, "处理期间不要关闭页面、不要让电脑休眠") && has(t3, "正在识别的篇：没有。") && !has(t3, "这一版还没有识别功能"));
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
  check("第 3 屏长页面截图实际生成 " + clips3.names.length + " 段（还要逐张看）", clips3.full > 0 && clips3.names.length === Math.ceil(clips3.full / 1400), "页面高 " + clips3.full);
  /* 查看原文：已核实的跳到那一页并标亮 */
  await page.click('#step3 [data-act="seeQuote"]');
  check("点卡片上的「查看原文」：原文栏打开、跳到摘录所在页并标亮，说明「黄色标亮的是这句摘录」", await page.waitFor("document.getElementById('reader').classList.contains('open') && window.fgm.getState().reader.highlights > 0 && !!document.querySelector('#pageView canvas')", 30000) && has(await text(page, "#readerNote"), "黄色标亮的是这句摘录"), JSON.stringify((await st(page)).reader));
  await page.wait(400);
  await page.shot("28-step3-see-quote.png");
  await page.click("#readerClose");
  await page.wait(400);
  await clickUntil(page, "#btnNext", "window.fgm.getState().step === 4", 2, 3000);
  await page.waitFor("window.fgm.getState().step === 4 && window.fgm.getAnalysis().grouping.status === 'done'", 60000, 150);
  await page.wait(300);
  s = await st(page);
  /* v0.6（第 4 步）：第 4 屏不再是占位，是「确认」屏（按主题分组的文献）；还没有确认，所以「下一步」不可点 */
  check("点「下一步」进第 4 屏「确认」（第 4 屏已做出来：按主题分组的文献）；还没确认，「下一步」不可点", s.step === 4 && s.maxStep === 4 && has(await text(page, "#step4"), "分组的文献") && has(await text(page, "#step4"), "主题") && s.foot[2] === false && has(s.foot[3], "还差"), (await text(page, "#step4")).slice(0, 60));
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
  check("需识别的 N17 现在真实渲染并模拟识别 24 页后出卡片；不影响其它 5 篇的失败处理", fN17.proc === "done" && fN17.ocrProgress.recognized === 24 && fN17.ocrProgress.failed === 0 && r4.done === 1 && r4.ocrWaiting === 0 && r4.failed === 5 && has(cN17, "已核实（识别文字）") && has(cN17, "模拟"), cN17.slice(0, 100) + " | done " + r4.done + " failed " + r4.failed);
  check("限流时页面顶部说明「厂商限制了调用次数，正在自动等待」（ER10），网络断开时「网络断开，网络恢复后自动接着处理」（ER11），并且自动降了并发（现在 " + r4.concurrency + "）", w4.seen.some(t => has(t, "厂商限制了调用次数，正在自动等待")) && w4.seen.some(t => has(t, "网络断开，网络恢复后自动接着处理")) && r4.concurrency < 3, w4.seen.join(" || "));
  check("还有没重试过的失败篇：「下一步」不可点，旁边写「还差：5 篇失败了，点「重试」，或者「不带它继续」」", s.foot[2] === false && has(s.foot[3], "还差：5 篇失败"), s.foot[3]);
  await page.shot("35-step3-failures.png");
  const clips4 = await page.clips("36-step3-failures", 1400);
  check("出错篇目的长页面截图实际生成 " + clips4.names.length + " 段（还要逐张看）", clips4.full > 0 && clips4.names.length === Math.ceil(clips4.full / 1400), "页面高 " + clips4.full);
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
  check("场景批量的长页面截图实际生成 " + clips6.names.length + " 段（还要逐张看）", clips6.full > 0 && clips6.names.length === Math.ceil(clips6.full / 1400), "页面高 " + clips6.full);

  /* ================= O. 第 5 步：真实 pdf.js 渲染 + 模拟逐页 OCR，直到候选选题（TB201 至 TB205） ================= */
  {
    check("O 段：清空并重来、测试连接、回到上传", await resetToStep2(page));
    await setMock(page, { file: "N17:rate_limit", global: "", delay: "150" });
    const filesO = await upload(page, samples, ["N17", "N06", "A9"]);
    const estO = await page.eval("window.fgm.getEstimate()");
    check("OCR 小样本：N17 24 页整篇识别，N06/A9 为文字页；上传估算使用实际 43 页和 24 个识别页", filesO.length === 3 && estO.ok && estO.counts.pages === 43 && estO.counts.ocrPages === 24 && estO.mock, JSON.stringify(estO.counts));
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
    const sawOcr = await waitRun(page, "r.items.some(function(i){ return /^N17[^0-9]/.test(i.name) && i.proc === 'ocr' && i.ocrProgress && i.ocrProgress.settled >= 1; })", 30000);
    const rendersO = await page.eval("window.fgm.ocrStats()");
    check("N17 显示真实「识别中」和页级进度；pdf.js 已实际画出清晰 PNG（不是本地冒充文字识别）", sawOcr && rendersO.length >= 1 && rendersO.every(r => r.width >= 1000 && r.height >= 1000 && r.bytes > 10000) && has(await text(page, "#ocrLine"), "N17") && /已处理 \d+ \/ 24 页/.test(await text(page, "#ocrLine")), JSON.stringify(rendersO.slice(0, 2)) + " | " + await text(page, "#ocrLine"));
    await page.shot("54-ocr-running.png");
    const beforeStopO = itemOf(await RUN(page), "N17");
    await clickUntil(page, '[data-act="stop"]', "window.fgm.getRun().status === 'stopped'", 2, 5000);
    await waitRun(page, "r.status === 'stopped' && r.inflight === 0", 20000);
    const stoppedO1 = (await RUN(page)).requests;
    await page.wait(900);
    const stoppedO2 = (await RUN(page)).requests;
    const stoppedPagesO = itemOf(await RUN(page), "N17").ocrProgress.settled;
    check("OCR 停止后不再发新请求，已识别页保留；继续后从缺失页接着做", stoppedO1 === stoppedO2 && stoppedPagesO >= 1 && stoppedPagesO < 24, "requests " + stoppedO1 + " → " + stoppedO2 + "；pages " + stoppedPagesO);
    await clickUntil(page, '[data-act="resume"]', "['running','finished'].includes(window.fgm.getRun().status)", 2, 5000);
    await waitRun(page, "r.status === 'finished' || ((((r.items.find(function(i){ return /^N17[^0-9]/.test(i.name); }) || {}).ocrProgress || {}).settled || 0) >= Math.min(24, " + (stoppedPagesO + 2) + "))", 30000);
    await waitSaved(page);
    const beforeReloadO = itemOf(await RUN(page), "N17");
    const successAttemptsO = Object.fromEntries(Object.entries(beforeReloadO.ocr.pages).filter(([, r]) => ["done", "blank"].includes(r.status)).map(([n, r]) => [n, r.attempts]));
    await page.reload(800);
    await page.waitFor(READY, 20000);
    await page.wait(500);
    await setMock(page, { file: "N17:rate_limit", global: "", delay: "50" });
    check("OCR 处理到一半刷新：自动接着做，已保存页和文字仍在", (await toasts(page)).some(t => has(t, "接着处理没做完")) && !!itemOf(await RUN(page), "N17").ocr && itemOf(await RUN(page), "N17").ocrProgress.settled >= Object.keys(successAttemptsO).length, (await toasts(page)).join(" / "));
    await waitRun(page, "r.status === 'finished'", 120000);
    await page.wait(300);
    const doneRunO = await RUN(page), doneO = itemOf(doneRunO, "N17");
    const noRepeatO = Object.entries(successAttemptsO).every(([n, a]) => doneO.ocr.pages[n].attempts === a);
    check("OCR 刷新恢复不重复已成功页；N17 24 页与 N06/A9 都完成，识别摘录为「已核实（识别文字）」", doneRunO.done === 3 && doneRunO.failed === 0 && doneO.proc === "done" && doneO.ocrProgress.recognized === 24 && noRepeatO && doneRunO.cards[doneO.id].items.every(x => x.status === "已核实（识别文字）"), "done " + doneRunO.done + "；noRepeat=" + noRepeatO + "；OCR " + JSON.stringify(doneO.ocrProgress));
    await page.shot("55-ocr-restored.png");
    await clickUntil(page, '#card-' + doneO.id + ' [data-act="seeQuote"]', "document.getElementById('reader').classList.contains('open') && window.fgm.getState().reader.fileId === '" + doneO.id + "' && !!document.querySelector('#pageView canvas')", 2, 10000);
    const readerO = (await st(page)).reader;
    check("识别页「查看原文」：跳到对应 PDF 页但不标亮，提示识别可能有错", readerO.highlights === 0 && readerO.verified === true && has(await text(page, "#readerNote"), "识别可能有错，请对照原图"), JSON.stringify(readerO));
    await page.shotRect("#reader", "56-ocr-reader.png");
    await page.click("#readerClose");
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 4", 2, 5000);
    await page.waitFor("window.fgm.getAnalysis().grouping.status === 'done'", 60000, 150);
    const groupedO = await page.eval("window.fgm.getAnalysis()");
    check("含扫描件的小样本进入确认：三篇都纳入，主题名称/代表文献/结论和页码齐全", groupedO.included.length === 3 && groupedO.topics.length >= 1 && groupedO.topics.every(t => t.reps.length <= 3 && t.conclusions <= 3) && has(await text(page, "#step4"), "N17"), JSON.stringify(groupedO.topics));
    await clickUntil(page, '[data-act="analysisConfirm"]', "window.fgm.getState().step === 5", 2, 5000);
    await page.waitFor("window.fgm.getAnalysis().phase === 'done'", 60000, 150);
    await page.wait(300);
    const gapsO = await page.eval("window.fgm.getAnalysis()"), step5O = await text(page, "#step5");
    check("扫描件证据进入主题概览、对比表和缺口；识别来源标识保留到第 5 屏", gapsO.gaps.length >= 1 && has(step5O, "主题概览") && has(step5O, "对比表") && has(step5O, "已核实（识别文字）") && (await page.eval("document.querySelectorAll('#step5 details.tb').length")) >= 1, "gaps " + gapsO.gaps.length);
    await page.shot("57-ocr-step5.png");
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 6", 2, 5000);
    const topicsO = await page.eval("window.fgm.getAnalysis()");
    check("真实点击走完含扫描件的小样本直到候选选题", topicsO.phase === "done" && topicsO.topicList.length >= 1 && has(await text(page, "#step6"), "候选选题"), "候选 " + topicsO.topicList.length);
    await page.shot("58-ocr-step6.png");

    /* 空白 + 单页失败：整篇可用页和失败率仍合格，所以出卡片；只重试失败页 */
    await resetToStep2(page);
    await setMock(page, { file: "", global: "ocr-mixed", delay: "0" });
    await upload(page, samples, ["N17", "N06"]);
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 2, 5000);
    await waitRun(page, "r.status === 'finished'", 120000);
    await page.wait(300);
    const mixedRun = await RUN(page), mixed = itemOf(mixedRun, "N17");
    check("模拟 OCR 空白和单页失败：第 2 页写「本页无文字」，第 3 页单独列失败，其余页保留并出卡片", mixed.proc === "done" && mixed.ocr.pages[2].text === "本页无文字" && mixed.ocr.pages[3].status === "failed" && mixed.ocrProgress.recognized === 22 && has(await cardOf(page, "N17"), "本页无文字") && (await page.eval("!!document.querySelector('#card-" + mixed.id + " [data-act=\"retryOcrPage\"][data-page=\"3\"]')")), JSON.stringify(mixed.ocrProgress));
    await page.shot("59-ocr-mixed.png");
    const blankAttempts = mixed.ocr.pages[2].attempts, rendersBlank = (await page.eval("window.fgm.ocrStats()")).filter(r => r.page === 2).length;
    await setMock(page, { global: "" });
    await clickUntil(page, '#card-' + mixed.id + ' [data-act="retryOcrPage"][data-page="3"]', "window.fgm.getRun().items.find(function(i){ return i.id === '" + mixed.id + "'; }).ocr.pages[3].status === 'done'", 2, 10000);
    await waitRun(page, "r.status === 'finished'", 30000);
    const mixedRetried = itemOf(await RUN(page), "N17");
    check("点「重试这一页」只补第 3 页；空白页和成功页没有重新渲染或请求", mixedRetried.ocr.pages[2].attempts === blankAttempts && mixedRetried.ocr.pages[3].status === "done" && (await page.eval("window.fgm.ocrStats()")).filter(r => r.page === 2).length === rendersBlank, "page2 attempts " + blankAttempts);

    /* 整篇阈值失败：前 5 页失败，第 6 页起仍保留；整篇重试不重复这些成功页 */
    await resetToStep2(page);
    await setMock(page, { file: "", global: "ocr-whole-fail", delay: "0" });
    await upload(page, samples, ["N17", "N06"]);
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 2, 5000);
    await waitRun(page, "r.status === 'finished'", 120000);
    await page.wait(300);
    const wholeRun = await RUN(page), whole = itemOf(wholeRun, "N17");
    check("模拟整篇失败：24 页中 5 页失败 >20%，整篇标失败并写阈值，N06 不受影响", whole.proc === "fail" && whole.fail.kind === "ocr_failed" && whole.ocrProgress.failed === 5 && has(await cardOf(page, "N17"), "超过 20%") && itemOf(wholeRun, "N06").proc === "done", JSON.stringify(whole.ocrProgress));
    await page.shot("60-ocr-whole-failed.png");
    await setMock(page, { global: "" });
    await clickUntil(page, '#step3 [data-act="retry"][data-id="' + whole.id + '"]', "window.fgm.getRun().items.find(function(i){ return i.id === '" + whole.id + "'; }).proc === 'done'", 2, 10000);
    await waitRun(page, "r.status === 'finished'", 30000);
    /* 读取重试后的当前运行快照，逐页核对原成功页的 attempts。 */
    const wholeRetried = itemOf(await RUN(page), "N17");
    check("整篇重试后的实际页状态：19 个原成功页未重复，24 页最终都有识别文字", wholeRetried.proc === "done" && Array.from({ length: 19 }, (_, i) => i + 6).every(n => wholeRetried.ocr.pages[n].attempts === 1) && wholeRetried.ocrProgress.recognized === 24, JSON.stringify(wholeRetried.ocrProgress));

    /* 单页超时：模拟 180 秒规则由网址缩成 1 秒，自动三次重试后只失败这一页 */
    await resetToStep2(page);
    await setMock(page, { file: "N17:ocr-timeout", global: "", delay: "0" });
    await upload(page, samples, ["N17", "N06"]);
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 2, 5000);
    await waitRun(page, "r.status === 'finished'", 120000);
    const timeoutItem = itemOf(await RUN(page), "N17");
    check("模拟 OCR 单页超时：自动重新请求 3 次后第 2 页标 timeout，其余 23 页和 N06 照常", timeoutItem.proc === "done" && timeoutItem.ocr.pages[2].attempts === 4 && timeoutItem.ocr.pages[2].fail.kind === "timeout" && timeoutItem.ocrProgress.recognized === 23, JSON.stringify(timeoutItem.ocr.pages[2]));
    await page.shot("61-ocr-timeout.png");

    /* 识别中存储不足：页面原有提示必须出现，停止保存不丢已保存结果 */
    await resetToStep2(page);
    await setMock(page, { file: "", global: "", delay: "200" });
    await upload(page, samples, ["N17", "N06"]);
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 2, 5000);
    await waitRun(page, "r.items.some(function(i){ return /^N17[^0-9]/.test(i.name) && i.ocrProgress && i.ocrProgress.settled >= 1; })", 30000);
    await page.check("#mockStorage", true);
    check("OCR 中模拟存储空间不够：出现既有顶部提示，不再声称新页已经保存", await page.waitFor("window.fgm.getState().storageFull === true", 30000) && has(await text(page, "#topMsg"), STORAGE), await text(page, "#topMsg"));
    await page.shot("62-ocr-storage-full.png");
    await page.check("#mockStorage", false);
  }

  /* ---- 通用占位模板在第 4 至 7 号标题下的文字（实际第 4 至 6 屏已接真界面）；页面文字里没有「开发步」；来回走 ---- */
  const phAll = await page.eval("(async function(){ var m = await import('/app/ui/placeholder.js'); return [4,5,6,7].map(function(n){ return m.renderPlaceholder({ S: { started: true, files: [] } }, n); }); })()");
  check("通用占位模板在 4 个标题下都写「这一步还没有做」，没有「开发步」这类字（不冒充实际第 4 至 6 屏）", phAll.length === 4 && phAll.every(t => has(t, "这一步还没有做") && !has(t, "开发步")), phAll.map(t => t.replace(/<[^>]+>/g, "").slice(0, 36)).join(" | "));
  const srcScan = devWordsInSources();
  check("frame.js、placeholder.js 去掉注释以后没有「开发步」；旧占位提示只保留第 4/5 屏两条，新第 6/7 屏有真实直接导出文案", srcScan.bad.length === 0 && srcScan.hints.length === 2 && srcScan.hints.every(h => /^还差/.test(h)) && srcScan.directExport, JSON.stringify(srcScan));
  check("第 5 至 7 步在步骤条上还不能点", await page.eval("document.querySelector('#stepper li[data-n=\"5\"]').classList.contains('done') === false && document.querySelector('#stepper li[data-n=\"7\"]').classList.contains('cur') === false"));
  await clickUntil(page, '#stepper li[data-n="2"]', "window.fgm.getState().step === 2", 2, 3000);
  check("能从第 3 屏回到第 2 屏；页脚变成「回到处理」", (await st(page)).step === 2 && (await text(page, "#btnNext")) === "回到处理");
  await clickUntil(page, "#btnNext", "window.fgm.getState().step === 3", 2, 3000);
  check("「回到处理」回到第 3 屏", (await st(page)).step === 3);
  const sweep = await sweepAll(page, check);
  check("每一屏的按钮、输入框都真实点过一遍，没反应的有 " + sweep.dead.length + " 个", sweep.dead.length === 0, sweep.dead.join("；") || ("共点了 " + sweep.n + " 个"));

  /* ================= N. 第 4 步「归类、缺口、选题」（04 的 4.5 至 4.7、TB112 至 TB114、TB116、TB119；P12、P13、P15、P16、P17、P18、P19、P25、P32、ER42、ER49）================= */
  /* 从第 3 步处理完走到第 6 步出选题：归类确认、每条缺口 2 篇以上支撑、选题数量和各项、查看原文、改了归类只重算后半段、疑似同一版本的标记、出错场景各一次、AI 生成标识。
     用 5 篇样本；N17 的识别主线在 O 段单独核，本段开始前取消勾选它，保持同版本研究的既有构造：A3、N06 中文，W01、W02 是同一研究的两个版本 */
  {
    const okN = await resetToStep2(page);
    check("第 4 步：清空并重来、测试连接、回到第 2 步", okN);
    const filesN = await upload(page, samples, ["N17", "A3", "N06", "W01", "W02"]);
    check("第 4 步：加了 5 篇样本（N17 需识别，A3、N06 中文，W01、W02 同一研究的两个版本）", filesN.length === 5, filesN.map(f => f.name.slice(0, 3) + ":" + f.status).join(" "));
    await checkFileUntil(page, filesN.find(f => /^N17/.test(f.name)).id, false);
    await setMock(page, { file: "", global: "", delay: "0" });
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
    const wN = await watchRun(page, r => r.status === "finished" || r.status === "stopped", 150000);
    await page.wait(300);
    const rN = wN.r;
    const readyN = rN.status === "finished" && rN.done === 4 && !itemOf(rN, "N17");
    const readyInfo = "status " + rN.status + " done " + rN.done + " failed " + rN.failed + " total " + rN.total + " items " + (rN.items || []).map(i => i.name.slice(0, 3) + ":" + i.procText).join(",") + " step " + (await st(page)).step + " toasts " + JSON.stringify(await toasts(page)) + " mock " + JSON.stringify(await page.eval("window.fgm.mock.scenarios"));
    check("第 4 步：处理结束，4 篇出了卡片；N17 已在本段明确取消勾选，由 O 段核识别主线", readyN, readyInfo);
    if (!readyN) throw new Error("N 段前置条件失败，停止后续连锁检查：" + readyInfo);
    /* 处理一结束就自动归类 */
    const grouped = await page.waitFor("window.fgm.getAnalysis().grouping.status === 'done'", 60000, 150);
    if (!grouped) throw new Error("N 段前置条件失败：自动归类没有结束");
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 4", 2, 5000);
    await page.wait(300);
    const aN = await page.eval("window.fgm.getAnalysis()");
    check("第 4 步：处理完自动归类；进了「确认」屏，主题按模型分的（不少于 1 个）、每篇只归 1 个主题、代表文献不超过 3 篇", grouped && aN.grouping.status === "done" && aN.topics.length >= 1 && aN.topics.every(t => t.reps.length <= 3 && t.name.length <= 15) && new Set(aN.topics.flatMap(t => t.docs)).size === aN.topics.flatMap(t => t.docs).length, JSON.stringify(aN.topics.map(t => [t.name, t.count, t.docs.map(d => d.slice(0, 3))])) + " requests " + JSON.stringify(aN.requestsByPhase));
    const s4 = await text(page, "#step4");
    check("第 4 步：确认屏的文字：三件事都可以不改、每一项都有默认值；每行有纳入勾选、主题下拉、要点卡片入口；「我的研究方向（选填）」带说明和示例（AC34、AC62）", has(s4, "三件事都可以不改，每一项都有默认值") && has(s4, "我的研究方向（选填）") && has(await page.eval("document.getElementById('directionIn').placeholder"), "选填。写你大概想做的方向，例如：某一项技术在国内某个行业里的效果") && has(s4, "不填也能往下走") && (await page.eval("document.querySelectorAll('#step4 [data-bind=\"analysisExclude\"]:checked').length")) === 4 && (await page.eval("document.querySelectorAll('#step4 select[data-bind=\"analysisMove\"]').length")) === 4 && has(s4, "新建主题…") && (await page.eval("document.querySelectorAll('#step4 details.card-pop').length")) === 4, "");
    check("第 4 步：默认全部纳入；「确认，生成缺口」可点，纳入不到 5 篇时提示「文献很少」（P31）", aN.included.length === 4 && aN.excluded.length === 0 && aN.canConfirm.ok === true && has(aN.canConfirm.reason, "文献很少") && !(await page.eval("document.querySelector('[data-act=\"analysisConfirm\"]').disabled")), JSON.stringify(aN.canConfirm));
    check("第 4 步：疑似同一研究的不同版本：W01 与 W02 并排提示，写明只算 1 篇（TB119、AC58）", aN.versions.length === 1 && aN.versions[0].some(n => n.startsWith("W01")) && aN.versions[0].some(n => n.startsWith("W02")) && has(s4, "疑似同一研究的不同版本") && has(s4, "只算 1 篇") && has(s4, "看另一篇"), JSON.stringify(aN.versions));
    check("第 4 步：主题名称和主要结论的概括带「AI 生成」标识；主要结论带文献编号、原文摘录、页码和「查看原文」（P16、P48）", (await page.eval("document.querySelectorAll('#step4 .ai-tag').length")) >= 2 && has(s4, "主要结论") && has(s4, "查看原文") && /第 \d+ 页/.test(s4), "ai-tag " + (await page.eval("document.querySelectorAll('#step4 .ai-tag').length")));
    check("第 4 步：页脚「下一步」不可点，写「还差：还没有确认纳入分析的文献」；第 5、6 步在步骤条上还不能点", (await st(page)).foot[2] === false && has((await st(page)).foot[3], "还差：还没有确认纳入分析的文献") && (await page.eval("document.querySelector('#stepper li[data-n=\"5\"]').classList.contains('done') === false")));
    await page.shot("41-step4-confirm.png");
    const clips4 = await page.clips("42-step4-confirm", 1400);
    check("第 4 屏的长页面截图实际生成 " + clips4.names.length + " 段（还要逐张看）", clips4.full > 0 && clips4.names.length === Math.ceil(clips4.full / 1400) && clips4.names.every(n => /^42-step4-confirm-\d+\.png$/.test(n)), "页面高 " + clips4.full + "；文件 " + clips4.names.join("、"));

    /* 修改归类：新建主题、移一篇过去（P13、AC59）；填研究方向 */
    await page.eval("document.querySelector('#step4 select[data-bind=\"analysisMove\"]').value = '__new'; document.querySelector('#step4 select[data-bind=\"analysisMove\"]').dispatchEvent(new Event('change', { bubbles: true })); 1");
    await page.waitFor("!!document.getElementById('newTopicName')", 3000, 100);
    await page.type("#newTopicName", "自建主题甲");
    await page.eval("Array.from(document.querySelectorAll('#modalBox [data-mact]')).find(function(b){ return b.textContent === '确定'; }).click()");
    await page.wait(300);
    await page.type("#directionIn", "人工智能在制造业的效果");
    await page.wait(200);
    const aN2 = await page.eval("window.fgm.getAnalysis()");
    const movedN = aN2.topics.some(t => t.name === "自建主题甲" && t.docs.length === 1 && t.userMade) && aN2.direction === "人工智能在制造业的效果";
    check("第 4 步：能新建主题并把文献移过去（主题名「自建主题甲」，1 篇）；研究方向逐字键入后完整存下来了（P13、P19）", movedN, "direction " + aN2.direction + "；topics " + JSON.stringify(aN2.topics.map(t => [t.name, t.count])) + "；errors " + page.errors().join(" || "));
    if (!movedN) throw new Error("N 段前置条件失败：新建主题或研究方向没有生效");
    check("第 4 步：主题名称不能改（页面上没有改名称的输入框）；移走的那篇不再在原来的主题里", !(await page.eval("document.querySelector('#step4 input[data-live=\"topicName\"]')")) && aN2.topics.flatMap(t => t.docs).length === 4 && new Set(aN2.topics.flatMap(t => t.docs)).size === 4);
    /* 新建主题的功能已查；把 A3 移回原主题（新主题变空应消失），再把 N06 移到 W01/W02 所在主题。
       这样缺口同时含同一版本的两篇和另一篇，后面剔除 W01 以后仍有 N06/W02 两篇独立支撑。 */
    const originalTopicN = aN.topics.find(t => t.docs.some(n => n.startsWith("A3"))).id;
    const versionsTopicN = aN.topics.find(t => t.docs.some(n => n.startsWith("W02"))).id;
    await page.eval("(function(){ var s = Array.from(document.querySelectorAll('#step4 select[data-bind=\"analysisMove\"]')).find(function(x){ return /^A3/.test((x.closest('tr').querySelector('.nm-cell') || {}).textContent || ''); }); s.value = " + JSON.stringify(originalTopicN) + "; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await page.wait(250);
    await page.eval("(function(){ var s = Array.from(document.querySelectorAll('#step4 select[data-bind=\"analysisMove\"]')).find(function(x){ return /^N06/.test((x.closest('tr').querySelector('.nm-cell') || {}).textContent || ''); }); s.value = " + JSON.stringify(versionsTopicN) + "; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await page.wait(250);
    const aN2c = await page.eval("window.fgm.getAnalysis()");
    check("第 4 步：移回已有主题后空的新主题消失；N06 与 W01/W02 归到同一主题，四篇仍各只出现一次", !aN2c.topics.some(t => t.name === "自建主题甲") && aN2c.topics.some(t => ["N06", "W01", "W02"].every(code => t.docs.some(n => n.startsWith(code)))) && new Set(aN2c.topics.flatMap(t => t.docs)).size === 4, JSON.stringify(aN2c.topics.map(t => [t.name, t.docs.map(n => n.slice(0, 3))])));

    /* 确认，生成缺口：加了延迟才看得见「正在生成缺口」「正在生成候选选题」 */
    await setMock(page, { delay: "400" });
    await clickUntil(page, '[data-act="analysisConfirm"]', "window.fgm.getState().step === 5", 3, 5000);
    const seenGen = new Set(), seenEta = new Set(), midStates = [];
    for (let i = 0; i < 80; i++) {
      const t5 = await text(page, "#step5");
      if (has(t5, "正在生成缺口")) { seenGen.add("缺口"); if (has(t5, "预计约")) seenEta.add("缺口"); }
      if (has(t5, "正在生成候选选题")) { seenGen.add("选题"); if (has(t5, "预计约")) seenEta.add("选题"); }
      const cur = await st(page), ph = await page.eval("window.fgm.getAnalysis().phase");
      if (ph === "gap" || ph === "topic") midStates.push({ phase: ph, step: cur.step, foot: cur.foot });
      if (ph === "done" || /failed/.test(ph)) break;
      await page.wait(100);
    }
    await page.waitFor("['done','gap-failed','topic-failed'].indexOf(window.fgm.getAnalysis().phase) >= 0", 60000, 150);
    await page.wait(400);
    const aN3 = await page.eval("window.fgm.getAnalysis()");
    const midOk = ["gap", "topic"].every(ph => midStates.some(x => x.phase === ph)) && midStates.every(x => x.step === 5 && x.foot[2] === false);
    check("第 5 步：点了「确认，生成缺口」进入「看缺口」，缺口和候选选题自动连续生成，中间不用操作；两阶段都实际看到提示和预计时间，且中间状态的页脚「下一步」不可点（TB116、P15、AC07）", seenGen.has("缺口") && seenGen.has("选题") && seenEta.has("缺口") && seenEta.has("选题") && midOk && aN3.phase === "done" && aN3.confirmed, Array.from(seenGen).join("+") + " phase " + aN3.phase + "；中间采样 " + JSON.stringify(midStates));
    const s5 = await text(page, "#step5");
    check("第 5 步：缺口清单：每条缺口写明类型（6 类之一）、支撑文献不少于 2 篇、「基于本次 N 篇文献」、支撑篇数，摘录带「已核实」和页码，按支撑从多到少（TB113、AC07、AC38、AC43）", aN3.gaps.length >= 1 && aN3.gaps.every(g => g.supportCount >= 2 && g.N === aN3.N && ["没人研究过的问题", "没研究过的对象或场景", "方法或数据的不足", "结论互相矛盾", "作者明确提出的前进方向", "原因和机制没弄清"].includes(g.type) && g.quotes.length >= 2 && g.quotes.every(q => q.page > 0 && q.quote)) && aN3.gaps.every((g, i) => i === 0 || aN3.gaps[i - 1].supportCount >= g.supportCount) && has(s5, "基于本次 " + aN3.N + " 篇文献") && has(s5, "支撑文献 ") && (await page.eval("document.querySelectorAll('#step5 .gap .vf.y').length")) === aN3.gaps.reduce((n, g) => n + g.quotes.length, 0) && has(s5, "按支撑文献从多到少排"), "gaps " + aN3.gaps.length + " N " + aN3.N + " " + JSON.stringify(aN3.gaps.map(g => [g.type, g.supportCount, g.quotes.length])));
    const dupGapN = aN3.gaps.find(g => g.quotes.some(q => q.key.startsWith("W01")) && g.quotes.some(q => q.key.startsWith("W02")) && g.quotes.some(q => q.key.startsWith("N06")));
    check("第 5 步：实际有一条缺口同时引用 W01、W02 和另一篇；同一研究两个版本只算 1 篇（总 3 篇按 2 篇算）（P12）", !!dupGapN && new Set(dupGapN.docs).size === 3 && dupGapN.supportCount === 2 && dupGapN.dupGroups.length === 1, JSON.stringify(aN3.gaps.map(g => [g.docs, g.supportCount, g.dupGroups])));
    check("第 5 步：主题概览：每个主题的名称、篇数、代表文献（不超过 3 篇）、主要结论带出处；对比表四列（研究问题、数据或材料、方法、主要结论）带页码和「查看原文」；主题概览区域有「AI 生成」标识（P16、AC60）", has(s5, "主题概览") && has(s5, "代表文献：") && has(s5, "对比表") && has(s5, "研究问题") && has(s5, "数据或材料") && has(s5, "方法") && has(s5, "主要结论") && (await page.eval("document.querySelectorAll('#step5 details.tb').length")) >= 1 && (await page.eval("document.querySelectorAll('#step5 .ai-tag').length")) >= 2, "");
    check("第 5 步：生成完「下一步」才可点，写「候选选题已生成，可以进入下一步」；这两步的实际用量显示出来", (await st(page)).foot[2] === true && has((await st(page)).foot[3], "候选选题已生成") && has(s5, "这两步的实际用量") && aN3.usage.requests >= 3, JSON.stringify(aN3.usage));
    await page.shot("43-step5-gaps.png");
    const clips5 = await page.clips("44-step5-gaps", 1400);
    check("第 5 屏的长页面截图实际生成 " + clips5.names.length + " 段（还要逐张看）", clips5.full > 0 && clips5.names.length === Math.ceil(clips5.full / 1400) && clips5.names.every(n => /^44-step5-gaps-\d+\.png$/.test(n)), "页面高 " + clips5.full + "；文件 " + clips5.names.join("、"));

    const themeIds = await page.eval("Array.from(document.querySelectorAll('#themeFilter option')).slice(1).map(function(o){ return o.value; })");
    const themeResults = [];
    for (const id of themeIds.slice(0, 2)) {
      await page.setSelect("#themeFilter", id); await page.wait(250);
      const expected = (await page.eval("window.fgm.getAnalysis()")).topics.find(t => t.id === id);
      themeResults.push(await page.eval("document.getElementById('drawer').classList.contains('on') && document.querySelectorAll('#drawerBody tbody tr').length === " + expected.count));
      await page.click("#drawerClose");
    }
    check("主题筛选真实选择两个主题：文献清单各只显示该主题的篇数", themeIds.length >= 2 && themeResults.length === 2 && themeResults.every(Boolean), JSON.stringify(themeResults));
    await page.setSelect("#themeFilter", ""); await page.click("#drawerClose");
    const tableShape = await page.eval("Array.from(document.querySelectorAll('#step5 details.tb')).every(function(d){ var t=d.querySelector('table'); return t && Array.from(t.querySelectorAll('thead th')).slice(1).map(function(x){return x.textContent;}).join('|') === '研究问题|数据或材料|方法|主要结论' && Array.from(t.querySelectorAll('tbody tr')).every(function(r){ var c=Array.from(r.querySelectorAll('td')); return c.length === 5 && c.slice(1).every(function(x){ return x.textContent.includes('文中未找到') || (/第 \\d+ 页/.test(x.textContent) && x.querySelector('[data-act=\"seeAnalysis\"]')); }); }); })");
    check("对比表固定四个内容列、每篇一行；有摘录的格都有页码和查看原文，文中未找到保留", tableShape && (await page.eval("document.querySelectorAll('#step5 details.tb').length")) >= 1, "");

    /* 查看原文：不能只查栏打开了，还要核到所点文献、页码、原句和真实标亮 */
    const evN = await page.eval("(function(){ var b = document.querySelector('#step5 [data-act=\"seeAnalysis\"]'); return b ? { id: b.dataset.id, page: Number(b.dataset.page), quote: b.dataset.quote } : null; })()");
    if (!evN) throw new Error("N 段：找不到要点证据的「查看原文」按钮");
    await page.eval("document.querySelector('#step5 [data-act=\"seeAnalysis\"]').scrollIntoView({block:'center'}); 1");
    await page.wait(200);
    await clickUntil(page, '#step5 [data-act="seeAnalysis"]', "window.fgm.getState().readerOpen === true", 2, 5000);
    await page.waitFor("window.fgm.getState().reader.fileId === " + JSON.stringify(evN.id) + " && window.fgm.getState().reader.highlights > 0 && !!document.querySelector('#pageView canvas')", 30000, 100);
    const rdN = await page.eval("window.fgm.getState().reader");
    check("第 5 步：点「查看原文」原文栏展开，打开的就是所点文献和页码，原句一致且文字页实际有标亮", !!evN && rdN.fileId === evN.id && rdN.page === evN.page && rdN.quote === evN.quote && rdN.verified === true && rdN.highlights > 0 && !rdN.lastError, "点击 " + JSON.stringify(evN) + "；原文栏 " + JSON.stringify(rdN));
    await page.shot("45-step5-reader.png");
    await page.eval("document.getElementById('readerClose').click(); 1");

    /* 第 6 步 */
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 6", 2, 5000);
    await page.wait(300);
    const aN6 = await page.eval("window.fgm.getAnalysis()");
    const s6 = await text(page, "#step6");
    const dts = await page.eval("Array.from(document.querySelectorAll('#step6 dl.kv dt')).map(function(e){ return e.textContent; })");
    check("第 6 步：进了「看选题」；模拟接口只出 1 个合格的候选，页面写明「这次只生成了 1 个候选选题」和原因、三个办法（P18、AC61）", aN6.topicList.length === 1 && has(s6, "这次只生成了 1 个候选选题") && has(s6, "①回到「确认」减少剔除") && has(s6, "②调整「我的研究方向」") && has(s6, "③补充文献以后再来"), "topics " + aN6.topicList.length);
    check("第 6 步：每个候选选题 7 项齐全没有空项；支撑至少 2 篇文献、3 条已核实的摘录；对应 1 条缺口（TB114、AC10、AC61）", aN6.topicList.every(t => ["title", "question", "noveltyText", "valueText", "risks", "noveltyReason", "valueReason", "rankReason"].every(k => t[k]) && t.quotes.length >= 3 && new Set(t.docs).size - t.dupGroups.length >= 2 && t.gap && t.gap.id) && dts.length === 7 && ["题目", "要回答的研究问题", "对应的缺口", "新意在哪里", "价值在哪里", "支撑文献及原文摘录", "难点与风险"].every((x, i) => dts[i] === x), JSON.stringify(dts));
    check("第 6 步：对比表三项分数、总分、排序理由，旁边「AI 评分」和评分规则；「文献支撑」按 P17 由程序算（2 篇 3 条是 2 分），总分 = 35% + 35% + 30%（P17、AC38）", has(s6, "AI 评分") && has(s6, "有新意") && has(s6, "有价值") && has(s6, "文献支撑") && has(s6, "总分") && has(s6, "排序理由") && has(s6, "评分规则") && aN6.topicList.every(t => Math.abs(t.total - (t.novelty * 0.35 + t.value * 0.35 + t.support * 0.3)) < 0.051 && (t.support === 2 || t.docs.length - t.dupGroups.length >= 3)), JSON.stringify(aN6.topicList.map(t => [t.novelty, t.value, t.support, t.total])));
    check("第 6 步：研究思路提示三部分，各标「来自某篇文献的做法」（附出处和「查看原文」）或「AI 的推测」；有「选这个，生成初稿」（P22）", has(s6, "研究思路提示") && has(s6, "可能的数据或材料来源") && has(s6, "技术路线或研究设计") && has(s6, "主要难点") && has(s6, "来自某篇文献的做法") && has(s6, "AI 的推测") && has(s6, "出处：") && has(s6, "选这个，生成初稿") && (await page.eval("document.querySelectorAll('#step6 .ai-tag').length")) >= 3, "");
    check("第 6 步：初稿按钮可用并说明先出提纲；不选题也可从页脚直接去导出", !(await page.eval("document.querySelector('#step6 [data-act=\"pickTopic\"]').disabled")) && has(s6, "先出提纲") && (await st(page)).foot[2] === true && has((await st(page)).foot[3], "不选题"), (await st(page)).foot[3]);
    await page.shot("46-step6-topics.png");
    const clips6b = await page.clips("47-step6-topics", 1400);
    check("第 6 屏的长页面截图实际生成 " + clips6b.names.length + " 段（还要逐张看）", clips6b.full > 0 && clips6b.names.length === Math.ceil(clips6b.full / 1400) && clips6b.names.every(n => /^47-step6-topics-\d+\.png$/.test(n)), "页面高 " + clips6b.full + "；文件 " + clips6b.names.join("、"));

    /* 缺口生成后回到「上传」：只能查看（P32 ②、AC78） */
    await clickUntil(page, '#stepper li[data-n="2"]', "window.fgm.getState().step === 2", 2, 3000);
    const s2b = await text(page, "#step2");
    check("缺口生成后回到「上传」：清单可以看，没有选择文件和「开始分析」，勾选框不可用，写明到哪里去增减（AC78）", has(s2b, "只能查看清单") && has(s2b, "回「确认」剔除") && (await page.eval("document.querySelector('#step2 [data-bind=\"chk\"]').disabled")) && !(await page.eval("document.querySelector('[data-act=\"pick\"]')")) && !(await page.eval("document.querySelector('[data-act=\"start\"]')")) && (await page.eval("document.querySelectorAll('#step2 tr[data-file]').length")) === 5, "");
    await page.shot("48-step2-locked.png");

    /* 改了确认内容只重算后半段（TB116、AC36、AC06）：剔除真正被缺口和选题引用的 W01 */
    await clickUntil(page, '#stepper li[data-n="4"]', "window.fgm.getState().step === 4", 2, 3000);
    await page.wait(200);
    const beforeN = await page.eval("window.fgm.getAnalysis().requestsByPhase");
    const excludedId = ((await RUN(page)).items.find(i => /^W01[^0-9]/.test(i.name)) || {}).id;
    const cardsBefore = JSON.stringify((await RUN(page)).cards);
    await page.eval("Array.from(document.querySelectorAll('#step4 [data-bind=\"analysisExclude\"]')).find(function(x){ return x.dataset.id && /^W01/.test((x.closest('tr').querySelector('.nm-cell')||{}).textContent||'') ; }).click(); 1");
    await page.wait(300);
    const aN7 = await page.eval("window.fgm.getAnalysis()");
    check("第 4 步：剔除已被引用的 W01 以后标成「确认内容改过，还没重算」；「确认，生成缺口」仍可点（P15 ⑤只在重算进行中锁）", aN7.dirty === true && aN7.excluded.some(n => n.startsWith("W01")) && aN7.canConfirm.ok === true && has(await text(page, "#step4"), "确认内容改过"), JSON.stringify(aN7.canConfirm));
    await setMock(page, { delay: "400" });
    await page.eval("document.querySelector('[data-act=\"analysisConfirm\"]').click(); 1");
    await page.waitFor("window.fgm.getState().step === 5 && window.fgm.getAnalysis().busy", 5000, 100);
    await clickUntil(page, '#stepper li[data-n="4"]', "window.fgm.getState().step === 4", 2, 3000);
    await page.wait(150);
    const recalcMid = await page.eval("window.fgm.getAnalysis()");
    check("第 4 步：真实重算进行中回到确认屏，「确认，生成缺口」不可点，旁边写「正在重算」（P15 ⑤）", recalcMid.busy && await page.eval("document.querySelector('[data-act=\"analysisConfirm\"]').disabled") && has(await text(page, "#step4"), "正在重算"), "phase " + recalcMid.phase + "；canConfirm " + JSON.stringify(recalcMid.canConfirm));
    await page.waitFor("window.fgm.getAnalysis().phase === 'done'", 60000, 150);
    await page.wait(400);
    const aN8 = await page.eval("window.fgm.getAnalysis()");
    const afterN = aN8.requestsByPhase;
    const lastGoodGaps = JSON.stringify(aN8.gaps), lastGoodTopics = JSON.stringify(aN8.topicList);
    check("第 4 步：改了确认内容再确认：只重算缺口和选题，归类不重做、要点卡片没有重新生成；结果里不再有被剔除的 W01（AC36、AC06）", afterN.gap === beforeN.gap + 1 && afterN.topic === beforeN.topic + 1 && afterN.group === beforeN.group && JSON.stringify((await RUN(page)).cards) === cardsBefore && aN8.N === 3 && aN8.gaps.length >= 1 && aN8.gaps.every(g => !g.docs.includes(excludedId)) && aN8.topicList.every(t => !t.docs.includes(excludedId)) && aN8.dirty === false, JSON.stringify([beforeN, afterN]) + " N " + aN8.N);
    check("第 4 步：重算完成后「确认，生成缺口」恢复可点，并写「这次是重算」", !(await page.eval("document.querySelector('[data-act=\"analysisConfirm\"]').disabled")) && has(await text(page, "#step4"), "这次是重算"), "");

    /* 出错场景各触发一次（ER49、P10、P38）：找缺口超时 → 失败说明 + 重试；重试仍报错；出选题缺项 → 候选选题失败、缺口还在；限流一次后正常；缺口一条也没有 */
    const setPhase = async (kind, sc) => { await page.setSelect("#mockPhaseKind", kind); await page.setSelect("#mockPhase", sc); await page.wait(150); return page.eval("JSON.stringify(window.fgm.mock.scenarios.byPhase || {})"); };
    await setPhase("gap", "timeout");
    await page.eval("document.querySelector('[data-act=\"analysisConfirm\"]').click(); 1");
    await page.waitFor("window.fgm.getAnalysis().phase === 'gap-failed'", 120000, 200);
    await page.wait(300);
    const aF1 = await page.eval("window.fgm.getAnalysis()");
    const s5f = await text(page, "#step5");
    check("出错：找缺口超时（mockTimeout 1 秒）自动重新请求 3 次仍失败 → 「生成缺口失败」、说明原因、给「重试」；重算失败时上一次的缺口和选题还在（ER49）", aF1.phase === "gap-failed" && aF1.fail.step === "gap" && has(aF1.fail.message, "超过 180 秒没有返回") && aF1.gaps && aF1.gaps.length >= 1 && JSON.stringify(aF1.gaps) === lastGoodGaps && JSON.stringify(aF1.topicList) === lastGoodTopics && has(s5f, "生成缺口失败") && has(s5f, "重试") && has((await st(page)).foot[3], "生成缺口失败，点「重试」") && (await st(page)).foot[2] === false, JSON.stringify(aF1.fail) + " requests " + JSON.stringify(aF1.requestsByPhase));
    await page.shot("49-step5-gap-failed.png");
    await setPhase("gap", "error");
    await page.eval("document.querySelector('#step5 [data-act=\"analysisRetry\"]').click(); 1");
    await page.waitFor("window.fgm.getAnalysis().phase === 'gap-failed' && window.fgm.getAnalysis().requestsByPhase.gap >= " + (aF1.requestsByPhase.gap + 4), 120000, 200);
    await page.wait(300);
    const aF2 = await page.eval("window.fgm.getAnalysis()");
    check("出错：接口报错同样自动重新请求 3 次仍失败，说明「模型接口报错」；要点卡片和归类都在", aF2.phase === "gap-failed" && has(aF2.fail.message, "模型接口报错") && (await RUN(page)).cards && Object.keys((await RUN(page)).cards).length === 4 && aF2.grouping.status === "done", JSON.stringify(aF2.fail));
    await setPhase("gap", "rate_limit");
    await setPhase("topic", "invalid-missing");
    await page.eval("document.querySelector('#step5 [data-act=\"analysisRetry\"]').click(); 1");
    await page.waitFor("window.fgm.getAnalysis().phase === 'topic-failed'", 120000, 200);
    await page.wait(300);
    const aF3 = await page.eval("window.fgm.getAnalysis()");
    check("出错：限流一次后自动等待、重新请求就正常（缺口重新生成）；出选题返回的内容缺项 → 重新请求 3 次仍不合格 → 「重算候选选题失败」，缺口清单还在（P38、ER49）", aF3.phase === "topic-failed" && aF3.fail.step === "topic" && has(aF3.fail.message, "缺了必填的项") && aF3.gaps.length >= 1 && JSON.stringify(aF3.topicList) === lastGoodTopics && has(await text(page, "#step5"), "重算候选选题失败"), JSON.stringify(aF3.fail) + " " + JSON.stringify(aF3.requestsByPhase));
    await page.shot("50-step6-topic-failed.png");
    await setPhase("topic", "");
    await page.eval("document.querySelector('#step5 [data-act=\"analysisRetry\"]').click(); 1");
    await page.waitFor("window.fgm.getAnalysis().phase === 'done'", 60000, 150);
    await page.wait(300);
    const aF4 = await page.eval("window.fgm.getAnalysis()");
    check("出错：「重试」从失败的那一步接着做（只重做出选题，不重做缺口），生成完候选选题", aF4.phase === "done" && aF4.topicList.length >= 1 && aF4.requestsByPhase.gap === aF3.requestsByPhase.gap && aF4.requestsByPhase.topic === aF3.requestsByPhase.topic + 1, JSON.stringify(aF4.requestsByPhase));
    /* 空结果、拒答、返回空、格式读不出来、编造引用、网络断开、次数超限（找缺口那一步各一次，只核对类别和说明） */
    const errCases = [["refuse", "模型拒答"], ["empty", "返回空的内容"], ["invalid-format", "格式读不出来"], ["invalid-fabricated", "不存在或未核实的摘录"], ["network", "网络断开"], ["quota", "厂商限制了调用次数"]];
    const errOk = [];
    for (const [sc, msg] of errCases) {
      await setPhase("gap", sc);
      await page.eval("document.querySelector('#stepper li[data-n=\"4\"]').click(); 1");
      await page.wait(200);
      await page.eval("document.querySelector('[data-act=\"analysisConfirm\"]').click(); 1");
      await page.waitFor("window.fgm.getAnalysis().phase === 'gap-failed'", 120000, 200);
      const ax = await page.eval("window.fgm.getAnalysis()");
      errOk.push(sc + ":" + (has(ax.fail.message, msg) ? "ok" : ax.fail.message));
    }
    check("出错：拒答、返回空、格式读不出来、编造引用、网络断开、调用次数超限：各按类别失败，说明用 04 的原句（自动重新请求 3 次仍不行）", errOk.every(x => x.endsWith(":ok")), errOk.join(" | "));
    await setPhase("gap", "gaps-empty");
    await page.eval("document.querySelector('#step5 [data-act=\"analysisRetry\"]').click(); 1");
    await page.waitFor("window.fgm.getAnalysis().phase === 'done'", 60000, 150);
    await page.wait(300);
    const aE = await page.eval("window.fgm.getAnalysis()");
    const s5e = await text(page, "#step5");
    check("空结果（P15 ④）：一条合格缺口也没有 → 写「按这次纳入的 3 篇文献，没有找到有 2 篇以上文献支撑的研究缺口」和三个办法；没有发选题请求", aE.phase === "done" && aE.gaps.length === 0 && aE.topicList.length === 0 && has(s5e, "按这次纳入的 3 篇文献，没有找到有 2 篇以上文献支撑的研究缺口") && has(s5e, "①回到「确认」减少剔除") && has(s5e, "③补充文献以后再来") && aE.requestsByPhase.topic === aF4.requestsByPhase.topic, "topic requests " + aE.requestsByPhase.topic + " vs " + aF4.requestsByPhase.topic);
    await page.shot("51-step5-empty.png");
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 6", 2, 5000);
    check("空结果：第 6 步写「这次一个候选选题也没有生成」，指回「看缺口」（P18）", has(await text(page, "#step6"), "这次一个候选选题也没有生成") && has(await text(page, "#step6"), "回到看缺口"), "");
    await page.shot("52-step6-none.png");
    /* 低证据提示（P39、ER50）和不相关默认剔除（P25）真正走一遍界面，不停在「测试条能设置」 */
    await setPhase("gap", "");
    await setPhase("group", "irrelevant");
    const cfgNow = await page.eval("JSON.stringify(window.fgm.mock.scenarios.byPhase)");
    check("测试条：「归类/缺口/选题 的场景」能按请求种类设置（写进模拟接口的配置）", has(cfgNow, '"group":"irrelevant"'), cfgNow);
    await resetToStep2(page);
    await setMock(page, { file: "", global: "one-verified", delay: "0" });
    await upload(page, samples, ["N06", "A3", "N26"]);
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
    const lowRun = await watchRun(page, r => r.status === "finished" || r.status === "stopped", 90000);
    await page.eval("window.__f03DevClicks=0; document.querySelector('#btnNext').addEventListener('click', function(){ window.__f03DevClicks++; }); 1");
    const nextAtFinish = await page.eval("(function(){ var r=window.fgm.getRun(),s=window.fgm.getState(),b=document.querySelector('#btnNext'); return { step:s.step,maxStep:s.maxStep,runStatus:r.status,canGoNext:r.canGoNext,disabled:b.disabled,clickEvents:window.__f03DevClicks }; })()");
    const clickedOnce = await page.jsClick("#btnNext");
    const afterOne = await page.eval("(function(){ var s=window.fgm.getState(); return { step:s.step,maxStep:s.maxStep,clickEvents:window.__f03DevClicks,disabled:document.querySelector('#btnNext').disabled }; })()");
    const lowGrouped = await page.waitFor("window.fgm.getAnalysis().grouping.status === 'done'", 60000, 150);
    check("F-03 回归：finished 与 DOM 同时可点；只调用一次 jsClick 就产生 1 次事件并进入确认，不重试、不延时", nextAtFinish.runStatus === "finished" && nextAtFinish.canGoNext === true && nextAtFinish.disabled === false && nextAtFinish.clickEvents === 0 && clickedOnce === true && afterOne.clickEvents === 1 && afterOne.step === 4 && afterOne.maxStep === 4, "点击前 " + JSON.stringify(nextAtFinish) + "；点击后 " + JSON.stringify(afterOne));
    if (afterOne.step !== 4) throw new Error("F-03 回归：单次点击仍未进入确认");
    await page.wait(300);
    const aLow = await page.eval("window.fgm.getAnalysis()");
    const lowText = await text(page, "#step4");
    check("ER50、P25 实走：3 篇各只有 1 条已核实；最后一篇默认因「不相关」剔除，其余 2 篇触发低证据顶部提示和「继续」", lowRun.r.status === "finished" && lowGrouped && aLow.included.length === 2 && aLow.excluded.some(n => n.startsWith("N26")) && has(lowText, "有 2 篇文献可信证据太少，建议换模型后再试") && has(lowText, "因标记为不相关而没有纳入") && has(lowText, "全部恢复纳入"), "included " + aLow.included.length + "；excluded " + JSON.stringify(aLow.excluded));
    await page.shot("53-step4-low-irrelevant.png");
    await page.eval("document.querySelector('#step4 [data-act=\"lowOk\"]').click(); 1");
    await page.wait(250);
    check("低证据提示点「继续」以后提示收起，文献和归类保留", !(await page.eval("document.getElementById('lowBox')")) && (await page.eval("window.fgm.getAnalysis().grouping.status")) === "done" && (await page.eval("window.fgm.getAnalysis().topics.length")) >= 1);
    await page.eval("document.querySelector('#step4 [data-act=\"restoreAll\"]').click(); 1");
    await page.wait(250);
    const aRestored = await page.eval("window.fgm.getAnalysis()");
    check("点「全部恢复纳入」以后，不相关的文献也恢复纳入，3 篇都在；原因提示随之消失", aRestored.included.length === 3 && aRestored.excluded.length === 0 && !(await page.eval("document.getElementById('irrelevantBox')")), JSON.stringify(aRestored.included));
    await setPhase("group", "");
    await setMock(page, { global: "" });
    const errsN = page.errors();
    check("第 4 步这一段页面没有报错（控制台 " + errsN.length + " 条）", errsN.length === 0, errsN.slice(0, 5).join(" || "));
  }

  /* ================= P. 第 6 步：真实导出中心、参考文献、原生离开确认和证据导航（TB301 至 TB309） ================= */
  {
    const clearPhasesP = async () => { for (const kind of ["group", "gap", "topic", "references"]) { await page.setSelect("#mockPhaseKind", kind); await page.setSelect("#mockPhase", ""); } };
    const readSavedRunP = () => page.eval("(async function(){ var db=await new Promise(function(res,rej){var q=indexedDB.open('fgm.v1');q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}}); var rows=await new Promise(function(res,rej){var q=db.transaction('state').objectStore('state').getAll();q.onsuccess=function(){res(q.result)};q.onerror=function(){rej(q.error)}}); var row=rows.find(function(x){return x.k==='run'}); return {keys:rows.map(function(x){return x.k}),status:row&&row.v.status,items:Object.values((row&&row.v.items)||{}).map(function(i){return [i.id,i.proc]})}; })()");
    const nativeCancel = async () => {
      console.log("P 原生离开前 IndexedDB：" + JSON.stringify(await readSavedRunP()));
      page.clearDialogs(); await page.reload(100);
      for (let i = 0; i < 30; i++) { if (page.dialogs().some(d => d.type === "beforeunload")) { await page.handleDialog(false); await page.wait(150); console.log("P 取消离开后 IndexedDB：" + JSON.stringify(await readSavedRunP())); return true; } await page.wait(100); }
      return false;
    };
    check("第 7 步版本为 step7-v0.3", await page.eval("window.fgm.version === 'step7-v0.3'"));
    await resetToStep2(page); await clearPhasesP(); await setMock(page, { file: "", global: "", delay: "0" });
    await upload(page, samples, ["A3", "N06", "W01", "W07"]);
    await clickUntil(page, '[data-act="start"]', "window.fgm.getState().step === 3", 3, 5000);
    await waitRun(page, "r.status === 'finished'", 90000);
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 4", 2, 5000);
    await page.waitFor("window.fgm.getAnalysis().grouping.status === 'done'", 60000, 150);
    /* 同一对比表至少要有 11 条证据：四篇通过真实主题控件归入同一主题，再确认。 */
    const mergeTopicP = await page.eval("window.fgm.analysisState().grouping.topics[0].id");
    for (const f of (await st(page)).files) await page.setSelect('#step4 select[data-bind="analysisMove"][data-id="' + f.id + '"]', mergeTopicP);
    await page.waitFor("Object.keys(window.fgm.analysisState().moves).length === 4", 5000, 100);
    await clickUntil(page, '[data-act="analysisConfirm"]', "window.fgm.getState().step === 5", 2, 5000);
    await page.waitFor("window.fgm.getAnalysis().phase === 'done'", 60000, 150);
    await waitSaved(page);
    console.log("P 首次分析完成 IndexedDB：" + JSON.stringify(await readSavedRunP()));
    check("有新结果且未导出时，原生 beforeunload 确实出现；取消后仍在原页", await nativeCancel(), "");
    check("取消离开后结果仍在，可以进入导出中心", await page.waitFor(READY, 5000) && (await page.eval("window.fgm.getExport().available")) === true);
    const termsP = await page.eval("(async function(){ return (await import('/app/ui/terms.js')).TERM_TEXTS; })()");
    check("P26 八个术语都有中文解释，英文证据仍保留原文并附模拟 AI 翻译", Object.keys(termsP).length === 8 && Object.values(termsP).every(t => /[一-鿿]/.test(t)) && has(await text(page, "#step5"), "证据") && has(await text(page, "#step5"), "研究缺口"), Object.keys(termsP).join("、"));
    for (const n of [5, 6, 7]) {
      await clickUntil(page, n > (await st(page)).step ? "#btnNext" : '#stepper li[data-n="' + n + '"]', "window.fgm.getState().step === " + n, 2, 4000);
      const entryP = { top: await page.eval("!document.getElementById('btnExportTop').classList.contains('hidden')"), notice: await page.eval("!document.getElementById('noticeBar').classList.contains('hidden')"), text: has(await text(page, "#noticeBar"), "结果在关闭页面后清除，请先导出"), local: n === 5 ? await page.eval("!!document.querySelector('#gapsExport [data-act=\"exportOnly\"]')") : n === 6 ? await page.eval("!!document.querySelector('#step6 [data-act=\"exportOnly\"]')") : await page.eval("!!document.querySelector('#step7 [data-act=\"exportReport\"]')") };
      check("第 " + n + " 屏与顶部都有真实导出入口和固定提示", Object.values(entryP).every(Boolean), JSON.stringify(entryP) + " step=" + (await st(page)).step);
    }
    await clickUntil(page, '#stepper li[data-n="5"]', "window.fgm.getState().step === 5", 2, 4000);
    await page.shot("63-export-step5.png");
    await clickUntil(page, '#stepper li[data-n="6"]', "window.fgm.getState().step === 6", 2, 4000);
    const ideaCitationP = await page.eval("(function(){ var a=window.fgm.analysisState(); for(var t of a.topics||[]) for(var idea of t.ideas||[]) { var q=(a.quotes||[]).find(function(x){return x.id===idea.quoteId && x.verified!==false}); if(q) return {name:idea.name,id:q.id,code:String(q.key).split('_')[0],docId:q.docId,page:q.page,quote:q.quote}; } return null; })()");
    const ideaTextP = ideaCitationP ? "[" + ideaCitationP.id + "] [" + ideaCitationP.code + "] 第 " + ideaCitationP.page + " 页" : "";
    const ideaSourceP = await page.eval("(function(){ var item=Array.from(document.querySelectorAll('#step6 .topic .it')).find(function(el){return el.querySelector('b')?.textContent === " + JSON.stringify(ideaCitationP?.name || "") + " && el.textContent.includes('来自某篇文献的做法');}); var b=item && item.querySelector('[data-act=\"seeAnalysis\"]'); return item && b ? {found:b.dataset.id === " + JSON.stringify(ideaCitationP?.docId || "") + " && b.dataset.quote === " + JSON.stringify(ideaCitationP?.quote || "") + ",text:item.textContent} : {found:false,text:''}; })()");
    check("AC64：第 6 屏合法研究思路同时显示 Q 编号、文献编号和可回源按钮", !!ideaCitationP && ideaSourceP.found && has(ideaSourceP.text, "[" + ideaCitationP.id + "] [" + ideaCitationP.code + "]") && has(ideaSourceP.text, "第 " + ideaCitationP.page + " 页"), JSON.stringify({ expected: ideaCitationP, rendered: ideaSourceP }));
    await clickUntil(page, "#btnNext", "window.fgm.getState().step === 7", 2, 4000);
    check("第 6 屏不选任何候选可进入第 7 屏；未选题时不伪造初稿或初稿提醒", (await st(page)).step === 7 && await page.eval("document.querySelector('#step6').innerHTML === ''") && has(await text(page, "#step7"), "还没有选择候选选题") && !has(await text(page, "#step7"), "初稿能否用于提交"), "");
    const analysisP = await page.eval("window.fgm.getAnalysis()"), previewP = await text(page, "#step7");
    check("导出中心的报告预览与当前页面同源：主题、缺口、候选题目和证据表一致", has(previewP, analysisP.topics[0].name) && has(previewP, analysisP.gaps[0].text) && has(previewP, analysisP.topicList[0].title) && has(previewP, "证据表") && has(previewP, "英文翻译") && has(previewP, "含 AI 生成内容") && !!ideaCitationP && has(previewP, ideaTextP), JSON.stringify(ideaCitationP));
    await page.shot("64-export-center.png"); await page.shotRect("#reportPreview", "65-report-preview.png");

    await page.check("#mockDownloadFail", true);
    await clickUntil(page, '[data-act="exportReport"]', "window.fgm.getExport().error.length > 0", 2, 5000);
    check("人为拦截下载：顶部写「导出没有成功」并有「重试」，不能标成已导出", has(await text(page, "#topMsg"), "导出没有成功") && await page.eval("!!document.querySelector('#topMsg [data-act=\"exportRetry\"]')") && !(await page.eval("window.fgm.getExport().exported")), await text(page, "#topMsg"));
    await clickUntil(page, '#topMsg [data-act="exportRetry"]', "window.fgm.getExport().exported && !window.fgm.getExport().busy", 2, 10000);
    let downloadsP = [];
    for (let i = 0; i < 50; i++) { downloadsP = browser.downloads(); if (downloadsP.filter(f => /^文献分析报告\.(docx|md)$/.test(f.name)).length === 2) break; await page.wait(100); }
    const reportDocP = downloadsP.find(f => f.name === "文献分析报告.docx"), reportMdP = downloadsP.find(f => f.name === "文献分析报告.md");
    check("重试后 Chrome 实际下载 docx 和 md；读取的是保存后的文件字节", !!reportDocP && reportDocP.bytes.length > 1000 && !!reportMdP && reportMdP.bytes.length > 500, downloadsP.map(f => f.name + ":" + f.bytes.length).join(", "));
    const docPartsP = reportDocP ? unzipStore(reportDocP.bytes) : {}, xmlP = docPartsP["word/document.xml"] ? new TextDecoder().decode(docPartsP["word/document.xml"]) : "", mdP = reportMdP ? new TextDecoder("utf-8").decode(reportMdP.bytes) : "";
    check("下载的报告与页面一致，含主题/对比表/缺口/候选/思路/文献/证据和英文 AI 翻译；研究思路双编号进入 DOCX/MD；无编造初稿", ["主题概览", "研究缺口清单", "候选选题", "研究思路提示", "文献清单", "证据表", "含 AI 生成内容", analysisP.topicList[0].title, analysisP.gaps[0].text].every(s => xmlP.includes(s) && mdP.includes(s)) && !!ideaCitationP && xmlP.includes(ideaTextP) && mdP.includes("\\[" + ideaCitationP.id + "\\] \\[" + ideaCitationP.code + "\\]") && mdP.includes("（模拟翻译）") && !mdP.includes("开题初稿"), "docx " + (reportDocP?.bytes.length || 0) + "；md " + (reportMdP?.bytes.length || 0) + "；研究思路 " + ideaTextP);
    check("报告 docx/md 不含当前模拟 Key 的任何前缀", reportDocP && reportMdP && !reportDocP.bytes.includes(Buffer.from("mock-k")) && !reportMdP.bytes.includes(Buffer.from("mock-k")), "");
    await page.shot("66-export-success.png");

    /* 题录一次合并请求、编辑、模型失败重试、导出 */
    const callsBeforeRefs = (await page.eval("window.fgm.modelCalls()")).filter(c => c.phase === "references").length;
    await clickUntil(page, '[data-act="referencePreview"]', "window.fgm.getExport().referenceStatus === 'done' && window.fgm.getExport().references.length === 4", 2, 10000);
    const refsP = await page.eval("window.fgm.getExport().references");
    check("参考文献由纳入且出卡片文献第一页一次合并生成；4 篇、四项可编辑、标清模拟", refsP.length === 4 && (await page.eval("window.fgm.modelCalls()")).filter(c => c.phase === "references").length === callsBeforeRefs + 1 && (await page.eval("document.querySelectorAll('#referencesPreview input[data-live=\"refField\"]').length")) === 16 && has(await text(page, "#referencesPreview"), "模拟题录"), refsP.map(r => r.key).join(", "));
    const firstRefP = refsP[0], cardBeforeP = JSON.stringify(await page.eval("window.fgm.card(" + JSON.stringify(firstRefP.id) + ")"));
    await page.type('#referencesPreview input[data-id="' + firstRefP.id + '"][data-field="year"]', "2033");
    check("预览里把第一年改为 2033：只改导出题录，不改分析卡片；重新标为未导出", (await page.eval("window.fgm.getExport().references"))[0].year === "2033" && cardBeforeP === JSON.stringify(await page.eval("window.fgm.card(" + JSON.stringify(firstRefP.id) + ")")) && !(await page.eval("window.fgm.getExport().exported")) && has(await text(page, "#exportStatus"), "还有结果没有导出"), "");
    await page.setSelect("#mockPhaseKind", "references"); await page.setSelect("#mockPhase", "error");
    await clickUntil(page, '[data-act="referencePreview"]', "window.fgm.getExport().referenceError.length > 0", 2, 15000);
    check("题录模型失败：有说明和重试，已有分析结果及编辑后的题录不丢", has(await text(page, "#referencesPreview"), "读取题录失败") && (await page.eval("window.fgm.getExport().references"))[0].year === "2033" && cardBeforeP === JSON.stringify(await page.eval("window.fgm.card(" + JSON.stringify(firstRefP.id) + ")")), "");
    await page.setSelect("#mockPhase", "");
    await clickUntil(page, '[data-act="referencePreview"]', "window.fgm.getExport().referenceStatus === 'done' && window.fgm.getExport().referenceError === ''", 2, 10000);
    check("题录重试成功且保留编辑", (await page.eval("window.fgm.getExport().references"))[0].year === "2033", "");
    await page.shot("67-references-preview.png");
    await clickUntil(page, '[data-act="exportReferences"]', "window.fgm.getExport().exported && !window.fgm.getExport().busy", 2, 10000);
    check("题录导出按钮实际进入 references 导出，而非沿用上次报告状态", (await page.eval("window.fgm.getExport().lastKind")) === "references" && (await page.eval("window.fgm.getExport().exported")) === true, JSON.stringify(await page.eval("window.fgm.getExport()")));
    for (let i = 0; i < 50; i++) { downloadsP = browser.downloads(); if (downloadsP.some(f => f.name === "参考文献表.md") && downloadsP.some(f => f.name === "参考文献表.docx")) break; await page.wait(100); }
    const refMdP = downloadsP.find(f => f.name === "参考文献表.md"), refDocP = downloadsP.find(f => f.name === "参考文献表.docx");
    const refTextP = refMdP ? new TextDecoder().decode(refMdP.bytes) : "";
    const refPartsP = { md: !!refMdP, year: refTextP.includes("2033"), gbt: refTextP.includes("\\[1\\]") && refTextP.includes("\\[J\\]"), docx: !!refDocP && unzipStore(refDocP.bytes)["word/document.xml"].length > 0 };
    check("参考文献真实下载 Word/Markdown；编辑年份和 GB/T 格式进入文件", Object.values(refPartsP).every(Boolean), JSON.stringify(refPartsP) + "；文件 " + downloadsP.map(f => f.name).join(", "));

    /* 导出成功后原生刷新不提醒；先等 IndexedDB 会话写入完成，并记录真实 run 快照 */
    const savedBeforeSuccessP = await readSavedRunP();
    await waitSaved(page); page.clearDialogs(); await page.reload(800); await page.waitFor(READY, 10000); await page.wait(400);
    const afterSuccessRunP = (await RUN(page)).items.map(i => [i.id, i.proc]);
    check("导出成功后原生刷新没有 beforeunload；已导出状态恢复", page.dialogs().length === 0 && (await page.eval("window.fgm.getExport().exported")) === true && (await page.eval("window.fgm.getExport().exportedAt")) > 0, JSON.stringify({ dialogs: page.dialogs(), exported: await page.eval("window.fgm.getExport()"), savedBeforeSuccessP, afterSuccessRunP }));

    /* 同一对比表清单连续回源：边界、10 次前进、文件/页码/原句和标亮 */
    await clickUntil(page, '#stepper li[data-n="5"]', "window.fgm.getState().step === 5", 2, 5000);
    const firstCompareP = await page.eval("(function(){ var b=document.querySelector('#step5 details.tb [data-act=\"seeAnalysis\"][data-list^=\"compare:\"]'); return b ? { list: b.dataset.list, id: b.dataset.id } : null; })()");
    await page.click('#step5 [data-act="seeAnalysis"][data-list="' + (firstCompareP?.list || "missing") + '"]');
    await page.waitFor("window.fgm.getState().readerOpen && window.fgm.getState().reader.evidenceCount >= 11 && !!document.querySelector('#pageView canvas')", 30000);
    const evidenceP = await page.eval("window.fgm.evidenceList(" + JSON.stringify(firstCompareP?.list || "") + ")");
    const runForEvidenceP = await RUN(page);
    check("对比表进入同一证据清单：第一条时上一条禁用、下一条可用", evidenceP.length >= 11 && (await st(page)).reader.evidenceIndex === 0 && await page.eval("document.getElementById('evPrev').disabled && !document.getElementById('evNext').disabled"), JSON.stringify({ count: evidenceP.length, firstCompareP, topics: (await page.eval("window.fgm.getAnalysis()")).topics, run: runForEvidenceP.items.map(i => [i.name, i.proc, !!runForEvidenceP.cards[i.id]]), reader: (await st(page)).reader, session: { started: (await st(page)).started, files: (await st(page)).files.map(f => [f.id, f.checked]) }, savedBeforeSuccessP, afterSuccessRunP }));
    let navigationP = true;
    for (let i = 1; i <= 10; i++) {
      await page.click("#evNext");
      const expectedP = evidenceP[i];
      const visibleP = expectedP.verified ? "window.fgm.getState().reader.highlights > 0" : "window.fgm.getState().reader.highlights === 0 && document.getElementById('readerNote').textContent.includes('未核实')";
      const ok = await page.waitFor("window.fgm.getState().reader.evidenceIndex === " + i + " && window.fgm.getState().reader.fileId === " + JSON.stringify(expectedP.docId) + " && window.fgm.getState().reader.quote === " + JSON.stringify(expectedP.quote) + " && " + visibleP, 15000, 100);
      const r = await st(page);
      if (!ok || r.reader.fileId !== expectedP.docId || r.reader.page !== expectedP.page || r.reader.quote !== expectedP.quote || r.reader.verified !== !!expectedP.verified || (expectedP.verified ? r.reader.highlights < 1 : r.reader.highlights !== 0)) { navigationP = false; break; }
    }
    check("连续点下一条 10 次：每条都打开正确文件、页码、原句并真实标亮", navigationP, navigationP ? "10/10" : JSON.stringify((await st(page)).reader));
    await page.click("#evPrev"); await page.waitFor("window.fgm.getState().reader.evidenceIndex === 9", 10000);
    for (let i = 9; i < evidenceP.length; i++) await page.click("#evNext");
    await page.waitFor("window.fgm.getState().reader.evidenceIndex === " + (evidenceP.length - 1), 20000, 100);
    check("证据导航边界：最后一条下一条禁用；上一条仍可返回", await page.eval("document.getElementById('evNext').disabled && !document.getElementById('evPrev').disabled"), "");
    await page.shotRect("#reader", "68-evidence-navigation.png"); await page.click("#readerClose");
    await page.wait(350); /* 等原文栏 0.2 秒收起过渡结束，再真实点击确认屏控件。 */

    /* 重算预估、实际本轮用量、dirty 与卡片不重发 */
    await clickUntil(page, '#stepper li[data-n="4"]', "window.fgm.getState().step === 4", 2, 5000);
    const cardsBeforeRecalc = JSON.stringify((await RUN(page)).cards), callsBeforeRecalc = await page.eval("window.fgm.modelCalls()"), groupBeforeRecalc = (await page.eval("window.fgm.getAnalysis()")).requestsByPhase.group || 0;
    for (const code of ["W01"]) {
      const id = (await st(page)).files.find(f => f.name.startsWith(code)).id;
      await page.check('#step4 input[data-bind="analysisExclude"][data-id="' + id + '"]', false);
    }
    const recalcTextP = await text(page, "#step4");
    check("重算前确认屏显示预计费用、时间和只重算缺口/选题；dirty=true", has(recalcTextP, "重算预计（估算）") && has(recalcTextP, "费用约") && has(recalcTextP, "分钟") && has(recalcTextP, "不重新请求要点卡片") && (await page.eval("window.fgm.getAnalysis().dirty")) === true, JSON.stringify({ excluded: (await page.eval("window.fgm.getAnalysis()")).excluded, dirty: (await page.eval("window.fgm.getAnalysis()")).dirty, text: recalcTextP.slice(-1000) }));
    await clickUntil(page, '[data-act="analysisConfirm"]', "window.fgm.getState().step === 5", 2, 5000);
    await page.waitFor("window.fgm.getAnalysis().phase === 'done'", 60000, 150);
    const afterRecalcP = await page.eval("window.fgm.modelCalls()"), analysisAfterP = await page.eval("window.fgm.getAnalysis()");
    check("重算只发缺口/选题请求：卡片内容不变、card 请求 0 新增、group 不增加", JSON.stringify((await RUN(page)).cards) === cardsBeforeRecalc && afterRecalcP.filter(c => c.phase === "card").length === callsBeforeRecalc.filter(c => c.phase === "card").length && (analysisAfterP.requestsByPhase.group || 0) === groupBeforeRecalc && analysisAfterP.dirty === false && analysisAfterP.lastUsage && analysisAfterP.lastUsage.requests === 2 && analysisAfterP.lastDurationMs != null, JSON.stringify(analysisAfterP.requestsByPhase));
    await clickUntil(page, '#stepper li[data-n="4"]', "window.fgm.getState().step === 4", 2, 5000);
    check("重算后确认屏显示本轮实际用量、费用和用时；新结果重新标未导出", has(await text(page, "#recalcActual"), "最近一次生成的实际结果") && has(await text(page, "#recalcActual"), "用时约") && !(await page.eval("window.fgm.getExport().exported")), await text(page, "#recalcActual"));
    check("重算产生新结果后，原生离开确认重新出现", await nativeCancel(), "");
    await clickUntil(page, "#btnExportTop", "window.fgm.getState().step === 7", 2, 5000);
    await clickUntil(page, '[data-act="exportReport"]', "window.fgm.getExport().exported && !window.fgm.getExport().busy", 2, 10000);
  }

  /* ================= R. 第 7 步：管理、检索、提纲、初稿与完整导出 ================= */
  page = await runStep7(page, { url, browser, samples, fixtures, check, st, text, has, resetToStep2, upload, setMock, waitRun, waitSaved });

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
  const sig = () => page.eval("JSON.stringify({ len: document.body.innerHTML.length, toasts: document.querySelectorAll('#toasts .toast').length, details: Array.from(document.querySelectorAll('details')).map(function(d){ return d.open; }), st: window.fgm.getState(), modal: document.getElementById('modal').classList.contains('on'), drawer: document.getElementById('drawer').classList.contains('on'), max: document.getElementById('readerMax').classList.contains('on'), reader: document.getElementById('reader').classList.contains('open') })");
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
      const testingButton = step === 1 && /^test#/.test(k);
      if (testingButton) await page.setSelect("#mockTest", "net");
      const before = await sig();
      page.takeFileChoosers();
      const found = await page.eval("(" + ENUM + ")(" + JSON.stringify(k) + ")");
      if (!found) { dead.push("第 " + step + " 屏 " + item + "（枚举时在，点的时候找不到）"); continue; }
      let clicked = false;
      try { clicked = found.id.startsWith("summary") ? await page.eval("(function(){ var el=document.querySelector('[data-sweep-now]'); if (!el) return false; el.click(); return true; })()") : await page.click('[data-sweep-now]'); } catch (e) { clicked = false; }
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
      if (testingButton) {
        await page.setSelect("#mockTest", "");
        await page.click('[data-act="test"]');
        await page.waitFor("window.fgm.getState().tested === true", 5000, 100);
      }
    }
    await cleanup(step);
  }
  return { n, dead, done };
}
