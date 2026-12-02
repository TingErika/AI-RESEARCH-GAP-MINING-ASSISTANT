/* DeepSeek 官方接口的验证脚本（v0.1，第 2 步「接真厂商」；04 的 P1 规定的验证）。核心逻辑在这里，命令行入口在 run.js。

   做什么（依次）：
     ① 查模型列表，确认 deepseek-flash 和 deepseek-v4-pro 都在；
     ② 测试连接：文字模型一次、看图模型一次（和网页「测试连接」发的请求一样，core/connect.js）；
     ③ 用样本生成要点卡片：文字文献走和网页一样的流程（core/ 里的 pdf-text、process、card-prompt、card-parse、verify），
        记录每篇的用时、token 用量、费用、已核实的摘录条数和未核实的条数，卡片的全文写进结果；
        扫描件那一篇因为识别功能还没有做（第 5 步才做），只拿它的第 1 页画成图（render-page.js）做一次图像理解的调用，确认模型能看图，记下用量；
     ④ 费用折算：文字文献按「每页多少钱」从跑过的篇折算到 58 篇里 49 篇文字文献的页数；需识别的页按 04 的 P6 的每页 token 估计乘单价来算
        （这一部分是估算，结果里标明），最后给出「折算到 58 篇大约多少元」和「是否不超过 20 元」。
   5 篇样本（项目根 AI就业文献PDF/，只读）：中文 3 篇 A1（47 页，长）、N12（25 页，中）、N06（4 页，短），英文 1 篇 W07（15 页），
   扫描件 1 篇 N17（24 页，每页都是图）。这样页数从 4 到 47 都有。文字的篇可以用 --text 改成别的编号（例如按 04 的 P1 抽 16 篇中文加 3 篇英文）。
   花钱上限：累计费用（接口返回的用量乘单价，core/vendors.js 的单价表，按当时是高峰还是空闲时段）一到上限（默认 10 元）就停下来，
   不再发任何请求，结果里写明是因为到了上限。单次请求超时 180 秒。
   Key：从密钥文件读（写法 {"deepseek": {"apiKey": "..."}}）。任何时候都不把 Key 打印出来、不写进任何输出文件：日志里只记用量和状态码，
   输出写盘以前再把 Key 当字符串搜一遍，搜到就换成 ***。Key 是空的或还是占位文字时报「还没有放 Key」并退出。
   --dry-run：不发真实请求，用假的接口（fakeFetch）把整个流程走一遍，供开发自测。 */

import fs from "node:fs";
import path from "node:path";
import { createModel, listVendorModels, ModelError } from "../../web/app/core/model.js";
import { createMockCardModel } from "../../web/app/core/mock-cards.js";
import { buildTestRequests, classifyTestResult, describeTestResult } from "../../web/app/core/connect.js";
import { createPipeline, RUN_STATUS } from "../../web/app/core/process.js";
import { extractPdfText, classifyDocument } from "../../web/app/core/pdf-text.js";
import { CARD_SYSTEM, SUMMARY_SYSTEM, TRANSLATE_SYSTEM } from "../../web/app/core/card-prompt.js";
import { costOf } from "../../web/app/core/pricing.js";
import { priceTableFor, isPeakTime, beijingTimeText, SAMPLE_58, ESTIMATE_TOKENS, getVendor, visionModelOf } from "../../web/app/core/vendors.js";
import { renderPageToPng } from "./render-page.js";

export const DEFAULTS = Object.freeze({
  vendor: "deepseek",
  textModel: "deepseek-flash",
  budgetYuan: 10,
  capYuan: 20,
  timeoutMs: 180 * 1000,
  scanPage: 1,
  scanScale: 1.5,
});

/* 默认的 5 篇样本 */
export const DEFAULT_SAMPLES = Object.freeze({
  text: [
    { code: "A1", kind: "中文期刊论文", why: "47 页，长" },
    { code: "N12", kind: "中文期刊论文", why: "25 页，中等" },
    { code: "N06", kind: "中文期刊论文", why: "4 页，短" },
    { code: "W07", kind: "英文工作论文", why: "15 页" },
  ],
  scanned: { code: "N17", why: "扫描件，24 页，每一页都是图（识别功能第 5 步才做）" },
});

export class NoKeyError extends Error {
  constructor(message) { super(message); this.name = "NoKeyError"; }
}

