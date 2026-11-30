/* 第 3 至 7 步这一段还是占位：写明「这一步还没有做」和它属于第几开发步（06-MVP/开发计划.md 第 5 节） */

import { escapeHtml as esc } from "../core/util.js";
import { STEP_NAMES } from "./state.js";

export const PLACEHOLDER_DEV_STEP = { 3: "第 3 步「要点卡片」", 4: "第 4 步「归类、缺口、选题」", 5: "第 4 步「归类、缺口、选题」", 6: "第 4 步「归类、缺口、选题」", 7: "第 6、7 步「研究思路、评分和导出」「文献管理、联网检索、初稿」" };

export function renderPlaceholder(ctx, n) {
  const { S } = ctx;
  let h = "<h1>" + n + " " + esc(STEP_NAMES[n - 1]) + "</h1>";
  if (n === 3 && S.started) h += '<p class="lead">已勾选的文献：' + S.files.filter(f => f.checked).length + " 篇。处理这一步还没有做，下面什么都不会发生，也不会花钱。</p>";
  h += '<div class="placeholder"><b>这一步还没有做。</b><br>它属于' + esc(PLACEHOLDER_DEV_STEP[n]) + "，做完以后这里会显示真实内容。现在可以点步骤条回到前面去看。</div>";
  return h;
}
