/* 开发自测：无依赖 ZIP/OOXML Word。v0.3（表格网格 schema 与页宽布局回归）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { crc32, zipStore, unzipStore, docxFromBlocks, xmlEscape } from "../../web/app/core/docx.js";

const decoder = new TextDecoder("utf-8");

test("CRC32 与 ZIP：标准测试向量、UTF-8 文件名、本地头/中央目录/结束记录、逐条 CRC", () => {
  assert.equal(crc32("123456789"), 0xcbf43926);
  const bytes = zipStore([{ name: "word/document.xml", data: "<xml>中文 &amp;</xml>" }, { name: "中文.txt", data: "正文" }]);
  assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);
  assert.equal(new DataView(bytes.buffer).getUint32(bytes.length - 22, true), 0x06054b50);
  const files = unzipStore(bytes);
  assert.deepEqual(Object.keys(files).sort(), ["word/document.xml", "中文.txt"]);
  assert.equal(decoder.decode(files["word/document.xml"]), "<xml>中文 &amp;</xml>");
  assert.equal(decoder.decode(files["中文.txt"]), "正文");
  const broken = bytes.slice(); broken[40] ^= 1;
  assert.throws(() => unzipStore(broken), /CRC|损坏|不一致/);
});

test("DOCX 是真正 OOXML：内容类型、关系、正文和样式齐全；中文、表格、XML 特殊字符保留为安全文本", () => {
  const bytes = docxFromBlocks([
    { type: "title", text: "报告 中文 & <安全>" },
    { type: "h1", text: "主题概览" },
    { type: "table", rows: [["编号", "原文"], ["Q1", "<script>alert(1)</script> & 中文"]] },
  ]);
  const files = unzipStore(bytes);
  assert.deepEqual(Object.keys(files).sort(), ["[Content_Types].xml", "_rels/.rels", "word/_rels/document.xml.rels", "word/document.xml", "word/styles.xml"]);
  const doc = decoder.decode(files["word/document.xml"]);
  assert.match(doc, /<w:document[^>]+wordprocessingml/);
  assert.match(doc, /报告 中文 &amp; &lt;安全&gt;/);
  assert.match(doc, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(!doc.includes("<script>"));
  assert.match(doc, /<w:tbl>[\s\S]*Q1[\s\S]*<\/w:tbl>/);
  assert.match(doc, /<w:tblGrid>(?:<w:gridCol w:w="4513"\/>){2}<\/w:tblGrid><w:tr>/);
  assert.match(doc, /<w:tblW w:w="9026" w:type="dxa"\/>/);
  assert.match(doc, /<w:tblLayout w:type="fixed"\/>/);
  assert.ok(doc.indexOf("<w:tblPr>") < doc.indexOf("<w:tblGrid>") && doc.indexOf("<w:tblGrid>") < doc.indexOf("<w:tr>"), "tblGrid 必须在 tblPr 后、首行前");
  assert.match(doc, /w:sectPr/);
  assert.equal(xmlEscape("<&>\"'"), "&lt;&amp;&gt;&quot;&apos;");
});

test("DOCX 多段与换行仍是合法段落/运行结构；输入不能生成额外 OOXML 标签", () => {
  const files = unzipStore(docxFromBlocks([{ type: "p", text: "第一行\n第二行</w:t><w:script>坏</w:script>" }]));
  const doc = decoder.decode(files["word/document.xml"]);
  assert.match(doc, /第一行<\/w:t><w:br\/><\/w:r>/);
  assert.match(doc, /&lt;\/w:t&gt;&lt;w:script&gt;坏&lt;\/w:script&gt;/);
  assert.ok(!doc.includes("<w:script>"));
});
