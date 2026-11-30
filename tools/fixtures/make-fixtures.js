/* 造自测用的小文件（只用手写的 PDF，不依赖任何第三方库）。
   用法：node tools/fixtures/make-fixtures.js [输出目录]     默认写到 tools/selfcheck/out/fixtures/
   或者 import { makeFixtures } 后调用 makeFixtures(dir)，返回清单。

   造出这些：
     text-en.pdf        一页英文文字（Helvetica），能读出文字
     text-zh.pdf        一页中文（未嵌入的 STSong-Light，用 UniGB-UCS2-H 编码，读 cmaps），能读出文字
     text-en-copy.pdf   和 text-en.pdf 内容完全相同（指纹相同）
     text-en-other.pdf  和 text-en.pdf 文件名像、内容不同（指纹不同）
     truncated.pdf      把 text-en.pdf 截掉后面 40%（没有 xref 和 %%EOF）
     garbage.pdf        随机字节，不是 PDF
     encrypted.pdf      带打开密码（密码 test）：标准安全处理器 R2，MD5 加 RC4（RC4 在下面自己实现） */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

/* ---------- 最小的 PDF 拼装器 ---------- */

function assemblePdf(objects, trailerExtra = "") {
  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += i + 1 + " 0 obj\n" + body + "\nendobj\n";
  });
  const xref = out.length;
  out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const off of offsets) out += String(off).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R" + (trailerExtra ? " " + trailerExtra : "") + " >>\nstartxref\n" + xref + "\n%%EOF\n";
  /* 字符串里的字符数就是字节数（只有 latin1），所以偏移是对的 */
  return Buffer.from(out, "latin1");
}

function streamObject(dict, data) {
  return "<< " + dict + " /Length " + data.length + " >>\nstream\n" + data + "\nendstream";
}

const TEXT_EN = "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs. 0123456789.";
const TEXT_ZH = "本文研究人工智能对就业的影响。研究发现，生成式人工智能应用显著降低了岗位平均薪资。机制研究表明，现阶段的岗位替代效应大于生产率提升效应。进一步分析发现，高学历劳动者受到的影响较小，而低学历劳动者受到的冲击更大。";
const PASSWORD = "test";

function pdfTextEn() {
  const content = "BT /F1 12 Tf 72 720 Td (" + TEXT_EN + ") Tj ET";
  return assemblePdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    streamObject("", content),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]);
}

function pdfTextEnOther() {
  const content = "BT /F1 12 Tf 72 720 Td (A different sentence with enough letters to count as readable text.) Tj ET";
  return assemblePdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    streamObject("", content),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]);
}

/* 中文：Type0 字体，不嵌入，靠 cmaps 读字。文字串用 UCS-2 大端的十六进制，每行 36 个字 */
function pdfTextZh() {
  const chars = Array.from(TEXT_ZH);
  const lines = [];
  for (let i = 0; i < chars.length; i += 36) lines.push(chars.slice(i, i + 36).map(ch => ch.charCodeAt(0).toString(16).padStart(4, "0")).join("").toUpperCase());
  const content = "BT /F1 10 Tf 36 750 Td" + lines.map(h => " <" + h + "> Tj 0 -16 Td").join("") + " ET";
  return assemblePdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    streamObject("", content),
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 5 >> /FontDescriptor 7 0 R /DW 1000 >>",
    "<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 737 /StemV 80 >>",
  ]);
}

/* ---------- 带密码的 PDF：标准安全处理器 R2（MD5 + RC4） ---------- */
/* RC4（十几行） */
function rc4(key, data) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 255;
    const t = S[i]; S[i] = S[j]; S[j] = t;
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + S[i]) & 255;
    const t = S[i]; S[i] = S[j]; S[j] = t;
    out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}
const md5 = bytes => new Uint8Array(createHash("md5").update(bytes).digest());
const PAD = Uint8Array.from([0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
  0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A]);
function padPassword(pw) {
  /* 补齐到 32 字节：密码不够长时，把补位串从头开始接在后面 */
  const b = Buffer.from(pw, "latin1").subarray(0, 32);
  const out = new Uint8Array(32);
  out.set(b);
  out.set(PAD.subarray(0, 32 - b.length), b.length);
  return out;
}
const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("").toUpperCase();