const round2 = x => Math.round((Number(x) || 0) * 100) / 100;
const round4 = x => Math.round((Number(x) || 0) * 10000) / 10000;

/* 是不是占位文字（例如「你的Key」「sk-xxxx」「<在这里填>」「...」） */
export function isPlaceholderKey(k) {
  const s = String(k || "").trim();
  if (!s) return true;
  return /^(<|填|把|你的|这里|请|your|here|placeholder|xxx+|\.{3}|…)/i.test(s) || /^(sk-)?x{3,}$/i.test(s) || /请.*填|填.*这里/.test(s);
}

/* 从密钥文件的内容里读 Key。文件内容不是 JSON、没有 deepseek.apiKey、是空的或占位文字，都报「还没有放 Key」 */
export function readKeyText(text) {
  let obj;
  try { obj = JSON.parse(String(text)); } catch { throw new NoKeyError("还没有放 Key（密钥文件不是合法的 JSON）"); }
  const key = obj && obj.deepseek && obj.deepseek.apiKey;
  if (typeof key !== "string" || isPlaceholderKey(key)) throw new NoKeyError("还没有放 Key");
  return key.trim();
}

export function readKeyFile(file) {
  if (!fs.existsSync(file)) throw new NoKeyError("还没有放 Key（找不到密钥文件 " + file + "）");
  return readKeyText(fs.readFileSync(file, "utf8"));
}

/* 把输出文字里的 Key 换成 ***（防万一：正常情况下输出里不会有 Key） */
export function scrub(text, key) {
  const s = String(text);
  return key && key.length >= 6 && s.includes(key) ? s.split(key).join("***") : s;
}

/* ---------- 花钱上限 ---------- */
export function createBudget(limitYuan) {
  /* spentRaw 是没四舍五入的累计（判断到没到上限用它），spent 是显示用的两位小数 */
  const b = { limit: limitYuan, spent: 0, spentRaw: 0, requests: 0, exhausted: false, stoppedAt: null };
  b.charge = cost => {
    b.requests++;
    b.spentRaw += Math.max(0, Number(cost) || 0);
    b.spent = round2(b.spentRaw);
    if (!b.exhausted && b.spentRaw >= b.limit) { b.exhausted = true; b.stoppedAt = new Date().toISOString(); }
    return b.spent;
  };
  /* 发请求以前调一次：到了上限就抛不可重试的错，调度器不再重新请求 */
  b.check = () => {
    if (b.exhausted) throw new ModelError("error", { retryable: false, message: "累计费用已到上限 " + b.limit + " 元，不再发请求" });
  };
  return b;
}

/* ---------- 假的接口（--dry-run） ---------- */
/* 返回一个和 fetch 一样用的函数：GET /models 给两个模型；POST /chat/completions 按请求内容给像 DeepSeek 的返回
   （要 JSON 的请求用要点卡片专用的模拟接口从请求里的文献文字真的摘录，这样后面的解析、核实都走得通） */
export function createFakeFetch({ sleepMs = 300, keyEcho = false } = {}) {
  const mock = createMockCardModel({});
  const calls = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const ok = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
  return async function fakeFetch(url, init = {}) {
    await sleep(sleepMs);
    const auth = (init.headers && init.headers.Authorization) || "";
    if (keyEcho && auth) calls.push({ url, auth: "Bearer ***" });
    else calls.push({ url });
    if (auth !== "Bearer dry-run-fake-key") return ok(401, { error: { message: "Authentication Fails (dry-run)" } });
    const u = new URL(url);
    if (u.pathname.endsWith("/models")) {
      return ok(200, { object: "list", data: [{ id: "deepseek-flash", object: "model" }, { id: "deepseek-v4-pro", object: "model" }] });
    }
    const body = JSON.parse(init.body || "{}");
    const messages = body.messages || [];
    const hasImage = JSON.stringify(messages).includes("image_url");
    const sys = String((messages[0] || {}).content || "");
    let content, usage;
    if (hasImage) {
      content = "这是一张测试图，整张图是红色的。";
      usage = { prompt_tokens: 1100, completion_tokens: 20 };
    } else if (body.response_format && body.response_format.type === "json_object") {
      const phase = sys.startsWith(CARD_SYSTEM.slice(0, 40)) ? "card" : sys.startsWith(SUMMARY_SYSTEM.slice(0, 40)) ? "summary" : sys.startsWith(TRANSLATE_SYSTEM.slice(0, 40)) ? "translate" : "card";
      const r = await mock.chat({ messages, meta: { phase, docId: "dry", name: "dry-run.pdf" } });
      content = r.content;
      usage = { prompt_tokens: Math.max(1, Math.round(r.usage.inputTokens / 2)), completion_tokens: Math.max(1, Math.round(r.usage.outputTokens / 2)), prompt_cache_hit_tokens: 0 };
    } else {
      content = "收到";
      usage = { prompt_tokens: 12, completion_tokens: 2 };
    }
    return ok(200, { id: "dry-run", model: body.model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage });
  };
}

