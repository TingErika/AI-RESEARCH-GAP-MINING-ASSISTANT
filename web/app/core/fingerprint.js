/* 文件内容的指纹：SHA-256，小写十六进制（04 的 P4、P36）。
   按文件内容算，不看文件名。重复文件判重、标签笔记对回文献都用它。
   浏览器里 crypto.subtle 只在安全环境下有（https、localhost）。 */

export function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return Uint8Array.from(data);
  throw new TypeError("算指纹需要字节数组（Uint8Array、ArrayBuffer 或类数组）");
}

export function bytesToHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

/* 返回 Promise<string>，64 个小写十六进制字符 */
export async function sha256Hex(data) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("这个环境没有 crypto.subtle，算不了指纹（网页需要用 https 或 localhost 打开）");
  const digest = await subtle.digest("SHA-256", toBytes(data));
  return bytesToHex(new Uint8Array(digest));
}

/* 文件指纹 = 内容的 SHA-256。单独起个名字，方便以后要换算法时只改这里 */
export const fingerprint = sha256Hex;
