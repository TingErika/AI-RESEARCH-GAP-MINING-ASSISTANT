/* 归类、缺口、选题的常量和纯函数（v0.2；04 的 4.5 至 4.7、4.10.3 至 4.10.5、6.4；P12、P13、P16 至 P19、P25、P31、P39）。
   没有模型、没有浏览器：6 种缺口类型、选题的 7 项、研究思路的三部分、评分规则、「文献支撑」由程序算（P17）、
   疑似同一研究的不同版本怎么判（P12）、从文件名取编号、作者、题名、年份。 */

/* ---------- 6.4 固定不变的 ---------- */
export const GAP_TYPES = Object.freeze(["没人研究过的问题", "没研究过的对象或场景", "方法或数据的不足", "结论互相矛盾", "作者明确提出的前进方向", "原因和机制没弄清"]);
export const TOPIC_FIELDS = Object.freeze(["题目", "要回答的研究问题", "对应的缺口", "新意在哪里", "价值在哪里", "支撑文献及原文摘录", "难点与风险"]);
export const IDEA_PARTS = Object.freeze(["可能的数据或材料来源", "技术路线或研究设计", "主要难点"]);
export const IDEA_FROM_DOC = "来自某篇文献的做法";
export const IDEA_AI = "AI 的推测";
export const MIN_GAP_DOCS = 2;       /* 一条缺口至少 2 篇支撑文献（6.4「支撑的下限」） */
export const MIN_TOPIC_QUOTES = 3;   /* 一个选题至少 3 条已核实的摘录 */
export const MAX_TOPICS_PER_GAP = 2; /* 一条缺口最多出 2 个选题（P18） */
export const MIN_TOPICS = 3, MAX_TOPICS = 5;
export const MAX_TOPIC_NAME = 15;    /* 主题名称不超过 15 个字（P16） */
export const MAX_CONCLUSIONS = 3;    /* 每个主题的主要结论最多 3 条（P16） */
export const MAX_REPS = 3;           /* 代表文献不超过 3 篇（P16） */
export const MAX_THEMES = 10;        /* 主题目标 5 至 10 个，超过 10 个要把篇数最少的并进最相近的（P16） */

/* 评分规则（P17），页面上「评分规则」用 */
export const SCORING_RULE = Object.freeze([
  ["文献支撑（由程序按规则算，不由模型打）", "5 分：支撑摘录来自 3 篇以上文献，已核实摘录 5 条以上；4 分：来自 3 篇以上文献，已核实摘录 3 至 4 条；3 分：来自 2 篇文献，已核实摘录 4 条以上；2 分：来自 2 篇文献，已核实摘录 3 条。只来自 1 篇文献的选题不列出。疑似同一研究不同版本的只算 1 篇。"],
  ["有新意（由模型打分并写一句理由）", "5 分：这批文献里没见到相近的研究；4 分：只见到 1 篇相近的；3 分：有 2 至 3 篇相近的，但对象、数据或者方法至少有一样不同；2 分：有多篇相近的，不同点说不清；1 分：和已有研究基本重复。"],
  ["有价值（由模型打分并写一句理由）", "5 分：要回答的研究问题能用一句话说清，结果对理论或者实践有什么用也说得清，难点与风险说得清、有办法应对；4 分：研究问题说得清，用处也说得清，难点里有一两条办法不确定；3 分：有用处，但难点与风险里有说不清的；2 分：用处比较笼统，难点也说不清；1 分：用处说不清。"],
  ["总分", "有新意 × 35% + 有价值 × 35% + 文献支撑 × 30%，范围 1 至 5 分；按总分从高到低排。"],
]);
export const WEIGHTS = Object.freeze({ novelty: 0.35, value: 0.35, support: 0.30 });

/* 「文献支撑」的分数（P17）：docs 是算过疑似同一版本以后的支撑文献篇数，quotes 是已核实摘录的条数 */
export function supportScore(docs, quotes) {
  if (docs >= 3 && quotes >= 5) return 5;
  if (docs >= 3 && quotes >= 3) return 4;
  if (docs === 2 && quotes >= 4) return 3;
  if (docs === 2 && quotes === 3) return 2;
  return 0;   /* 只来自 1 篇文献的不列出（P18） */
}
export function totalScore(novelty, value, support) {
  const t = novelty * WEIGHTS.novelty + value * WEIGHTS.value + support * WEIGHTS.support;
  return Math.round(t * 10) / 10;
}