/* ---------- 样本 ---------- */
export function findSampleFile(samplesDir, code) {
  const re = new RegExp("^" + code + "[^0-9].*\\.pdf$", "i");
  const name = fs.readdirSync(samplesDir).find(f => re.test(f));
  if (!name) throw new Error("样本目录里找不到 " + code + "：" + samplesDir);
  return path.join(samplesDir, name);
}

/* 读一篇样本的文字，做成和网页里一样的文献记录 */
export async function loadDoc(samplesDir, code) {
  const file = findSampleFile(samplesDir, code);
  const bytes = new Uint8Array(await fs.promises.readFile(file));
  const r = await extractPdfText(bytes);
  const name = path.basename(file);
  if (!r.ok) return { id: code, name, file, pageCount: 0, status: r.kind === "password" ? "带密码" : "已损坏", reason: null, ocrPages: [], pages: [], ok: false };
  const c = classifyDocument(r.pages);
  return { id: code, name, file, pageCount: r.pageCount, status: c.status, reason: c.reason, ocrPages: c.ocrPages || [], pages: r.pages, ok: true, chars: r.pages.reduce((s, p) => s + (p.text || "").length, 0) };
}

/* ---------- 主流程 ---------- */
/* options：{ key, dryRun, samplesDir, text: [编号], scanned: 编号, textModel, budgetYuan, timeoutMs, capYuan, countPages, render: true|false, log: fn }
   返回结果对象（可以直接 JSON.stringify 写盘；里面没有 Key） */
