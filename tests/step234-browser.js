/* v0.1（2026-12-03）：Test 独立设计的开发第 2、3、4 步浏览器用例。
   Chrome/Edge 均使用 ?mock=1；DeepSeek 设置屏使用页面内假 fetch 和合成 Key，绝不访问真实模型。
   通用驱动复用 tests/drive.js；用例、输入和预期按 04-PRD.md v0.5 独立编写。
   用法：node tests/step234-browser.js --browser=chrome（或 edge、both）；服务器和浏览器自动关闭。 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, launch, PROJECT_DIR } from "./drive.js";
import { makeData, textPdf } from "./make-data.js";

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? "1"]; }));
const browsers = (args.browser || "both") === "both" ? ["chrome", "edge"] : String(args.browser || "chrome").split(",");
const port = Number(args.port) || 8142;
const OUT = path.join(PROJECT_DIR, "tests", "evidence", "step2-4-v0.1");
fs.mkdirSync(OUT, { recursive: true });
const FAKE_KEY = "sk-TEST-234-BROWSER-NOT-A-REAL-KEY";
const BASE_QUERY = "?mock=1&mockRetryDelay=0.002&mockTimeout=0.5&mockConcurrency=2";
const GAP_TYPES = ["没人研究过的问题", "没研究过的对象或场景", "方法或数据的不足", "结论互相矛盾", "作者明确提出的前进方向", "原因和机制没弄清"];
const TOPIC_FIELDS = ["题目", "要回答的研究问题", "对应的缺口", "新意在哪里", "价值在哪里", "支撑文献及原文摘录", "难点与风险"];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeSmallPdfs() {
  const dir = path.join(os.tmpdir(), "fgm-step234-independent-" + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  const names = [
    "W01_Brynjolfsson等_Canaries_in_the_Coal_Mine_2025.pdf",
    "W02_Brynjolfsson等_Canaries_2025年12月修订版.pdf",
    "N06_测试作者_短文献_2024.pdf",
    "W03_HumlumVestergaard_NBER33777_StillWaters_2026.pdf",
    "W05_HumlumVestergaard_BFI工作论文早期版_2025.pdf",
    "A9_测试作者_就业政策_2024.pdf",
    "A1_测试作者_就业影响_2024.pdf",
    "A2_测试作者_就业数据_2024.pdf",
    "A3_测试作者_就业方法_2024.pdf",
    "W07_AcemogluRestrepo_Independent_English_2019.pdf",
  ];
  const files = names.map((name, i) => {
    const file = path.join(dir, name);
    const lines = [
      `Document ${i + 1} investigates how artificial intelligence changes employment.`,
      `The evidence uses an independent sample and regional observations for document ${i + 1}.`,
      "The research design compares exposed workers with a suitable comparison group.",
      `The main finding reports heterogeneous employment effects in study ${i + 1}.`,
      "The authors identify limitations and propose longer follow-up research.",
      "Additional robustness analysis discusses measurement and sample selection.",
    ];
    fs.writeFileSync(file, textPdf([lines.join("\n")]));
    return file;
  });
  return { dir, files, ids: {} };
}

async function runBrowser(name, data) {
  const server = await startServer(port);
  const profileDir = path.join(os.tmpdir(), `fgm-step234-${name}-${Date.now()}`);
  const browser = await launch({ browser: name, profileDir });
  const pages = [];
  const results = [];
  const logLines = [];
  const log = s => { logLines.push(s); console.log(`[${name}] ${s}`); };
  const newPage = async url => { const p = await browser.newPage(url); p.shotsDir = OUT; pages.push(p); return p; };
  const closePage = async p => { if (p) await browser.closePage(p); };
  const summary = { browser: name, product: browser.product, userAgent: browser.userAgent, startedAt: new Date().toISOString(), cases: results };
  let current = null;
  const check = (ok, label, info = "") => {
    const row = { ok: !!ok, label, info: typeof info === "string" ? info : JSON.stringify(info) };
    current.checks.push(row);
    log(`${row.ok ? "PASS" : "FAIL"} ${current.id} ${label}${row.info ? ` [${row.info.slice(0, 300)}]` : ""}`);
    return row.ok;
  };
  const scenario = async (id, ac, title, fn) => {
    current = { id, ac, title, ok: true, checks: [], started: Date.now() };
    log(`CASE ${id} ${title}`);
    try { await fn(); }
    catch (e) { check(false, "用例未因异常中断", e?.stack?.split("\n").slice(0, 3).join(" | ") || String(e)); }
    current.ok = current.checks.every(c => c.ok);
    current.seconds = Number(((Date.now() - current.started) / 1000).toFixed(1));
    results.push(current);
    log(`END ${id} ${current.ok ? "PASS" : "FAIL"} (${current.checks.length} 项检查)`);
  };
  const state = p => p.state();
  const run = p => p.eval("window.fgm.getRun()");
  const analysis = p => p.eval("window.fgm.getAnalysis()");
  const cardRequestCount = async p => {
    const r = await run(p), a = await analysis(p);
    return r.requests - Object.values(a.requestsByPhase || {}).reduce((s, n) => s + n, 0);
  };
  const nav = async (p, n) => {
    for (let guard = 0; guard < 8; guard++) {
      const s = await state(p);
      if (s.step === n) return true;
      if (n <= s.maxStep) await p.eval(`(() => { const e = document.querySelector('#stepper [data-n="${n}"]'); if (e) { e.click(); return true; } return false; })()`);
      else if (n === s.step + 1) await p.click("#btnNext");
      else return false;
      await p.wait(150);
    }
    return (await state(p)).step === n;
  };
  const waitState = (p, expr, ms = 30000) => p.waitFor(expr, ms, 100);
  const selectMockAndTest = async p => {
    await p.setSelect('[data-bind="vendor"]', "mock");
    await p.type("#keyIn", FAKE_KEY);
    await p.setSelect("#mockTest", "");
    await p.click('[data-act="test"]');
    await waitState(p, "window.fgm.getState().tested === true", 10000);
  };
  const upload = async (p, files) => {
    check(await nav(p, 2), "按向导规则进入上传屏");
    await p.files("#fileIn", files);
    check(await waitState(p, `window.fgm.getState().files.length === ${files.length} && window.fgm.getState().checking === 0`, 60000), `上传并读完 ${files.length} 个小 PDF`);
  };
  const start = async p => {
    check(await p.eval("!!document.querySelector('[data-act=\\\"start\\\"]') && !document.querySelector('[data-act=\\\"start\\\"]').disabled"), "开始分析按钮可用");
    await p.click('[data-act="start"]');
    check(await waitState(p, "window.fgm.getState().step === 3", 10000), "开始分析后进入处理屏");
  };
  const reset = async p => {
    await p.jsClick("#mockReset"); await p.wait(100);
    await p.clickText("#modalBox button", "清空");
    await waitState(p, "window.fgm.getState().files.length === 0 && window.fgm.getState().step === 1", 15000);
    await p.setSelect('[data-bind="vendor"]', "mock");
    await p.setSelect("#mockScenario", "");
    await p.setSelect("#mockPhase", "");
    await p.setSelect("#mockPhaseKind", "gap");
    await p.setSelect("#mockPhase", "");
    await p.type("#mockFile", "");
    await p.type("#mockDelay", "0");
  };
  const finishCards = async p => {
    const expected = (await state(p)).files.length;
    const ok = await waitState(p, `window.fgm.getRun().status === 'finished' && window.fgm.getRun().done === ${expected}`, 90000);
    check(ok, "全部小样本卡片处理结束", JSON.stringify(await run(p)).slice(0, 300));
  };
  const openAndVerify = async (p, selector, id, pageNumber, label, shot) => {
    await p.click(selector);
    const ok = await waitState(p, `window.fgm.getState().reader.fileId === ${JSON.stringify(id)} && window.fgm.getState().reader.page === ${pageNumber} && window.fgm.getState().reader.highlights > 0`, 15000);
    const r = await state(p);
    check(ok && r.readerOpen, label, `${id} 第 ${pageNumber} 页，标亮 ${r.reader.highlights} 块`);
    if (shot) await p.shot(`${name}-${shot}.png`);
  };

  try {
    let p = await newPage(server.url + BASE_QUERY);
    await p.waitForReady();
    checkVersion: {
      const v = await p.eval("window.fgm.version");
      if (v !== "step4-v0.2") log(`OBSERVED version=${v}`);
    }

    await scenario("B01", "AC18/AC25/AC53/AC70", "模拟设置：文字与看图、九种结果、Key 本机保存和掩码", async () => {
      await p.setSelect('[data-bind="vendor"]', "mock");
      await p.type("#keyIn", FAKE_KEY);
      const cases = [
        ["chat", /文字模型不能用.*看图模型可以连接/], ["vision", /看图模型不能用.*文字模型可以连接/],
        ["bad_key", /Key 无效.*改 Key/], ["no_balance", /余额不足.*充值/], ["error", /接口报错.*稍后/],
        ["rate_limit", /限制了调用次数.*等几分钟/], ["timeout", /超时.*检查网络/], ["net", /网络断开.*连上/],
      ];
      for (const [kind, re] of cases) {
        await p.setSelect("#mockTest", kind);
        await p.click('[data-act="test"]');
        const done = await waitState(p, "document.querySelector('[data-act=\\\"test\\\"]')?.textContent === '测试连接'", 10000);
        const s = await state(p);
        check(done && !s.tested && re.test(s.testRes?.msg || ""), `连接结果 ${kind}`, s.testRes?.msg || "无结果");
        check(s.foot?.[2] === false, `${kind} 后不能进入下一步`, JSON.stringify(s.foot));
      }
      await p.setSelect("#mockTest", "");
      await p.click('[data-act="test"]');
      await waitState(p, "window.fgm.getState().tested === true", 10000);
      const s = await state(p);
      check(/文字模型、看图模型都能连接/.test(s.testRes?.msg || ""), "文字和看图均成功才放行", s.testRes?.msg);
      check(await p.eval("document.querySelector('#keyIn').type === 'password' && !!document.querySelector('[data-act=\\\"keyShow\\\"]')"), "Key 默认掩码且有显示按钮");
      const stored = await p.eval("JSON.parse(localStorage.getItem('fgm.settings.v1') || '{}').key === " + JSON.stringify(FAKE_KEY));
      check(stored, "合成 Key 写入本机 localStorage（证据不记录其值）");
      await p.reload(1000); await p.waitForReady();
      check(await p.eval("document.querySelector('#keyIn').type === 'password' && document.querySelector('#keyIn').value === " + JSON.stringify(FAKE_KEY)), "刷新后 Key 回填且仍掩码");
      await p.shot(`${name}-B01-settings.png`);
    });

    await closePage(p); p = null;
    p = await newPage(server.url); await p.waitForReady();
    await scenario("B02", "AC18/AC28/AC53", "DeepSeek 设置屏界面内假 fetch：请求、安全、错误脱敏", async () => {
      check(await p.eval("window.fgm.getState().settings.vendor === 'deepseek'"), "普通模式默认 DeepSeek");
      await p.eval(`(() => {
        window.__fakeStatus = 200; window.__fakeRequests = [];
        window.fetch = async (url, init) => {
          const body = JSON.parse(init.body);
          window.__fakeRequests.push({ url: String(url), method: init.method, model: body.model,
            hasBearer: init.headers.Authorization === 'Bearer ' + ${JSON.stringify(FAKE_KEY)},
            keyInUrl: String(url).includes(${JSON.stringify(FAKE_KEY)}), keyInBody: init.body.includes(${JSON.stringify(FAKE_KEY)}),
            hasImage: JSON.stringify(body.messages).includes('image_url'), hasMeta: Object.prototype.hasOwnProperty.call(body, 'meta') });
          const data = window.__fakeStatus === 200 ? { choices: [{message:{content:'收到'}}], usage:{prompt_tokens:1,completion_tokens:1}, model:body.model }
            : { error: { message: 'deliberate echo ' + ${JSON.stringify(FAKE_KEY)} } };
          return new Response(JSON.stringify(data), { status: window.__fakeStatus, headers: {'Content-Type':'application/json'} });
        };
      })()`);
      await p.type("#keyIn", FAKE_KEY);
      await p.click('[data-act="test"]');
      const ok = await waitState(p, "window.fgm.getState().tested === true", 10000);
      const safe = await p.eval("window.__fakeRequests");
      check(ok && safe.length === 2, "界面测试连接经假 fetch 发文字和看图各一次", safe);
      check(safe.every(r => r.hasBearer && !r.keyInUrl && !r.keyInBody && !r.hasMeta), "Key 只在鉴权头，URL/正文/meta 不含 Key");
      check(safe.some(r => r.hasImage) && safe.every(r => r.url === "https://api.deepseek.com/chat/completions"), "看图请求含图片且只指向 DeepSeek 官方地址");
      await p.click("#helpBox summary");
      const help = await p.text("#helpBox");
      check(/注册/.test(help) && /充值/.test(help) && /复制 Key/.test(help) && /https:\/\/platform\.deepseek\.com/.test(help), "还没有 Key 含注册、充值、复制三步和厂商链接");
      check(/按 58 篇样本、用价格较低的模型估/.test(help) && /大约 .+ 至 .+ 元/.test(help) && /不是实测/.test(help), "预计花费写明口径、范围及估算性质");
      check(p.requests.every(r => r.url.startsWith("data:") || new URL(r.url).origin === new URL(server.url).origin), "浏览器网络层没有真实外部请求", `${p.requests.length} 个本机资源请求`);
      await p.eval("window.__fakeStatus = 401");
      await p.click('[data-act="test"]');
      await waitState(p, "window.fgm.getState().tested === false && /Key 无效/.test(window.fgm.getState().testRes?.msg || '')", 10000);
      const err = await state(p);
      check(/Key 无效.*改 Key/.test(err.testRes?.msg || "") && !err.testRes?.msg.includes(FAKE_KEY), "401 显示中文处理办法且不回显 Key", err.testRes?.msg);
      await p.shot(`${name}-B02-deepseek-fake-error.png`);
      fs.writeFileSync(path.join(OUT, `${name}-B02-fake-fetch.json`), JSON.stringify({ note: "仅保存脱敏布尔值和模型名；合成 Key 不写入证据", requests: safe, errorMessage: err.testRes?.msg }, null, 2));
    });

    await closePage(p); p = null;
    p = await newPage(server.url + BASE_QUERY); await p.waitForReady();
    await scenario("B03", "AC19/AC49/AC50", "处理中设置锁、停止继续、改 Key 确认、刷新恢复且已完成篇不重做", async () => {
      await selectMockAndTest(p);
      await upload(p, data.files);
      await p.type("#mockDelay", "180");
      await start(p);
      await nav(p, 1);
      check(await p.eval("[...document.querySelectorAll('#step1 select')].length === 2 && [...document.querySelectorAll('#step1 select')].every(x => x.disabled) && document.querySelector('#keyIn').disabled && document.querySelector('[data-act=\\\"keyClear\\\"]').disabled"), "处理中厂商、模型、Key、清除均锁定");
      check(/处理结束后才能修改/.test(await p.text("#step1")), "锁定旁有 PRD 原因");
      await p.eval("document.querySelector('#keyIn').value='programmatic-change'; document.querySelector('#keyIn').dispatchEvent(new Event('input',{bubbles:true}))");
      check(await p.eval("JSON.parse(localStorage.getItem('fgm.settings.v1')).key === " + JSON.stringify(FAKE_KEY)), "程序触发输入也不能绕过设置锁");
      await nav(p, 3);
      await waitState(p, "window.fgm.getRun().done >= 1", 30000);
      await p.click('[data-act="stop"]');
      await waitState(p, "window.fgm.getRun().status === 'stopped' && window.fgm.getRun().inflight === 0", 30000);
      await p.wait(180);
      const stopped = await run(p);
      await p.wait(500);
      check((await run(p)).requests === stopped.requests, "停止且均在途返回后请求数不再增加", `${stopped.requests} 次`);
      check(stopped.done >= 1 && Object.keys(stopped.cards).length >= stopped.done, "已出的要点卡片保留");
      check(/已停止/.test(await p.text("#step3")), "处理屏显示已停止");
      await p.shot(`${name}-B03-stopped.png`);
      await nav(p, 1); await p.type("#keyIn", FAKE_KEY + "-RESUMED"); await nav(p, 3);
      await p.click('[data-act="resume"]');
      await waitState(p, "/新的模型处理/.test(document.querySelector('#modalBox')?.textContent || '')", 5000);
      const beforeCancel = (await run(p)).requests;
      await p.clickText("#modalBox button", "取消");
      check((await run(p)).requests === beforeCancel && (await run(p)).status === "stopped", "继续前提示改模型/单价，取消不发请求");
      await p.click('[data-act="resume"]'); await p.clickText("#modalBox button", "确定");
      await waitState(p, "window.fgm.getRun().status === 'running'", 5000);
      const beforeReload = await run(p);
      const completed = Object.fromEntries(beforeReload.items.filter(x => x.proc === "done").map(x => [x.id, x.requestAttempts]));
      await p.reload(1200); await p.waitForReady();
      check((await state(p)).step === 3 && /页面被重新加载过/.test((await p.toasts()).map(x => x.text).join("\n")), "处理中刷新后回到处理并提示重新加载");
      for (const [id] of Object.entries(completed)) check(await p.eval(`!!window.fgm.card(${JSON.stringify(id)})`), `刷新后已完成卡片仍在：${id}`);
      await finishCards(p);
      const after = await run(p);
      check(Object.entries(completed).every(([id, n]) => after.items.find(x => x.id === id)?.requestAttempts === n), "刷新前已完成篇没有重新请求");
      await p.shot(`${name}-B03-restored-finished.png`);
    });

    await scenario("B04", "AC05/AC21/P48/AC56/AC70", "五项卡片、英文翻译、独立原文比对、篡改后刷新变未核实", async () => {
      const cards = await run(p);
      check(Object.keys(cards.cards).length === 10, "10 篇各有一张卡片");
      for (const [id, card] of Object.entries(cards.cards)) {
        check(card.items.length === 5, `卡片五项：${id}`);
        for (const [i, item] of card.items.entries()) {
          if (item.notFound) continue;
          const found = await p.eval(`window.fgm.docText(${JSON.stringify(id)}, ${item.page}).then(t => (t || '').replace(/\\s+/g, ' ').includes(${JSON.stringify(item.quote)}))`);
          check(item.verified && found, `独立比对原文：${id} 第 ${i + 1} 项`);
        }
      }
      const englishId = (await state(p)).files.find(f => f.name.startsWith("W07_"))?.id;
      const english = await p.eval(`window.fgm.card(${JSON.stringify(englishId)})`);
      check(english.items.filter(x => !x.notFound).every(x => x.translationAI && x.translation && /[A-Za-z]/.test(x.quote)), "英文摘录保留原文且附 AI 翻译");
      check(/AI 翻译/.test(await p.text("#step3")) && /AI 生成/.test(await p.text("#step3")), "卡片区域有 AI 生成和 AI 翻译标识");
      const tamperId = (await state(p)).files.find(f => f.name.startsWith("W01_"))?.id;
      const original = await p.eval(`window.fgm.card(${JSON.stringify(tamperId)}).items[1].quote`);
      await p.eval(`(async () => {
        const id = ${JSON.stringify(tamperId)};
        const db = await new Promise((res, rej) => { const r = indexedDB.open('fgm.v1'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const tx = db.transaction('state', 'readwrite'), os = tx.objectStore('state');
        const row = await new Promise((res, rej) => { const r = os.get('card:' + id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        row.v.items[1].quote = '这句话是测试者故意写入，原文不存在。';
        os.put(row); await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); db.close();
      })()`);
      await p.reload(1200); await p.waitForReady();
      const changed = await p.eval(`window.fgm.card(${JSON.stringify(tamperId)}).items[1]`);
      check(changed.verified === false && changed.status === "未核实", "改本机存储的一条摘录后刷新，程序重新核实并标未核实", changed.status);
      check(!original.includes("测试者故意写入"), "测试输入确实不同于原摘录");
      await p.shot(`${name}-B04-tampered-unverified.png`);
    });

    await scenario("B05", "AC06/AC08/AC34/AC58/AC59/AC62/AC77", "确认屏默认路径、同版本、移动/新建主题、剔除、方向、仅一篇禁用", async () => {
      await p.click("#btnNext");
      await waitState(p, "window.fgm.getState().step === 4 && window.fgm.getAnalysis().grouping.status === 'done'", 30000);
      let a = await analysis(p);
      const assigned = a.topics.flatMap(t => t.docs);
      check(assigned.length === 10 && new Set(assigned).size === 10, "每篇恰好归入一个主题");
      check(a.versions.some(x => x[0].startsWith("W01_") && x[1].startsWith("W02_")) && a.versions.some(x => x[0].startsWith("W03_") && x[1].startsWith("W05_")), "W01/W02、W03/W05 均提示同版本", a.versions);
      check(/疑似同一研究的不同版本/.test(await p.text("#step4")), "同版本提示在确认屏可见且不自动合并");
      check(/三件事都可以不改/.test(await p.text("#step4")) && /确认，生成缺口/.test(await p.text("#step4")), "三项默认值与不改就继续的按钮");
      check(await p.eval("document.querySelector('#directionIn').placeholder.includes('某一项技术在国内某个行业里的效果')"), "研究方向旁有 PRD 示例");
      const ids = (await state(p)).files.map(f => f.id);
      for (const id of ids.slice(1)) { await p.check(`[data-bind="analysisExclude"][data-id="${id}"]`, false); await p.wait(80); }
      a = await analysis(p);
      check(a.included.length === 1 && !a.canConfirm.ok && /至少要有 2 篇/.test(a.canConfirm.reason), "处理后只纳入 1 篇时确认不可点并写原因", a.canConfirm);
      for (const id of ids.slice(1)) { await p.check(`[data-bind="analysisExclude"][data-id="${id}"]`, true); await p.wait(80); }
      a = await analysis(p);
      const fileRows = (await state(p)).files;
      const byName = Object.fromEntries(fileRows.map(f => [f.name.split("_")[0], f.id]));
      const nameOf = id => fileRows.find(f => f.id === id)?.name;
      const a1 = byName.A1, a2 = byName.A2;
      const oldTopic = a.topics.find(t => t.docs.includes(nameOf(a1)));
      const target = a.topics.find(t => t.id !== oldTopic?.id);
      check(!!oldTopic && !!target && oldTopic.docs.length >= 2, "测试数据提供将清空的原主题", oldTopic);
      await p.setSelect(`[data-bind="analysisMove"][data-id="${a1}"]`, target.id); await p.wait(150);
      await p.setSelect(`[data-bind="analysisMove"][data-id="${a2}"]`, "__new");
      await p.type("#newTopicName", "就业质量新主题");
      await p.clickText("#modalBox button", "确定"); await p.wait(250);
      a = await analysis(p);
      const madeId = a.topics.find(t => t.userMade && t.name === "就业质量新主题")?.id;
      const remaining = oldTopic.docs.filter(n => n !== nameOf(a1) && n !== nameOf(a2));
      for (const n of remaining) {
        const id = fileRows.find(f => f.name === n)?.id;
        await p.setSelect(`[data-bind="analysisMove"][data-id="${id}"]`, madeId); await p.wait(150);
      }
      a = await analysis(p);
      check(!a.topics.some(t => t.id === oldTopic.id), "原主题清空后自动消失");
      check(a.topics.some(t => t.id === madeId && t.count === oldTopic.docs.length - 1), "可新建主题并移入文献");
      check(a.topics.flatMap(t => t.docs).filter(n => n === nameOf(a1)).length === 1, "移动后一篇只属于一个主题");
      await p.type("#directionIn", "人工智能对制造业就业质量的影响");
      check((await analysis(p)).direction === "人工智能对制造业就业质量的影响", "完整研究方向逐字保存");
      await p.check(`[data-bind="analysisExclude"][data-id="${a1}"]`, false); await p.wait(100);
      await p.check(`[data-bind="analysisExclude"][data-id="${a2}"]`, false); await p.wait(150);
      a = await analysis(p);
      check(a.excluded.some(n => n.startsWith("A1_")) && a.excluded.some(n => n.startsWith("A2_")), "确认前剔除指定两篇");
      await p.shot(`${name}-B05-confirm.png`);
    });

    await scenario("B06", "AC07/AC38/AC43/AC60", "一次确认连续生成；缺口两篇已核实、N、类型、排序和中间状态", async () => {
      await p.type("#mockDelay", "300");
      const before = await analysis(p);
      await p.click('[data-act="analysisConfirm"]');
      const gapShown = await waitState(p, "window.fgm.getState().step === 5 && !!document.querySelector('#genGapBox')", 10000);
      check(gapShown && /正在生成缺口.*预计/.test(await p.text("#step5")), "生成缺口期间显示状态和预计等待");
      await p.shot(`${name}-B06-generating-gap.png`);
      const topicShown = await waitState(p, "!!document.querySelector('#genTopicBox')", 15000);
      check(topicShown && (await state(p)).step === 5, "缺口完成后自动生成选题且仍停第 5 步");
      await p.shot(`${name}-B06-generating-topics.png`);
      await waitState(p, "window.fgm.getAnalysis().phase === 'done'", 30000);
      const a = await analysis(p);
      check(a.gaps.length >= 1 && a.topicList.length >= 1 && a.requestsByPhase.gap === (before.requestsByPhase.gap || 0) + 1 && a.requestsByPhase.topic === (before.requestsByPhase.topic || 0) + 1, "中间无需再次操作，缺口和选题各自动调用一次");
      const cardsNow = (await run(p)).cards;
      check(a.gaps.every(g => g.supportCount >= 2 && g.quotes.every(q => {
        const source = cardsNow[q.docId]?.items?.[q.itemIndex];
        return !!source && source.verified === true && source.quote === q.quote && source.page === q.page;
      })), "每条缺口至少两篇；逐条回到源卡片确认摘录已核实且文字页码一致");
      check(a.gaps.every(g => g.N === 8 && GAP_TYPES.includes(g.type)), "每条缺口类型属于六种并写基于本次 8 篇");
      check(a.gaps.every((g, i, all) => !i || all[i - 1].supportCount >= g.supportCount), "缺口按有效支撑文献数降序");
      const refs = JSON.stringify(a.gaps) + JSON.stringify(a.topicList);
      const excludedIds = (await state(p)).files.filter(f => f.name.startsWith("A1_") || f.name.startsWith("A2_")).map(f => f.id);
      check(excludedIds.every(id => !refs.includes(JSON.stringify(id).slice(1, -1))), "缺口和选题不引用被剔除的两篇");
      check(/AI 生成/.test(await p.text("#step5")) && /基于本次 8 篇文献/.test(await p.text("#step5")), "缺口和主题区域有 AI 标识及范围");
      await p.shot(`${name}-B06-gaps.png`);
    });

    await scenario("B07", "AC13/AC35/AC74", "从卡片、缺口、选题抽 5 条真实点击，正确文件/页码并标亮", async () => {
      const files = (await state(p)).files;
      const picks = [];
      for (const f of [files[2], files[3]]) {
        const card = await p.eval(`window.fgm.card(${JSON.stringify(f.id)})`);
        const i = card.items.findIndex((x, i) => i !== 1 && x.verified && !x.notFound);
        picks.push({ kind: "card", id: f.id, page: card.items[i].page, selector: `[data-act="seeQuote"][data-id="${f.id}"][data-i="${i}"]` });
      }
      const a = await analysis(p);
      for (const [gi, qi] of [[0, 0], [Math.min(1, a.gaps.length - 1), 0]]) {
        const q = a.gaps[gi].quotes[qi];
        picks.push({ kind: "gap", id: q.docId, page: q.page, selector: `[data-act="seeAnalysis"][data-list="gap:${gi}"][data-i="${qi}"]` });
      }
      const t = a.topicList[0];
      picks.push({ kind: "topic", id: t.quotes[0].docId, page: t.quotes[0].page, selector: `[data-act="seeAnalysis"][data-list="topic:${t.id}"][data-i="0"]` });
      for (const [i, pick] of picks.entries()) {
        await nav(p, pick.kind === "card" ? 3 : pick.kind === "gap" ? 5 : 6);
        await openAndVerify(p, pick.selector, pick.id, pick.page, `${pick.kind} 证据跳页标亮 ${i + 1}/5`, i === 0 || i === 2 || i === 4 ? `B07-${pick.kind}-reader` : null);
      }
      fs.writeFileSync(path.join(OUT, `${name}-B07-evidence-picks.json`), JSON.stringify(picks, null, 2));
    });

    await scenario("B08", "AC10/AC11/AC12/AC38/AC61/AC70", "候选七项、2 篇 3 条、研究思路、程序评分、排序和规则", async () => {
      await nav(p, 6);
      const a = await analysis(p);
      check(a.topicList.length >= 3 && a.topicList.length <= 5, "正常模拟主线有 3 至 5 个候选", a.topicList.length);
      const topicSourceCards = (await run(p)).cards;
      for (const t of a.topicList) {
        check(t.quotes.length >= 3 && t.supportCount >= 2 && t.quotes.every(q => {
          const source = topicSourceCards[q.docId]?.items?.[q.itemIndex];
          return !!source && source.verified === true && source.quote === q.quote && source.page === q.page;
        }), `${t.id} 至少 2 篇 3 条，且逐条回源卡片确认已核实`);
        const expectedSupport = t.supportCount >= 3 ? (t.quotes.length >= 5 ? 5 : 4) : (t.quotes.length >= 4 ? 3 : 2);
        const expectedTotal = Math.round((t.novelty * .35 + t.value * .35 + expectedSupport * .30) * 10) / 10;
        check(t.support === expectedSupport && t.total === expectedTotal, `${t.id} 文献支撑和 35/35/30 总分按 PRD 手算一致`, `${t.support}/${t.total}`);
        check(t.ideas.length === 3 && t.ideas.every(x => x.text), `${t.id} 研究思路三部分齐全`);
      }
      check(a.topicList.every((t, i, all) => t.rank === i + 1 && (!i || all[i - 1].total >= t.total)), "候选按总分降序且排名连续");
      const fields = await p.eval("[...document.querySelectorAll('#step6 details.topic')].map(d => [...d.querySelectorAll('dt')].map(x => x.textContent))");
      check(fields.length === a.topicList.length && fields.every(x => JSON.stringify(x) === JSON.stringify(TOPIC_FIELDS)), "每个候选恰有 PRD 七项且无空标签", fields);
      const text = await p.text("#step6");
      check(/AI 评分/.test(text) && /评分规则/.test(text) && /文献支撑（由程序按规则算，不由模型打）/.test(text), "分数旁有 AI 评分和程序评分规则");
      check(/来自某篇文献的做法/.test(text) && /AI 的推测/.test(text) && /研究思路提示/.test(text) && /AI 生成/.test(text), "研究思路标明文献出处或 AI 推测并带 AI 标识");
      await p.eval("document.querySelectorAll('#step6 details.topic').forEach(x => x.open = true)");
      await p.shot(`${name}-B08-topics.png`);
    });

    await scenario("B09", "AC36/AC60/AC78", "改方向只重算后半段；重算防重复；上传屏锁定", async () => {
      await nav(p, 4);
      const cardsBefore = JSON.stringify((await run(p)).cards), cardRequests = await cardRequestCount(p);
      const a0 = await analysis(p);
      await p.type("#directionIn", "重算后的制造业就业方向");
      check((await analysis(p)).dirty, "改确认内容后标记待重算");
      await p.type("#mockDelay", "180");
      await p.click('[data-act="analysisConfirm"]');
      const busy = await waitState(p, "window.fgm.getAnalysis().busy && window.fgm.getState().step === 5", 5000);
      await nav(p, 4);
      check(busy && /正在重算/.test(await p.text("#step4")) && await p.eval("document.querySelector('[data-act=\\\"analysisConfirm\\\"]').disabled"), "重算中确认按钮不可点并写正在重算");
      await waitState(p, "window.fgm.getAnalysis().phase === 'done'", 30000);
      const a1 = await analysis(p);
      check(JSON.stringify((await run(p)).cards) === cardsBefore && await cardRequestCount(p) === cardRequests, "重算后卡片逐字不变且没有新增卡片请求");
      check(a1.requestsByPhase.gap === a0.requestsByPhase.gap + 1 && a1.requestsByPhase.topic === a0.requestsByPhase.topic + 1 && a1.requestsByPhase.group === a0.requestsByPhase.group, "只新增缺口和选题请求，不重新归类");
      await nav(p, 2);
      check(await p.eval("!document.querySelector('#fileIn') && [...document.querySelectorAll('[data-bind=\\\"chk\\\"]')].every(x => x.disabled)"), "缺口生成后不能追加文件或改勾选");
      check(/要增减纳入的文献.*确认/.test(await p.text("#step2")), "上传屏写明回确认增减");
      await p.shot(`${name}-B09-upload-locked.png`);
    });

    await scenario("B10", "ER49/AC69", "重算缺口失败保留旧结果和卡片，重试从缺口继续", async () => {
      await nav(p, 4);
      const a0 = await analysis(p), oldGaps = JSON.stringify(a0.gaps), cards = JSON.stringify((await run(p)).cards);
      await p.setSelect("#mockPhaseKind", "gap"); await p.setSelect("#mockPhase", "error");
      await p.type("#directionIn", "触发缺口失败的重算");
      await p.click('[data-act="analysisConfirm"]');
      await waitState(p, "window.fgm.getAnalysis().phase === 'gap-failed'", 30000);
      const failed = await analysis(p);
      check(failed.fail?.step === "gap" && failed.requestsByPhase.gap === a0.requestsByPhase.gap + 4, "缺口接口持续错误自动重试 3 次后失败", failed.fail);
      check(JSON.stringify(failed.gaps) === oldGaps && JSON.stringify((await run(p)).cards) === cards, "重算失败时上一次缺口和卡片仍在");
      check(/生成缺口失败.*重试/.test(await p.text("#step5")), "页面说明失败步骤并给重试");
      await p.shot(`${name}-B10-gap-failed.png`);
      const cardRequestsBeforeRetry = await cardRequestCount(p);
      await p.setSelect("#mockPhase", "");
      await p.click('[data-act="analysisRetry"]');
      await waitState(p, "window.fgm.getAnalysis().phase === 'done'", 30000);
      const done = await analysis(p);
      const cardRequestsAfter = await cardRequestCount(p);
      check(done.requestsByPhase.group === a0.requestsByPhase.group && cardRequestsAfter === cardRequestsBeforeRetry && JSON.stringify((await run(p)).cards) === cards, "恢复后不重做归类或卡片");
      check(done.requestsByPhase.gap === failed.requestsByPhase.gap + 1 && done.phase === "done", "清除错误后重试成功");
    });

    await scenario("B11", "ER49/AC61/AC69", "选题失败保留缺口且只重试选题；候选不足显示原因和三个办法", async () => {
      await nav(p, 4);
      const a0 = await analysis(p);
      await p.setSelect("#mockPhaseKind", "topic"); await p.setSelect("#mockPhase", "error");
      await p.type("#directionIn", "触发选题失败的重算");
      await p.click('[data-act="analysisConfirm"]');
      await waitState(p, "window.fgm.getAnalysis().phase === 'topic-failed'", 30000);
      const failed = await analysis(p);
      check(failed.gaps.length > 0 && failed.topicList.length > 0 && /生成候选选题失败|重算候选选题失败/.test(await p.text("#step5")), "选题失败时缺口清单和上一次选题仍保留");
      check(failed.requestsByPhase.topic === a0.requestsByPhase.topic + 4, "选题持续错误自动重试 3 次");
      await p.setSelect("#mockPhase", "");
      await p.click('[data-act="analysisRetry"]');
      await waitState(p, "window.fgm.getAnalysis().phase === 'done'", 30000);
      const retried = await analysis(p);
      check(retried.requestsByPhase.gap === failed.requestsByPhase.gap && retried.requestsByPhase.topic === failed.requestsByPhase.topic + 1, "选题重试不重复缺口请求");
      await nav(p, 4);
      await p.setSelect("#mockPhase", "topics-few"); await p.type("#directionIn", "只保留一个合格候选的重算");
      await p.click('[data-act="analysisConfirm"]'); await waitState(p, "window.fgm.getAnalysis().phase === 'done'", 30000);
      await nav(p, 6);
      check((await analysis(p)).topicList.length === 1 && /这次只生成了 1 个候选选题/.test(await p.text("#step6")), "合格候选只有 1 个时如实显示");
      check(/回到「确认」减少剔除/.test(await p.text("#step6")) && /调整「我的研究方向」/.test(await p.text("#step6")) && /补充文献以后再来/.test(await p.text("#step6")), "候选不足给出 PRD 三个办法");
      await p.shot(`${name}-B11-one-topic.png`);
    });

    await scenario("B12", "AC60/AC61", "空缺口：说明 N 和三个办法，不发选题请求", async () => {
      await reset(p);
      await p.setSelect("#mockPhaseKind", "gap"); await p.setSelect("#mockPhase", "gaps-empty");
      await selectMockAndTest(p); await upload(p, data.files.slice(0, 3)); await start(p); await finishCards(p);
      await p.jsClick("#btnNext");
      await waitState(p, "window.fgm.getState().step === 4 && window.fgm.getAnalysis().grouping.status === 'done'", 30000);
      const before = await analysis(p);
      await waitState(p, "!!document.querySelector('[data-act=\\\"analysisConfirm\\\"]') && !document.querySelector('[data-act=\\\"analysisConfirm\\\"]').disabled", 5000);
      await p.jsClick('[data-act="analysisConfirm"]');
      await waitState(p, "window.fgm.getAnalysis().phase === 'done' && Array.isArray(window.fgm.getAnalysis().gaps) && Array.isArray(window.fgm.getAnalysis().topicList)", 30000);
      await waitState(p, "!!document.querySelector('#gapsEmpty')", 5000);
      const a = await analysis(p), text = await p.text("#step5");
      check(a.gaps.length === 0 && a.topicList.length === 0 && (a.requestsByPhase.topic || 0) === (before.requestsByPhase.topic || 0), "空缺口得到空候选且没有发选题请求");
      check(/按这次纳入的 3 篇文献，没有找到有 2 篇以上文献支撑的研究缺口/.test(text), "空结果写明本次 N 和证据门槛");
      check(/回到「确认」减少剔除/.test(text) && /调整「我的研究方向」/.test(text) && /补充文献以后再来/.test(text), "空结果列出三个可试办法");
      await p.shot(`${name}-B12-empty-gaps.png`);
    });

    await scenario("B13", "AC69/ER48/ER50/P25", "低证据超过四成提示；不相关默认剔除和全部恢复", async () => {
      await reset(p);
      await p.setSelect("#mockScenario", "one-verified");
      await p.setSelect("#mockPhaseKind", "group"); await p.setSelect("#mockPhase", "irrelevant");
      await selectMockAndTest(p); await upload(p, data.files.slice(0, 3)); await start(p); await finishCards(p);
      await p.jsClick("#btnNext");
      await waitState(p, "window.fgm.getState().step === 4 && window.fgm.getAnalysis().grouping.status === 'done'", 30000);
      check(await waitState(p, "!!document.querySelector('#lowBox') && !!document.querySelector('#irrelevantBox')", 5000), "确认屏已实际渲染低证据和不相关提示");
      let a = await analysis(p);
      check(Object.values((await run(p)).cards).every(c => c.tooFewEvidence && c.verifiedCount === 1), "每篇仅 1 条核实，自动重请求后仍标能用的证据太少");
      check(/有 2 篇文献可信证据太少，建议换模型后再试/.test(await p.text("#step4")), "不相关篇剔除后，当前纳入 2 篇均为低证据，提示篇数准确");
      check(a.excluded.length === 1 && /全部恢复纳入/.test(await p.text("#step4")), "模型标不相关的一篇默认剔除且有恢复入口", a.excluded);
      check(/因标记为不相关而没有纳入/.test(await p.text("#step4")), "剔除行写明不相关原因");
      await p.shot(`${name}-B13-low-irrelevant.png`);
      await p.jsClick('[data-act="restoreAll"]');
      await waitState(p, "window.fgm.getAnalysis().included.length === 3", 5000);
      a = await analysis(p);
      check(a.included.length === 3, "全部恢复纳入后 3 篇都恢复");
      await p.jsClick('[data-act="lowOk"]');
      await waitState(p, "!document.querySelector('#lowBox')", 5000);
      check(!await p.visible("#lowBox"), "低证据提示可以点继续收起");
    });

    await scenario("B14", "AC19/AC25/AC47/AC57/AC69", "处理屏超时/空/格式错/接口错/限流/断网；单篇重试成功与持续失败跳过", async () => {
      await reset(p);
      await selectMockAndTest(p);
      await upload(p, [data.files[2], data.files[5], data.files[3], data.files[6], data.files[7], data.files[8]]);
      await p.type("#mockFile", "N06:timeout,A9:empty,W03:invalid-format,A1:error,A2:quota,A3:network");
      await start(p);
      await waitState(p, "window.fgm.getRun().status === 'finished'", 60000);
      let r = await run(p);
      const byPrefix = prefix => r.items.find(x => x.name.startsWith(prefix + "_"));
      for (const [prefix, re] of [["N06", /超时|180 秒/], ["A9", /空|不合格/], ["W03", /格式|不合格/], ["A1", /接口报错/], ["A2", /调用次数|限制/], ["A3", /网络断开/]]) {
        const it = byPrefix(prefix);
        check(it?.proc === "fail" && it.requestAttempts === 4 && re.test(it.fail?.message + it.fail?.advice), `${prefix} 四次尝试后单篇失败且有中文说明`, it?.fail);
      }
      check(Object.keys(r.cards).length === 0, "六次不合格结果均未显示成卡片");
      await p.shot(`${name}-B14-six-errors.png`);
      await p.type("#mockFile", "N06:timeout,A9:empty,W03:invalid-format,A2:quota,A3:network");
      const before = await cardRequestCount(p);
      const attemptsBefore = Object.fromEntries(r.items.map(x => [x.id, x.requestAttempts]));
      await p.click(`[data-act="retry"][data-id="${byPrefix("A1").id}"]`);
      await waitState(p, `window.fgm.getRun().items.find(x => x.name.startsWith('A1_'))?.proc === 'done'`, 30000);
      r = await run(p);
      const a1id = r.items.find(x => x.name.startsWith("A1_"))?.id;
      check(await cardRequestCount(p) === before + 2 && r.items.find(x => x.id === a1id)?.proc === "done" && r.items.every(x => x.id === a1id || x.requestAttempts === attemptsBefore[x.id]), "清除单篇故障后只重试该篇并成功（卡片、英文翻译各 1 次；其它篇请求数不变）");
      await p.click(`[data-act="retry"][data-id="${byPrefix("A2").id}"]`);
      await waitState(p, `window.fgm.getRun().items.find(x => x.name.startsWith('A2_'))?.retries === 1 && window.fgm.getRun().items.find(x => x.name.startsWith('A2_'))?.proc === 'fail'`, 30000);
      r = await run(p);
      const quota = r.items.find(x => x.name.startsWith("A2_"));
      check(r.canSkip[quota.id], "持续失败重试一次后出现不带它继续");
      await p.click(`[data-act="skip"][data-id="${quota.id}"]`);
      check((await run(p)).items.find(x => x.id === quota.id)?.skip === true, "不带它继续保留失败标记且不影响其它篇");
      await p.shot(`${name}-B14-retry-skip.png`);
    });

    await scenario("B15", "AC67/P10/P40", "恶意模拟模型输出在卡片/缺口/选题中只按纯文本显示", async () => {
      const xss = await p.eval(`(async () => {
        window.__xss = 0;
        const payload = '<img src=x onerror="window.__xss=1">恶意文字';
        const { createAnalysis } = await import('./app/core/analysis.js');
        const { createTopicsScreen } = await import('./app/ui/topics-screen.js');
        const { createGapsScreen } = await import('./app/ui/gaps-screen.js');
        const { cardHtml } = await import('./app/ui/card-view.js');
        const names = ['X1_甲_恶意测试_2024.pdf', 'X2_乙_恶意测试_2023.pdf'];
        const card = id => ({ items: ['研究问题','数据或材料','方法','主要结论','作者自己提到的不足与未来方向'].map((item, i) => ({ item, text: payload + '概括', quote: '原文' + id + '-' + i, page: 1, verified: true, notFound: false })) });
        const docs = names.map((name, i) => ({ id: 'x' + (i + 1), name, card: card(i + 1) }));
        const model = { provider: 'mock', calls: [], async chat(req) {
          const phase = req.meta.phase; this.calls.push({ phase });
          let content;
          if (phase === 'group') content = JSON.stringify({ topics: [{ name: '恶意主题' + payload, docs: names.map(n => n.replace(/\\.pdf$/, '')), conclusions: [{ text: payload, key: names[0].replace(/\\.pdf$/, ''), item: 4 }] }], irrelevant: [] });
          else if (phase === 'gap') content = JSON.stringify({ gaps: [{ topic: 't1', text: '恶意缺口' + payload, type: '方法或数据的不足', quotes: ['Q1','Q2','Q6'] }] });
          else content = JSON.stringify({ topics: [{ gap: 'g1', title: '恶意选题' + payload, question: '恶意问题' + payload, noveltyText: '新意' + payload, valueText: '价值' + payload, risks: '风险' + payload, quotes: ['Q1','Q2','Q6'], novelty: 4, noveltyReason: '理由', value: 4, valueReason: '理由', rankReason: '排序理由', ideas: [{text:'思路' + payload,quote:'Q1'},{text:'推测',quote:null},{text:'难点',quote:'Q2'}] }] });
          return { ok: true, content, usage: {inputTokens:1,outputTokens:1}, elapsedMs: 1, model: 'fake-xss' };
        } };
        const a = createAnalysis({ model, retryDelaysMs: [1,1,1] });
        a.setDocs(docs); await a.group(); a.confirm();
        for (let i = 0; i < 100 && a.state().phase !== 'done'; i++) await new Promise(r => setTimeout(r, 20));
        const frame = { act() {}, bind() {}, renderStep() {}, renderFoot() {}, renderTop() {}, toast() {} };
        const ctx6 = { S: {started:true,step:6}, frame };
        const ctx5 = { S: {started:true,step:5}, frame };
        document.querySelector('#step6').innerHTML = createTopicsScreen(ctx6, {a}).render();
        document.querySelector('#step5').innerHTML = createGapsScreen(ctx5, {a}).render();
        document.querySelector('#step4').innerHTML = cardHtml({name:names[0],proc:'已完成',verifiedCount:5}, docs[0].card, {fileId:'x1'});
        for (const el of document.querySelectorAll('.step')) { el.style.display = 'none'; el.classList.remove('active'); }
        const show = document.querySelector('#step6'); show.style.display = 'block'; show.classList.add('active');
        return { phase: a.state().phase, textFound: document.querySelector('#step6').textContent.includes(payload) && document.querySelector('#step5').textContent.includes(payload) && document.querySelector('#step4').textContent.includes(payload),
          executableNodes: document.querySelectorAll('#step4 img, #step4 script, #step4 [onerror], #step5 img, #step5 script, #step5 [onerror], #step6 img, #step6 script, #step6 [onerror]').length,
          fired: window.__xss, topics: a.state().topics.length, gaps: a.state().gaps.length };
      })()`);
      check(xss.phase === "done" && xss.topics === 1 && xss.gaps === 1, "恶意内容确实经过模拟模型解析和缺口/选题流程", xss);
      check(xss.textFound, "恶意标记在三类区域以可见纯文本存在");
      check(xss.executableNodes === 0 && xss.fired === 0, "没有生成 img/script/onerror，也没有执行 payload", xss);
      check(p.requests.every(r => r.url.startsWith("data:") || new URL(r.url).origin === new URL(server.url).origin), "全流程没有第三方脚本或外部网络请求");
      await p.shot(`${name}-B15-xss-plaintext.png`);
      fs.writeFileSync(path.join(OUT, `${name}-B15-xss.json`), JSON.stringify(xss, null, 2));
    });
  } catch (e) {
    log("RUNNER-ERROR " + (e?.stack || e));
    summary.runnerError = String(e?.message || e);
  } finally {
    summary.finishedAt = new Date().toISOString();
    summary.pass = results.filter(x => x.ok).length;
    summary.fail = results.filter(x => !x.ok).length;
    summary.checksPass = results.flatMap(x => x.checks).filter(x => x.ok).length;
    summary.checksFail = results.flatMap(x => x.checks).filter(x => !x.ok).length;
    summary.console = pages.flatMap(x => x.errors());
    summary.network = [...new Set(pages.flatMap(x => x.requests.map(r => r.url)))];
    fs.writeFileSync(path.join(OUT, `${name}-browser-results.json`), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n", "utf8");
    fs.writeFileSync(path.join(OUT, `${name}-network.txt`), summary.network.join("\n") + "\n", "utf8");
    fs.writeFileSync(path.join(OUT, `${name}-console.txt`), summary.console.join("\n") + (summary.console.length ? "\n" : "（没有控制台错误和警告）\n"), "utf8");
    for (const pg of pages) { try { await browser.closePage(pg); } catch { /* 已关闭 */ } }
    await browser.close();
    server.stop();
    log(`SUMMARY cases PASS=${summary.pass} FAIL=${summary.fail}; checks PASS=${summary.checksPass} FAIL=${summary.checksFail}; console=${summary.console.length}`);
    fs.writeFileSync(path.join(OUT, `${name}-browser.log`), logLines.join("\n") + "\n", "utf8");
  }
  return summary;
}

const data = makeSmallPdfs();
const all = [];
for (const name of browsers) all.push(await runBrowser(name, data));
fs.writeFileSync(path.join(OUT, "browser-summary.json"), JSON.stringify({ ranAt: new Date().toISOString(), browsers: all.map(x => ({ browser: x.browser, product: x.product, pass: x.pass, fail: x.fail, checksPass: x.checksPass, checksFail: x.checksFail, consoleErrors: x.console?.length })) }, null, 2));
process.exitCode = all.some(x => x.fail || x.runnerError || x.console?.length) ? 1 : 0;
