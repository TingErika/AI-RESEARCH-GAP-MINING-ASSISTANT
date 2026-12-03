/* 无依赖的 OOXML Word 与 ZIP（存储方式）实现。v0.3（TB303、TB304；schema 表格网格与固定页宽布局）。 */

export function crc32(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");
const u16 = (view, at, n) => view.setUint16(at, n, true);
const u32 = (view, at, n) => view.setUint32(at, n >>> 0, true);
const concat = arrays => {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
};

export function zipStore(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = typeof entry.data === "string" ? encoder.encode(entry.data) : new Uint8Array(entry.data);
    const crc = crc32(data);
    const local = new Uint8Array(30);
    const lv = new DataView(local.buffer);
    u32(lv, 0, 0x04034b50); u16(lv, 4, 20); u16(lv, 6, 0x0800); u16(lv, 8, 0);
    u16(lv, 10, 0); u16(lv, 12, 0x0021); u32(lv, 14, crc); u32(lv, 18, data.length); u32(lv, 22, data.length);
    u16(lv, 26, name.length); u16(lv, 28, 0);
    locals.push(local, name, data);

    const central = new Uint8Array(46);
    const cv = new DataView(central.buffer);
    u32(cv, 0, 0x02014b50); u16(cv, 4, 20); u16(cv, 6, 20); u16(cv, 8, 0x0800); u16(cv, 10, 0);
    u16(cv, 12, 0); u16(cv, 14, 0x0021); u32(cv, 16, crc); u32(cv, 20, data.length); u32(cv, 24, data.length);
    u16(cv, 28, name.length); u16(cv, 30, 0); u16(cv, 32, 0); u16(cv, 34, 0); u16(cv, 36, 0); u32(cv, 38, 0); u32(cv, 42, offset);
    centrals.push(concat([central, name]));
    offset += local.length + name.length + data.length;
  }
  const centralBytes = concat(centrals);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  u32(ev, 0, 0x06054b50); u16(ev, 4, 0); u16(ev, 6, 0); u16(ev, 8, entries.length); u16(ev, 10, entries.length);
  u32(ev, 12, centralBytes.length); u32(ev, 16, offset); u16(ev, 20, 0);
  return concat([...locals, centralBytes, end]);
}

/* 供开发自测和下载字节核验使用：只接受本模块写出的非压缩 ZIP，逐项重算 CRC。 */
export function unzipStore(input) {
  const bytes = new Uint8Array(input), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("ZIP 没有结束记录");
  const count = view.getUint16(eocd + 10, true), centralAt = view.getUint32(eocd + 16, true);
  const out = {};
  let at = centralAt;
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("ZIP 中央目录损坏");
    const method = view.getUint16(at + 10, true), crc = view.getUint32(at + 16, true), size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true), extraLen = view.getUint16(at + 30, true), commentLen = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true), name = decoder.decode(bytes.slice(at + 46, at + 46 + nameLen));
    if (method !== 0 || view.getUint32(localAt, true) !== 0x04034b50) throw new Error("ZIP 条目不是存储方式或本地头损坏");
    const localName = view.getUint16(localAt + 26, true), localExtra = view.getUint16(localAt + 28, true), dataAt = localAt + 30 + localName + localExtra;
    const localNameText = decoder.decode(bytes.slice(localAt + 30, localAt + 30 + localName));
    if (localNameText !== name) throw new Error("ZIP 本地头与中央目录的文件名不一致");
    const data = bytes.slice(dataAt, dataAt + size);
    if (data.length !== size || crc32(data) !== crc) throw new Error("ZIP CRC 不一致：" + name);
    out[name] = data;
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function xmlEscape(value) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
}
function wordText(value) {
  const parts = String(value ?? "").split(/\r?\n/);
  return parts.map((part, i) => '<w:r><w:t xml:space="preserve">' + xmlEscape(part) + "</w:t>" + (i < parts.length - 1 ? "<w:br/>" : "") + "</w:r>").join("");
}
function paragraph(text, style = "") {
  return '<w:p>' + (style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : "") + wordText(text) + "</w:p>";
}
function table(rows) {
  const columns = (rows || []).reduce((n, row) => Math.max(n, row.length), 0);
  const width = Math.floor(9026 / Math.max(1, columns));
  const grid = '<w:tblGrid>' + ('<w:gridCol w:w="' + width + '"/>').repeat(columns) + '</w:tblGrid>';
  return '<w:tbl><w:tblPr><w:tblW w:w="9026" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>' + grid +
    rows.map(row => "<w:tr>" + row.map(cell => '<w:tc><w:tcPr><w:tcW w:w="' + width + '" w:type="dxa"/></w:tcPr>' + paragraph(cell) + "</w:tc>").join("") + "</w:tr>").join("") + "</w:tbl>";
}

export function docxFromBlocks(blocks) {
  const body = (blocks || []).map(b => b.type === "table" ? table(b.rows || []) : paragraph(b.text, b.type === "title" ? "Title" : b.type === "h1" ? "Heading1" : b.type === "h2" ? "Heading2" : "")).join("");
  const document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>';
  const files = [
    { name: "[Content_Types].xml", data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>' },
    { name: "_rels/.rels", data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: "word/document.xml", data: document },
    { name: "word/_rels/document.xml.rels", data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: "word/styles.xml", data: '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style></w:styles>' },
  ];
  return zipStore(files);
}