export async function runCheck(options = {}) {
  const given = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined && v !== null));
  const o = { ...DEFAULTS, ...given };
  const vendorId = o.vendor;
  const vendor = getVendor(vendorId);
  const textModel = o.textModel || vendor.defaultTextModel;
  const visionModel = visionModelOf(vendorId);
  const log = typeof o.log === "function" ? o.log : () => {};
  const startedAt = new Date().toISOString();
  const budget = createBudget(o.budgetYuan);
  const requests = [];                       /* 每次请求一笔：用量、费用、用时、出错 */
  const period = () => (isPeakTime(vendorId) ? "高峰时段" : "空闲时段");
  const table = () => priceTableFor(vendorId, textModel, { peak: isPeakTime(vendorId) });
  const result = {
    tool: "vendor-check v0.1", startedAt, dryRun: !!o.dryRun, vendor: vendor.name, vendorId, textModel, visionModel,
    periodAtStart: period(), beijingTimeAtStart: beijingTimeText(), budget: { limitYuan: budget.limit }, steps: {}, requests,
  };
  const key = o.dryRun ? "dry-run-fake-key" : String(o.key || "").trim();
  if (!key) throw new NoKeyError("还没有放 Key");
  const fetchImpl = o.dryRun ? createFakeFetch() : undefined;
  const base = { provider: vendorId, apiKey: key, model: textModel, fetchImpl, timeoutMs: o.timeoutMs };

  /* 每次请求：发以前看上限，回来以后按用量记钱 */
  const meter = async (kind, request, model) => {
    budget.check();
    const rec = { at: new Date().toISOString(), kind, phase: request?.meta?.phase || null, ok: null };
    requests.push(rec);
    const t0 = Date.now();
    try {
      const res = await (kind === "vision" ? model.vision(request) : model.chat(request));
      const cost = costOf(res.usage.inputTokens, res.usage.outputTokens, table(), res.usage.cacheHitTokens);
      rec.ok = true; rec.model = res.model; rec.usage = res.usage; rec.costYuan = round4(cost); rec.elapsedMs = res.elapsedMs ?? Date.now() - t0;
      rec.budgetSpent = budget.charge(cost);
      return res;
    } catch (e) {
      rec.ok = false; rec.elapsedMs = Date.now() - t0; rec.error = { kind: e?.kind || "error", status: e?.status ?? null, message: scrub(String(e?.message || e), key), retryable: e?.retryable !== false };
      throw e;
    }
  };
  const stopReason = () => (budget.exhausted ? "累计费用已到上限 " + budget.limit + " 元，后面的步骤没有做" : null);

  /* ① 模型列表 */
  try {
    budget.check();
    const ids = await listVendorModels(vendorId, { apiKey: key, fetchImpl, timeoutMs: o.timeoutMs });
    result.steps.models = { ok: Object.values(vendor.models).every(m => ids.includes(m.id)), ids, missing: Object.values(vendor.models).filter(m => !ids.includes(m.id)).map(m => m.id), hasFlash: ids.includes("deepseek-flash"), hasPro: ids.includes("deepseek-v4-pro") };
    log("① 模型列表：" + ids.length + " 个，deepseek-flash " + (result.steps.models.hasFlash ? "在" : "不在") + "，deepseek-v4-pro " + (result.steps.models.hasPro ? "在" : "不在"));
  } catch (e) { result.steps.models = { ok: false, error: { kind: e?.kind || "error", status: e?.status ?? null, message: scrub(String(e?.message || e), key) } }; log("① 模型列表失败：" + result.steps.models.error.message); }

  const canGo = result.steps.models.ok && !budget.exhausted;
  const model = canGo ? createModel(base) : null;

  /* ② 测试连接 */
  if (canGo) {
    const reqs = buildTestRequests(vendorId, textModel);
    const run1 = async (kind, req) => { try { await meter(kind, req, model); return classifyTestResult({ ok: true }); } catch (e) { return classifyTestResult({ ok: false, kind: e?.kind, network: !!e?.network }); } };
    const [chat, vision] = await Promise.all([run1("chat", reqs.chat), run1("vision", reqs.vision)]);
    result.steps.connection = { ok: chat.ok && vision.ok, chat, vision, msg: describeTestResult({ chat, vision }, { suffix: "（文字模型 " + textModel + "，看图模型 " + visionModel + "）" }) };
    log("② 测试连接：" + result.steps.connection.msg);
  } else result.steps.connection = { ok: false, skipped: stopReason() || "模型列表那一步没有成功，没有做" };

  /* ③ 要点卡片（文字文献走和网页一样的流程） */
  const textCodes = Array.isArray(o.text) && o.text.length ? o.text : DEFAULT_SAMPLES.text.map(x => x.code);
  const scanCode = o.scanned || DEFAULT_SAMPLES.scanned.code;
  const docs = {};
  const sampleRows = [];
  result.samples = sampleRows;
  result.cards = {};
  if (result.steps.connection.ok && !budget.exhausted) {
    for (const code of textCodes) {
      const d = await loadDoc(o.samplesDir, code);
      docs[code] = d;
      sampleRows.push({ code, name: d.name, file: path.basename(d.file), kind: /^W/.test(code) ? "英文" : "中文", pageCount: d.pageCount, status: d.status, chars: d.chars || 0 });
    }
    const startAt = {}, finishAt = {};
    const p = createPipeline({
      model: { provider: vendorId, model: textModel, calls: model.calls, chat: r => meter("chat", r, model), vision: r => meter("vision", r, model) },
      getDoc: async id => docs[id],
      prices: () => table(),
    });
    p.on(e => {
      if (e.type === "start") startAt[e.docId] = Date.now();
      if (e.type === "done") finishAt[e.docId] = Date.now();
    });
    p.enqueue(textCodes.map(code => ({ id: code, name: docs[code].name, pageCount: docs[code].pageCount, status: docs[code].status, ocrPages: docs[code].ocrPages })));
    p.start({ vendor: vendorId, model: textModel });
    /* 等它结束：处理结束、或停下（Key 无效、余额不足会自动停下）、或到了花钱上限。最多等 maxWaitMs */
    const maxWaitMs = o.maxWaitMs || 60 * 60 * 1000;
    const t0 = Date.now();
    for (;;) {
      const g = p.progress();
      if ((g.status === RUN_STATUS.FINISHED || g.status === RUN_STATUS.STOPPED) && g.processing === 0) break;
      if (Date.now() - t0 > maxWaitMs) { p.stop(); break; }
      await new Promise(r => setTimeout(r, 500));
    }
    await p.whenIdle();
    const report = p.usageReport();
    result.steps.cards = { status: p.progress().status, stopReason: p.progress().stopReason ? p.progress().stopReason.message : null, budgetStop: stopReason(), total: report.total, prices: report.prices };
    for (const code of textCodes) {
      const card = p.card(code);
      const u = report.perDoc[code] || {};
      const row = sampleRows.find(x => x.code === code);
      const items = (card && card.items) || [];
      Object.assign(row, {
        elapsedMs: startAt[code] != null && finishAt[code] != null ? finishAt[code] - startAt[code] : (u.elapsedMs || 0),
        usage: { inputTokens: u.inputTokens || 0, outputTokens: u.outputTokens || 0, cacheHitTokens: u.cacheHitTokens || 0, requests: u.requests || 0, retries: u.retries || 0 },
        costYuan: u.costYuan == null ? null : round4(u.costYuan),
        done: !!card, verified: items.filter(x => x.verified).length, unverified: items.filter(x => !x.notFound && !x.verified).length, notFound: items.filter(x => x.notFound).length,
        tooFewEvidence: !!(card && card.tooFewEvidence),
      });
      result.cards[code] = card ? { name: docs[code].name, verifiedCount: card.verifiedCount, tooFewEvidence: !!card.tooFewEvidence, items: items.map(x => ({ item: x.item, text: x.text, quote: x.quote, page: x.page, verified: !!x.verified, status: x.status, notFound: !!x.notFound })) } : null;
      log("   " + code + "：" + (card ? "已出卡片，已核实 " + row.verified + " 条、未核实 " + row.unverified + " 条，费用 " + row.costYuan + " 元" : "没有出卡片"));
    }
    /* 没出卡片的篇：失败的原因（从处理流程的事件日志里找） */
    const logEvents = p.events || [];
    for (const code of textCodes) {
      const row = sampleRows.find(x => x.code === code);
      if (!row.done) {
        const f = [...logEvents].reverse().find(e => e.type === "fail" && e.docId === code);
        const b = [...logEvents].reverse().find(e => e.type === "auto-stop" && e.docId === code);
        row.fail = f ? { kind: f.kind, message: f.message } : (row.fail || { kind: "unknown", message: "没有处理记录" });
        if (f) row.fail = { ...row.fail, message: scrub(String(f.message), key) };
        if (b) row.autoStop = b.kind;
      }
    }
  } else result.steps.cards = { skipped: stopReason() || "测试连接没有成功，没有做" };

  /* 扫描件：第 1 页画成图，看图模型识别一次 */
  const scanRow = { code: scanCode, kind: "扫描件" };
  sampleRows.push(scanRow);
  if (result.steps.connection.ok && !budget.exhausted) {
    try {
      const d = await loadDoc(o.samplesDir, scanCode);
      Object.assign(scanRow, { name: d.name, file: path.basename(d.file), pageCount: d.pageCount, status: d.status, reason: d.reason, ocrPageCount: d.ocrPages.length });
    } catch (e) { scanRow.loadError = scrub(String(e?.message || e), key); }
    if (scanRow.pageCount) {
      let img = null;
      if (o.render !== false) {
        log("   把 " + scanCode + " 的第 " + o.scanPage + " 页画成图…");
        img = await renderPageToPng(findSampleFile(o.samplesDir, scanCode), { pageNumber: o.scanPage, scale: o.scanScale });
        scanRow.render = img.ok ? { ok: true, width: img.width, height: img.height } : { ok: false, error: img.error };
        /* 画出来的图也存一份到输出目录，方便对照原文 */
        if (img.ok && o.outDir) {
          try { fs.mkdirSync(o.outDir, { recursive: true }); const f = path.join(o.outDir, scanCode + "-page" + o.scanPage + ".png"); fs.writeFileSync(f, Buffer.from(img.dataUrl.split(",")[1] || "", "base64")); scanRow.render.pngFile = path.basename(f); }
          catch (e) { scanRow.render.pngFile = null; }
        }
        if (!img.ok) log("   没画成：" + img.error + (o.dryRun ? "（dry-run 用一张 1×1 的测试图代替）" : "，这一步跳过"));
      }
      const dataUrl = img && img.ok ? img.dataUrl : (o.dryRun ? (await import("../../web/app/core/connect.js")).TINY_TEST_IMAGE : null);
      if (dataUrl) {
        try {
          budget.check();
          const t0 = Date.now();
          const res = await meter("vision", { messages: [{ role: "user", content: [{ type: "text", text: "请识别这一页的全部文字，按原来的段落输出纯文本，不要加说明。" }] }], images: [dataUrl], meta: { phase: "ocr-test", docId: scanCode }, thinking: false, json: false, visionModel }, model);
          Object.assign(scanRow, { vision: { ok: true, model: res.model, usage: res.usage, costYuan: requests[requests.length - 1].costYuan, elapsedMs: res.elapsedMs, contentChars: res.content.length, contentHead: res.content.slice(0, 600), content: res.content } });
          log("   " + scanCode + " 第 " + o.scanPage + " 页：看图模型返回 " + res.content.length + " 个字，用量 " + JSON.stringify(res.usage));
        } catch (e) {
          scanRow.vision = { ok: false, error: { kind: e?.kind || "error", status: e?.status ?? null, message: scrub(String(e?.message || e), key) } };
          log("   " + scanCode + "：看图模型调用失败：" + scanRow.vision.error.message);
        }
      } else scanRow.vision = { ok: false, skipped: o.dryRun ? "没有可用" : "页面没有画成，这一步跳过" };
    }
  } else scanRow.vision = { ok: false, skipped: stopReason() || "测试连接没有成功，没有做" };

  /* ④ 费用折算 */
  const doneRows = sampleRows.filter(r => r.kind !== "扫描件" && r.done);
  const pagesRun = doneRows.reduce((s, r) => s + (r.pageCount || 0), 0);
  const costRun = round4(doneRows.reduce((s, r) => s + (r.costYuan || 0), 0));
  const textPages58 = o.countPages ? await countTextPages(o.samplesDir) : SAMPLE_58.textPages;
  const perPage = pagesRun ? costRun / pagesRun : null;
  const tbl = table();
  const t = ESTIMATE_TOKENS;
  const ocrCost = tbl ? {
    low: round4(SAMPLE_58.ocrPages * (t.ocrPageImageInput[0] * tbl.inputPerMillion + t.ocrPageOutput[0] * tbl.outputPerMillion) / 1e6),
    high: round4(SAMPLE_58.ocrPages * (t.ocrPageImageInput[1] * tbl.inputPerMillion + t.ocrPageOutput[1] * tbl.outputPerMillion) / 1e6),
  } : null;
  const textCost58 = perPage == null ? null : round4(perPage * textPages58);
  result.projection = {
    basis: "文字文献：按跑过的 " + doneRows.length + " 篇（" + pagesRun + " 页，实际费用 " + costRun + " 元）每页 " + (perPage == null ? "—" : round4(perPage)) + " 元，乘 58 篇里 49 篇文字文献的 " + textPages58 + " 页" + (o.countPages ? "（页数是现数的）" : "（页数按 01 的 9.1：1949 页里 157 页需识别）"),
    textPages58, pagesRun, costRun, perPageYuan: perPage == null ? null : round4(perPage), textCost58,
    ocr: ocrCost ? { pages: SAMPLE_58.ocrPages, low: ocrCost.low, high: ocrCost.high, isEstimate: true, note: "需识别的 " + SAMPLE_58.ocrPages + " 页按 04 的 P6 的每页 token 估计（图片输入 " + t.ocrPageImageInput[0] + " 至 " + t.ocrPageImageInput[1] + "，输出 " + t.ocrPageOutput[0] + " 至 " + t.ocrPageOutput[1] + "）乘单价算的，是估算，不是实测" } : null,
    period: period(), priceLabel: tbl ? tbl.label : null,
  };
  if (textCost58 != null && ocrCost) {
    const low = round2(textCost58 + ocrCost.low), high = round2(textCost58 + ocrCost.high);
    result.projection.total58 = { low, high, withinCap: high <= o.capYuan, capYuan: o.capYuan, text: "折算到 58 篇大约 " + low + " 至 " + high + " 元，" + (high <= o.capYuan ? "不超过 " : "超过 ") + o.capYuan + " 元" };
  } else result.projection.total58 = { low: null, high: null, withinCap: null, text: "折算不出来（没有跑完文字文献，或者没有单价）" };
  result.budget = { limitYuan: budget.limit, spent: round2(budget.spent), requests: budget.requests, exhausted: budget.exhausted, stoppedAt: budget.stoppedAt, stopReason: stopReason() };
  result.finishedAt = new Date().toISOString();
  return result;
}