/* ---------- 页面上的几句固定文字 ---------- */
export const P15_EMPTY = N => "按这次纳入的 " + N + " 篇文献，没有找到有 2 篇以上文献支撑的研究缺口。";
export const P15_WAYS = ["①回到「确认」减少剔除", "②调整「我的研究方向」", "③补充文献以后再来"];
export const P18_FEW = n => "这次只生成了 " + n + " 个候选选题。原因：合格的缺口少，或者支撑证据不够 " + MIN_TOPIC_QUOTES + " 条。";
export const P19_PLACEHOLDER = "选填。写你大概想做的方向，例如：某一项技术在国内某个行业里的效果";
export const P19_NOTE = "填了以后，找缺口和出选题时优先考虑这个方向；排序规则不变。不填也能往下走。";
export const P39_NOTE = n => "有 " + n + " 篇文献可信证据太少，建议换模型后再试。";
export const P25_REASON = "因标记为不相关而没有纳入";
export const P31_TOO_FEW = n => "至少要有 2 篇有全文的文献才能找缺口（现在纳入了 " + n + " 篇）";
export const P31_FEW = "文献很少，很可能找不到有 2 篇支撑的缺口";
export const ER42_NO_KEY = "先回到设置那一步填好 Key";
export const P15_RECALC = "正在重算，等它算完";
export const P42_CONFIRM = "已有的提纲和初稿将被清除，重新生成要再花一次费用。确定吗？";

/* ---------- 疑似同一研究的不同版本（P12） ----------
   由程序判，不靠模型：两篇的题名去掉括号和括号里的内容、标点、空格，不分大小写之后相同，并且作者或者年份至少有一样对得上，就提示。
   题名、作者、年份从文件名取：样本的命名是「编号_作者_题名_年份」（如 W01_Brynjolfsson等_Canaries_in_the_Coal_Mine_2025.pdf），
   没有按这个写的（取不到作者或年份）就只按题名比。 */
export function parseDocName(name) {
  const base = String(name || "").replace(/\.pdf$/i, "");
  const parts = base.split(/[_＿]/).map(s => s.trim()).filter(Boolean);
  const out = { code: "", authors: "", title: "", year: "" };
  if (!parts.length) return out;
  out.code = parts[0];
  const yearRe = /(19|20)\d{2}/;
  const rest = parts.slice(1);
  const last = rest[rest.length - 1] || "";
  const ym = last.match(yearRe);
  if (ym && /^(19|20)\d{2}/.test(last)) { out.year = ym[0]; rest.pop(); }
  else { const y2 = base.match(yearRe); if (y2 && y2[0] !== out.code) out.year = y2[0]; }
  if (rest.length) out.authors = rest.shift();
  out.title = rest.join(" ");
  return out;
}
const normTitle = t => String(t || "").toLowerCase().replace(/（[^）]*）|\([^)]*\)|\[[^\]]*\]|【[^】]*】/g, "").replace(/[^\p{L}\p{N}]/gu, "");
const normAuthors = a => String(a || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace(/等$|etal$|et al$/g, "");
/* 两篇是不是疑似同一研究的不同版本。a、b 是 parseDocName 的结果（带 name） */
export function sameStudy(a, b) {
  if (!a || !b || a.name === b.name) return false;
  const ta = normTitle(a.title), tb = normTitle(b.title);
  if (!ta || !tb) return false;
  const sameTitle = ta === tb;
  /* 版本字样：修订版、早期版、工作论文、working paper、draft、v2 这类，说明同一项研究的另一个版本 */
  const versionWord = /(修订版|早期版|工作论文|预印本|draft|workingpaper|version|revised|preprint)/i;
  const aa = normAuthors(a.authors), ab = normAuthors(b.authors);
  const sameAuthors = !!aa && !!ab && (aa === ab || aa.startsWith(ab) || ab.startsWith(aa));
  const ya = a.year, yb = b.year;
  const sameYear = !!ya && !!yb && ya === yb;
  const nearYear = !!ya && !!yb && Math.abs(Number(ya) - Number(yb)) <= 1;
  if (sameTitle && (sameAuthors || sameYear)) return true;                      /* P12 的原规则 */
  /* 补一条（开发角色定的，写进自测记录「要问你的」）：作者相同、年份相同或只差 1 年，其中一篇的题名带版本字样，
     也算同一研究的不同版本。样本 W01 与 W02、W03 与 W05 的题名都不是一样的（「Canaries in the Coal Mine」对「Canaries 修订版」、
     「NBER33777 StillWaters」对「BFI工作论文早期版」），只按 P12 的原规则对不上。只是提示，由使用者决定留哪一篇 */
  if (sameAuthors && nearYear && (versionWord.test(a.name) || versionWord.test(b.name))) return true;
  return false;
}
/* 找出所有疑似同一研究的不同版本的对。docs：[{ id, name }]。返回 [{ a, b }]，a 的编号排在前面 */
export function findVersions(docs) {
  const meta = (docs || []).map(d => ({ ...parseDocName(d.name), id: d.id, name: d.name }));
  const pairs = [];
  for (let i = 0; i < meta.length; i++) for (let j = i + 1; j < meta.length; j++) {
    if (sameStudy(meta[i], meta[j])) pairs.push({ a: meta[i], b: meta[j] });
  }
  return pairs;
}
/* 一篇的「同一研究搭档」：pairs 里和它配对的另一篇的 id */
export function partnerOf(pairs, id) {
  for (const p of pairs || []) { if (p.a.id === id) return p.b.id; if (p.b.id === id) return p.a.id; }
  return null;
}
/* 算支撑文献篇数时，疑似同一研究的不同版本只算 1 篇（P12）。返回 { count, groups: [[id, id], [id], …] } */
export function countSupport(docIds, pairs) {
  const ids = Array.from(new Set((docIds || []).filter(Boolean)));
  const groups = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) continue;
    const g = [id];
    seen.add(id);
    const other = partnerOf(pairs, id);
    if (other && ids.includes(other) && !seen.has(other)) { g.push(other); seen.add(other); }
    groups.push(g);
  }
  return { count: groups.length, groups };
}

