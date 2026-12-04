/* 第 1 至 7 屏已分别接实现；这里仅作意外步骤编号的防御占位（v0.3）。
   占位文字用使用者看得懂的话，不出现「开发步」这类词（04 的 4.1、AC45）。 */

import { escapeHtml as esc } from "../core/util.js";
import { STEP_NAMES } from "./state.js";

export function renderPlaceholder(ctx, n) {
  const { S } = ctx;
  let h = "<h1>" + n + " " + esc(STEP_NAMES[n - 1]) + "</h1>";
  if (n === 3 && S.started) h += '<p class="lead">已勾选的文献：' + S.files.filter(f => f.checked).length + " 篇。这些文献还没有处理，下面什么都不会发生，也不会花钱。</p>";
  h += '<div class="placeholder"><b>这一步还没有做。</b><br>现在可以点上面的步骤条回到前面去看。</div>';
  return h;
}
