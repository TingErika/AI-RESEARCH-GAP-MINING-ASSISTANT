/* v0.1（2026-12-04）：独立 Test 的 ZIP/CRC/OOXML 检查器；不引用产品的 docx.js。 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const u16 = (b, p) => b.readUInt16LE(p);
const u32 = (b, p) => b.readUInt32LE(p);
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? ((c >>> 1) ^ 0xedb88320) : (c >>> 1);
  return c >>> 0;
});
export function independentCrc32(data) {
  let c = 0xffffffff;
  for (const byte of Buffer.from(data)) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function readZipIndependent(input) {
  const b = Buffer.from(input);
  if (b.length < 22) throw new Error("文件太短，不是 ZIP");
  let eocd = -1;
  for (let p = b.length - 22; p >= Math.max(0, b.length - 65557); p--) {
    if (u32(b, p) === 0x06054b50 && p + 22 + u16(b, p + 20) === b.length) { eocd = p; break; }
  }
  if (eocd < 0) throw new Error("没有合法 ZIP 结束记录");
  const count = u16(b, eocd + 10), centralAt = u32(b, eocd + 16), centralSize = u32(b, eocd + 12);
  if (u16(b, eocd + 8) !== count || centralAt + centralSize !== eocd) throw new Error("中央目录范围或条目数不一致");
  const entries = new Map();
  let at = centralAt;
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || u32(b, at) !== 0x02014b50) throw new Error("中央目录头损坏");
    const flags = u16(b, at + 8), method = u16(b, at + 10), crc = u32(b, at + 16);
    const compressedSize = u32(b, at + 20), size = u32(b, at + 24);
    const nl = u16(b, at + 28), xl = u16(b, at + 30), cl = u16(b, at + 32), localAt = u32(b, at + 42);
    const name = b.subarray(at + 46, at + 46 + nl).toString("utf8");
    if (entries.has(name)) throw new Error("ZIP 条目重名：" + name);
    if (flags & 1) throw new Error("不接受加密条目");
    if (![0, 8].includes(method)) throw new Error("不支持的 ZIP 压缩方法：" + method);
    if (localAt + 30 > b.length || u32(b, localAt) !== 0x04034b50) throw new Error("本地头损坏：" + name);
    const lnl = u16(b, localAt + 26), lxl = u16(b, localAt + 28);
    const localName = b.subarray(localAt + 30, localAt + 30 + lnl).toString("utf8");
    if (localName !== name || u16(b, localAt + 8) !== method) throw new Error("本地头与中央目录不一致：" + name);
    if (!(flags & 8) && (u32(b, localAt + 14) !== crc || u32(b, localAt + 22) !== size)) throw new Error("本地头 CRC/大小不一致：" + name);
    const dataAt = localAt + 30 + lnl + lxl;
    if (dataAt + compressedSize > centralAt) throw new Error("条目数据越界：" + name);
    const compressed = b.subarray(dataAt, dataAt + compressedSize);
    const data = method === 8 ? zlib.inflateRawSync(compressed) : Buffer.from(compressed);
    if (data.length !== size || independentCrc32(data) !== crc) throw new Error("大小或 CRC32 不一致：" + name);
    entries.set(name, { name, method, crc, size, compressedSize, data });
    at += 46 + nl + xl + cl;
  }
  if (at !== eocd) throw new Error("中央目录长度不一致");
  return entries;
}

function decodeXml(text) {
  const source = String(text);
  if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/.test(source) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(source)) throw new Error("XML 有未转义实体或非法控制字符");
  const out = source.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!Number.isFinite(n) || n > 0x10ffff || (n < 0x20 && ![9, 10, 13].includes(n))) throw new Error("XML 字符引用无效");
    return String.fromCodePoint(n);
  });
  return out;
}

/* 足够覆盖本 OOXML 的严格小解析器：标签配对、属性引号、实体和单根均核对。 */
export function parseXmlIndependent(xml) {
  const source = Buffer.from(xml).toString("utf8");
  const stack = [], roots = [];
  let cursor = 0;
  const addText = raw => {
    if (!raw) return;
    const text = decodeXml(raw);
    if (stack.length) stack[stack.length - 1].children.push({ type: "text", text });
    else if (text.trim()) throw new Error("XML 根元素之外有文字");
  };
  for (const match of source.matchAll(/<[^>]*>/g)) {
    addText(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const token = match[0].slice(1, -1);
    if (token.startsWith("?") || token.startsWith("<!--")) continue;
    if (token.startsWith("!")) throw new Error("本检查器不接受 XML 声明以外的特殊节点");
    const close = token.match(/^\/([^\s>]+)\s*$/);
    if (close) {
      const node = stack.pop();
      if (!node || node.name !== close[1]) throw new Error("XML 闭合标签不匹配：" + close[1]);
      continue;
    }
    const selfClose = /\/\s*$/.test(token), body = token.replace(/\/\s*$/, "");
    const open = body.match(/^([^\s/>]+)/);
    if (!open) throw new Error("XML 标签名无效");
    const node = { type: "element", name: open[1], attrs: {}, children: [] };
    let rest = body.slice(open[1].length), consumed = 0;
    const attrRe = /\s+([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    for (const am of rest.matchAll(attrRe)) {
      if (rest.slice(consumed, am.index).trim()) throw new Error("XML 属性格式无效：" + node.name);
      const value = am[3] ?? am[4] ?? "";
      node.attrs[am[1]] = decodeXml(value);
      consumed = am.index + am[0].length;
    }
    if (rest.slice(consumed).trim()) throw new Error("XML 属性未完整解析：" + node.name);
    if (stack.length) stack[stack.length - 1].children.push(node); else roots.push(node);
    if (!selfClose) stack.push(node);
  }
  addText(source.slice(cursor));
  if (stack.length || roots.length !== 1 || !/<[^>]+>/.test(source)) throw new Error("XML 未闭合或不是单根文档");
  return roots[0];
}

export function xmlElements(node, name) {
  const out = [];
  const walk = n => {
    if (n.type !== "element") return;
    if (!name || n.name === name) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(node);
  return out;
}
export const xmlChildren = (node, name) => node.children.filter(n => n.type === "element" && (!name || n.name === name));
export const xmlText = node => node.type === "text" ? node.text : node.children.map(xmlText).join("");

export function inspectDocx(input, { requiredText = [], forbiddenText = [] } = {}) {
  const entries = readZipIndependent(input);
  for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/_rels/document.xml.rels", "word/styles.xml"]) {
    if (!entries.has(name)) throw new Error("DOCX 缺部件：" + name);
  }
  const xmlRoots = {};
  for (const [name, entry] of entries) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) xmlRoots[name] = parseXmlIndependent(entry.data);
    if (/vba|javascript|\.js$/i.test(name)) throw new Error("DOCX 含可执行内容：" + name);
  }
  const document = xmlRoots["word/document.xml"], texts = xmlElements(document, "w:t").map(xmlText);
  const text = texts.join("\n");
  for (const s of requiredText) if (!text.includes(s)) throw new Error("DOCX 正文缺少：" + s);
  for (const s of forbiddenText) if (s && text.includes(s)) throw new Error("DOCX 正文含禁止文字：" + s);
  const tables = xmlElements(document, "w:tbl").map((tbl, index) => {
    const children = xmlChildren(tbl), names = children.map(x => x.name);
    if (names[0] !== "w:tblPr" || names[1] !== "w:tblGrid" || names.slice(2).some(x => x !== "w:tr")) throw new Error(`表 ${index + 1} 顺序应为 tblPr→tblGrid→tr`);
    const pr = children[0], grid = xmlChildren(children[1], "w:gridCol"), rows = children.slice(2);
    const layout = xmlElements(pr, "w:tblLayout")[0], width = xmlElements(pr, "w:tblW")[0];
    if (layout?.attrs["w:type"] !== "fixed" || width?.attrs["w:w"] !== "9026" || width?.attrs["w:type"] !== "dxa") throw new Error(`表 ${index + 1} 缺固定页宽`);
    const counts = rows.map(r => xmlChildren(r, "w:tc").length), columns = Math.max(0, ...counts);
    if (grid.length !== columns || grid.some(g => g.attrs["w:w"] !== String(Math.floor(9026 / Math.max(1, columns))))) throw new Error(`表 ${index + 1} 网格列数或宽度不符`);
    return { index: index + 1, rows: rows.length, columns, widths: grid.map(g => g.attrs["w:w"]) };
  });
  return { bytes: Buffer.from(input).length, entries: [...entries.values()].map(e => ({ name: e.name, size: e.size, crc32: e.crc.toString(16).padStart(8, "0"), method: e.method })), xmlParts: Object.keys(xmlRoots), tables, textLength: text.length, text };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), outAt = args.findIndex(x => x.startsWith("--out="));
  const out = outAt >= 0 ? args.splice(outAt, 1)[0].slice(6) : "";
  try {
    const results = args.map(file => ({ file: path.resolve(file), ...inspectDocx(fs.readFileSync(file)) }));
    const serializable = results.map(x => ({ ...x, text: undefined }));
    if (out) fs.writeFileSync(out, JSON.stringify(serializable, null, 2));
    for (const r of serializable) console.log(`PASS ${r.file}: ${r.bytes} bytes, ${r.entries.length} ZIP entries, ${r.xmlParts.length} XML parts, ${r.tables.length} tables`);
  } catch (e) {
    console.error("FAIL " + (e?.stack || e));
    process.exitCode = 1;
  }
}
