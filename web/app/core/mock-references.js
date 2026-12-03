/* 模拟题录：只根据本次请求的文件名和第一页给确定结果，所有条目标 simulated。v0.1。 */

import { parseDocName } from "./analysis-util.js";
import { docKey } from "./analysis-prompt.js";

export function mockReferences(request) {
  const raw = String(request?.messages?.[1]?.content || ""), mark = "（JSON）：";
  let docs = [];
  try { docs = JSON.parse(raw.slice(raw.lastIndexOf(mark) + mark.length)); } catch { docs = []; }
  const references = (Array.isArray(docs) ? docs : []).map(d => {
    const meta = parseDocName(d.name || d.key), text = String(d.firstPage || "");
    const firstLine = text.split(/\r?\n/).map(s => s.trim()).find(s => s.length >= 4) || "";
    const source = text.match(/(?:来源|期刊|Journal)[:：]\s*([^\n。]{2,80})/i)?.[1] || "（模拟）来源未识别，请核对";
    return {
      key: docKey(d.name || d.key), title: meta.title || firstLine.slice(0, 200), authors: meta.authors,
      year: meta.year || (text.match(/(?:19|20)\d{2}/) || [""])[0], source,
      type: /^W/i.test(meta.code || d.key) ? "working-paper" : "journal", simulated: true,
    };
  });
  return JSON.stringify({ references });
}
