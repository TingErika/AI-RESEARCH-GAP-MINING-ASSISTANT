/* 浏览器自测的场景：像使用者一样从「设置」走到「上传」，把 04 的 P4、P14、P27、P30、P31、ER26、ER42、ER43 各走一遍，
   外加测试报告第 4 节 4 条轻微缺陷的回归（E2 崩溃后马上重开、G 里点勾选框、J 里的页面文字、M 一次选 62 个）。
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
  check("旁边写明首版接哪一家还没有定", has(await text(page, "#step1"), "首版接哪一家厂商还没有定"));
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

  /* ================= J. 占位的第 3 屏 + 每一屏的按钮都点一遍 ================= */
  await page.click('[data-act="start"]');
  s = await st(page);
  const ph = await text(page, "#step3");
  /* 测试报告缺陷 4（04 的 4.1、AC45）：「下一步」旁边写还差什么，页面上没有「开发步」这类词 */
  check("点「开始分析」进第 3 屏：占位，写「这一步还没有做」；「下一步」不可点，旁边写「还差：…」；第 3 屏里没有「开发步」", s.step === 3 && s.maxStep === 3 && has(ph, "这一步还没有做") && !has(ph, "开发步") && s.foot[2] === false && has(s.foot[3], "还差") && !has(s.foot[3], "开发步"), ph.slice(0, 80) + " | " + s.foot[3]);
  /* 第 4 至 7 屏现在走不到（步骤条不能点）：把 renderPlaceholder 拿出来，给它一个假状态直接画，看文字 */
  const phAll = await page.eval("(async function(){ var m = await import('/app/ui/placeholder.js'); return [4,5,6,7].map(function(n){ return m.renderPlaceholder({ S: { started: true, files: [] } }, n); }); })()");
  check("第 4 至 7 屏的占位文字：都写「这一步还没有做」，没有「开发步」这类字", phAll.length === 4 && phAll.every(t => has(t, "这一步还没有做") && !has(t, "开发步")), phAll.map(t => t.replace(/<[^>]+>/g, "").slice(0, 36)).join(" | "));
  const srcScan = devWordsInSources();
  check("frame.js、placeholder.js 去掉注释以后没有「开发步」；「下一步」旁边第 3 至 7 步的 5 条话都以「还差」开头", srcScan.bad.length === 0 && srcScan.hints.length === 5 && srcScan.hints.every(h => /^还差/.test(h)), JSON.stringify(srcScan));
  check("第 4 至 7 步在步骤条上还不能点", await page.eval("document.querySelector('#stepper li[data-n=\"4\"]').classList.contains('done') === false && document.querySelector('#stepper li[data-n=\"4\"]').classList.contains('cur') === false"));
  await page.shot("25-step3-placeholder.png");
  await page.click('#stepper li[data-n="2"]');
  check("能从第 3 屏回到第 2 屏；页脚变成「回到处理」", (await st(page)).step === 2 && (await text(page, "#btnNext")) === "回到处理");
  await page.click("#btnNext");
  check("「回到处理」回到第 3 屏", (await st(page)).step === 3);
  const sweep = await sweepAll(page, check);
  check("每一屏的按钮、输入框都真实点过一遍，没反应的有 " + sweep.dead.length + " 个", sweep.dead.length === 0, sweep.dead.join("；") || ("共点了 " + sweep.n + " 个"));

  /* ================= K. 普通模式（不带 ?mock=1） ================= */
  /* 先关掉测试模式的页面：它关掉时记「已关闭」，普通模式的页面打开时就是空清单、第 1 步，不会接着上一次的清单走 */
  await waitSaved(page);
  await browser.closePage(page);
  await new Promise(r => setTimeout(r, 400));
  const pageN = await browser.newPage(url);
  await pageN.waitFor(READY, 20000);
  await pageN.wait(500);
  const sn = await pageN.eval("(function(){ var o = Array.from(document.querySelector('select[data-bind=\"vendor\"]').options); return o.map(function(x){ return x.textContent + (x.disabled ? '[不可选]' : '[可选]'); }); })()");
  check("普通模式：没有测试条；厂商下拉里没有「模拟接口」；三家候选不可选", (await pageN.eval("document.getElementById('mockBar').classList.contains('hidden')")) && !sn.some(x => has(x, "模拟接口")) && sn.filter(x => has(x, "不可选")).length === 3, sn.join(" | "));
  check("普通模式：上一次的文献已清除，在第 1 步", (await st(pageN)).step === 1 && (await st(pageN)).files.length === 0);
  await pageN.type("#keyIn", "sk-anything");
  check("普通模式：填了 Key 以后「测试连接」仍不可点（厂商没定）", await pageN.eval("document.querySelector('[data-act=\"test\"]').disabled"));
  await pageN.shot("26-normal-mode.png");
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
