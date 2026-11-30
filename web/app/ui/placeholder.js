/* 第 3 至 7 步这一段还是占位：页面上只写「这一步还没有做」，用使用者看得懂的话，不出现「开发步」这类词（04 的 4.1、AC45）。
   哪一步属于开发计划的第几开发步，见 06-MVP/开发计划.md 第 5 节，不写在页面上。 */

import { escapeHtml as esc } from "../core/util.js";
import { STEP_NAMES } from "./state.js";

export function renderPlaceholder(ctx, n) {
  const { S } = ctx;
  let h = "<h1>" + n + " " + esc(STEP_NAMES[n - 1]) + "</h1>";
  if (n === 3 && S.started) h += '<p class="lead">已勾选的文献：' + S.files.filter(f => f.checked).length + " 篇。这些文献还没有处理，下面什么都不会发生，也不会花钱。</p>";
  h += '<div class="placeholder"><b>这一步还没有做。</b><br>现在可以点上面的步骤条回到前面去看。</div>';
  return h;
}