/* 数 58 篇里能读出文字的页数（--count-pages 时用；要读 58 篇，大约 1 分钟，不花钱） */
export async function countTextPages(samplesDir) {
  let pages = 0;
  for (const f of fs.readdirSync(samplesDir).filter(f => /\.pdf$/i.test(f)).sort()) {
    const r = await extractPdfText(new Uint8Array(await fs.promises.readFile(path.join(samplesDir, f))));
    if (!r.ok) continue;
    const c = classifyDocument(r.pages);
    if (c.status === "能读出文字") pages += r.pageCount;
  }
  return pages;
}

/* 便于人读的文字总结 */
export function summaryText(r) {
  const L = [];
  const L2 = (k, v) => L.push(k + "：" + (v == null ? "—" : v));
  L.push("DeepSeek 官方接口验证结果" + (r.dryRun ? "（dry-run，没有发真实请求）" : ""));
  L.push("时间：" + r.startedAt + "（北京时间 " + r.beijingTimeAtStart + "，" + r.periodAtStart + "）");
  L.push("文字模型 " + r.textModel + "，看图模型 " + r.visionModel);
  L.push("");
  L.push("① 模型列表：" + (r.steps.models.ok ? "deepseek-flash、deepseek-v4-pro 都在" : "没有通过：" + JSON.stringify(r.steps.models.error || r.steps.models.missing)));
  L.push("② 测试连接：" + (r.steps.connection.msg || r.steps.connection.skipped));
  L.push("③ 要点卡片：" + (r.steps.cards.skipped || ("处理状态 " + r.steps.cards.status + (r.steps.cards.stopReason ? "，原因：" + r.steps.cards.stopReason : ""))));
  for (const s of r.samples) {
    if (s.kind === "扫描件") {
      L.push("   " + s.code + "（扫描件，" + s.pageCount + " 页）：" + (s.vision.ok ? "看图模型能看图：返回 " + s.vision.contentChars + " 个字，输入 " + s.vision.usage.inputTokens + "、输出 " + s.vision.usage.outputTokens + " tokens，费用 " + s.vision.costYuan + " 元，用时 " + Math.round(s.vision.elapsedMs / 1000) + " 秒" : "没有成功：" + (s.vision.error ? s.vision.error.message : s.vision.skipped)));
      continue;
    }
    L.push("   " + s.code + "（" + s.pageCount + " 页）：" + (s.done ? "用时 " + Math.round((s.elapsedMs || 0) / 1000) + " 秒，输入 " + s.usage.inputTokens + "（缓存命中 " + s.usage.cacheHitTokens + "）、输出 " + s.usage.outputTokens + " tokens，" + s.usage.requests + " 次请求，费用 " + s.costYuan + " 元；已核实 " + s.verified + " 条，未核实 " + s.unverified + " 条，文中未找到 " + s.notFound + " 条" + (s.tooFewEvidence ? "（能用的证据太少）" : "") : "没有出卡片：" + JSON.stringify(s.fail || {})));
  }
  L.push("④ 费用折算：" + r.projection.total58.text);
  L.push("   依据：" + r.projection.basis);
  if (r.projection.ocr) L.push("   识别部分（估算）：" + (Math.round(r.projection.ocr.low * 100) / 100) + " 至 " + (Math.round(r.projection.ocr.high * 100) / 100) + " 元。" + r.projection.ocr.note);
  if (r.projection.priceLabel) L.push("   单价：" + r.projection.priceLabel);
  L.push("");
  L.push("本次实际花费：" + r.budget.spent + " 元（上限 " + r.budget.limitYuan + " 元，" + r.budget.requests + " 次请求）" + (r.budget.exhausted ? "。" + r.budget.stopReason : ""));
  L.push("");
  L.push("卡片全文：");
  for (const [code, c] of Object.entries(r.cards || {})) {
    if (!c) continue;
    L.push("【" + code + "】" + c.name + "（已核实 " + c.verifiedCount + " 条" + (c.tooFewEvidence ? "，能用的证据太少" : "") + "）");
    for (const it of c.items) L.push("  - " + it.item + "：" + it.text + "｜摘录：" + it.quote + "｜第 " + (it.page == null ? "—" : it.page) + " 页｜" + it.status);
  }
  const sc = (r.samples || []).find(s => s.kind === "扫描件");
  if (sc && sc.vision && sc.vision.ok) { L.push(""); L.push("扫描件第 1 页识别出的文字（看图模型返回，节选前 600 字）："); L.push(sc.vision.contentHead); }
  return L.join("\n") + "\n";
}
