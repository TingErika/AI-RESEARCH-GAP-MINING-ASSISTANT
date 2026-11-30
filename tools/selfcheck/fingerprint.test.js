/* 自测：fingerprint.js（文件内容的 SHA-256 指纹） */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sha256Hex, fingerprint, toBytes, bytesToHex } from "../../web/app/core/fingerprint.js";

test("SHA-256 已知的几个标准值", async () => {
  assert.equal(await sha256Hex(new Uint8Array(0)), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(await sha256Hex(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(await sha256Hex(new TextEncoder().encode("人工智能")), createHash("sha256").update("人工智能").digest("hex"));
});

test("大文件（20 MB）的结果和 Node 自带的一样，小写 64 位", async () => {
  const big = new Uint8Array(20 * 1024 * 1024 + 7);
  for (let i = 0; i < big.length; i += 4099) big[i] = (i * 7) & 255;
  const mine = await sha256Hex(big);
  assert.equal(mine, createHash("sha256").update(big).digest("hex"));
  assert.match(mine, /^[0-9a-f]{64}$/);
});

test("Uint8Array、ArrayBuffer、DataView 视图算出来一样", async () => {
  const u8 = new TextEncoder().encode("same bytes, different containers");
  const ab = u8.buffer.slice(0);
  const view = new DataView(ab);
  const sub = new Uint8Array(ab, 5, 10);
  assert.equal(await sha256Hex(u8), await sha256Hex(ab));
  assert.equal(await sha256Hex(view), await sha256Hex(u8));
  assert.equal(await sha256Hex(sub), createHash("sha256").update(u8.subarray(5, 15)).digest("hex"));
  assert.equal(fingerprint, sha256Hex);
});

test("内容相同的副本指纹相同，改一个字节就不同；不看文件名", async () => {
  const a = new TextEncoder().encode("版本一的内容");
  const b = Uint8Array.from(a);
  const c = Uint8Array.from(a); c[0] ^= 1;
  assert.equal(await sha256Hex(a), await sha256Hex(b));
  assert.notEqual(await sha256Hex(a), await sha256Hex(c));
  assert.notEqual(await sha256Hex(new TextEncoder().encode("版本二的内容")), await sha256Hex(a));
});

test("bytesToHex 和 toBytes", () => {
  assert.equal(bytesToHex(Uint8Array.from([0, 1, 255, 16])), "0001ff10");
  assert.deepEqual(toBytes([1, 2, 3]), Uint8Array.from([1, 2, 3]));
  assert.throws(() => toBytes("字符串不行"), TypeError);
});