/* ---------- 主题的先后和代表文献（P16） ---------- */
/* topics：[{ id, name, docs: [docId] }]；byDocs 是 { docId: { verified: n, code } }。按篇数从多到少，一样多的按代表文献的编号从小到大 */
export function sortTopics(topics, info) {
  const rep = t => (t.docs || []).map(id => info[id] || {}).sort((a, b) => (b.verified || 0) - (a.verified || 0) || String(a.code || "~").localeCompare(String(b.code || "~"), "zh-Hans-CN", { numeric: true })).map(x => x.code || "~")[0] || "~";
  return [...(topics || [])].sort((a, b) => (b.docs || []).length - (a.docs || []).length || String(rep(a)).localeCompare(String(rep(b)), "zh-Hans-CN", { numeric: true }));
}
/* 代表文献：已核实的要点项最多的前 3 篇（P16 ④）。docs：[{ id, verified }] */
export function pickReps(docs, n = MAX_REPS) {
  return [...(docs || [])].sort((a, b) => (b.verified || 0) - (a.verified || 0) || String(a.code || "").localeCompare(String(b.code || ""), "zh-Hans-CN", { numeric: true })).slice(0, n);
}

/* ---------- 预计要等多久（P15） ---------- */
/* 第一次：生成缺口按纳入的篇数估，每 10 篇约 1 分钟，最少 2 分钟；生成选题 2 至 3 分钟。之后按上一次的实际用时（毫秒，取整到分钟） */
export function etaRange(kind, n, lastMs) {
  if (lastMs != null && lastMs > 0) { const m = Math.max(1, Math.round(lastMs / 60000)); return [m, m]; }
  if (kind === "gap") { const m = Math.max(2, Math.round((n || 0) / 10)); return [m, m]; }
  return [2, 3];
}
export const etaText = r => r[0] === r[1] ? "预计约 " + r[0] + " 分钟" : "预计约 " + r[0] + " 至 " + r[1] + " 分钟";
export const FIRST_WAIT_GAP = "第一次按篇数估：生成缺口每 10 篇约 1 分钟（最少 2 分钟），生成选题约 2 至 3 分钟。";