function pdfEncrypted() {
  const userPad = padPassword(PASSWORD);
  const ownerPad = padPassword(PASSWORD);                      /* 没设单独的拥有者密码，就用使用者密码 */
  const P = -4;
  const P_LE = new Uint8Array([P & 255, (P >> 8) & 255, (P >> 16) & 255, (P >> 24) & 255]);
  const fileId = md5(Buffer.from("fixture-id-0001"));
  /* O：MD5(拥有者密码补齐) 的前 5 字节做 RC4 密钥，加密使用者密码补齐串 */
  const O = rc4(md5(ownerPad).subarray(0, 5), userPad);
  /* 文件密钥：MD5(使用者密码补齐串 + O + P + ID) 的前 5 字节（R2 不迭代） */
  const keyInput = new Uint8Array(32 + 32 + 4 + 16);
  keyInput.set(userPad, 0); keyInput.set(O, 32); keyInput.set(P_LE, 64); keyInput.set(fileId, 68);
  const fileKey = md5(keyInput).subarray(0, 5);
  /* U：用文件密钥 RC4 加密补齐串 */
  const U = rc4(fileKey, PAD);
  const encryptDict = "<< /Filter /Standard /V 1 /R 2 /Length 40 /O <" + hex(O) + "> /U <" + hex(U) + "> /P " + P + " >>";
  /* 内容流是 4 号对象，用对象密钥加密：MD5(文件密钥 + 对象号 3 字节 + 代号 2 字节) 的前 10 字节。
     流里面的字符串不单独加密（整个流加密一次就够了），写成十六进制串免得受括号转义影响 */
  const objKeyInput = new Uint8Array(5 + 3 + 2);
  objKeyInput.set(fileKey, 0);
  objKeyInput.set([4, 0, 0, 0, 0], 5);
  const objKey = md5(objKeyInput).subarray(0, 10);
  const innerHex = Array.from(Buffer.from(TEXT_EN, "latin1"), b => b.toString(16).padStart(2, "0")).join("");
  const plain = Buffer.from("BT /F1 12 Tf 72 720 Td <" + innerHex + "> Tj ET", "latin1");
  const cipher = Buffer.from(rc4(objKey, plain));
  return assemblePdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    streamObject("", cipher.toString("latin1")),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    encryptDict,
  ], "/Encrypt 6 0 R /ID [<" + hex(fileId) + "> <" + hex(fileId) + ">]");
}

function garbageBytes(n) {
  /* 固定种子的伪随机，造出来的文件每次一样 */
  let x = 12345;
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; out[i] = (x >> 16) & 255; }
  return out;
}

/* ---------- 写文件 ---------- */

export async function makeFixtures(dir) {
  await mkdir(dir, { recursive: true });
  const textEn = pdfTextEn();
  const files = {
    "text-en.pdf": { bytes: textEn, expect: "能读出文字" },
    "text-zh.pdf": { bytes: pdfTextZh(), expect: "能读出文字" },
    "text-en-copy.pdf": { bytes: Buffer.from(textEn), expect: "和 text-en.pdf 指纹相同" },
    "text-en-other.pdf": { bytes: pdfTextEnOther(), expect: "和 text-en.pdf 指纹不同" },
    "truncated.pdf": { bytes: textEn.subarray(0, Math.floor(textEn.length * 0.6)), expect: "已损坏（或者 pdf.js 把它恢复出来）" },
    "garbage.pdf": { bytes: garbageBytes(2048), expect: "已损坏" },
    "encrypted.pdf": { bytes: pdfEncrypted(), password: PASSWORD, expect: "带密码；给密码 test 后能读出文字" },
  };
  const manifest = {};
  for (const [name, info] of Object.entries(files)) {
    const file = path.join(dir, name);
    await writeFile(file, info.bytes);
    manifest[name] = { file, size: info.bytes.length, expect: info.expect, ...(info.password ? { password: info.password } : {}) };
  }
  return manifest;
}

/* 当命令行脚本运行时 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "selfcheck", "out", "fixtures");
  const manifest = await makeFixtures(dir);
  console.log("造好了 " + Object.keys(manifest).length + " 个文件，放在 " + dir);
  for (const [name, m] of Object.entries(manifest)) console.log("  " + name + "（" + m.size + " 字节）：" + m.expect);
}
