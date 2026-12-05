const assert = require("node:assert/strict");
const test = require("node:test");
const { createLoader } = require("./helpers/loadTs.cjs");

const { base64ToBytes, bytesToBase64, atobSafe } = createLoader({})("src/utils/base64.ts");

test("URL-safe 字母表（- 和 _）映射回标准表后正确解码", () => {
  // "a-b_" 在标准表下是 "a+b/"，对应字节与标准编码一致
  assert.deepEqual(base64ToBytes("a-b_"), base64ToBytes("a+b/"));
  // 双向：标准编码的 URL-safe 变体解出原始字节
  const bytes = new Uint8Array([251, 255, 190]);
  const std = bytesToBase64(bytes);
  const urlSafe = std.replace(/\+/g, "-").replace(/\//g, "_");
  assert.deepEqual([...base64ToBytes(urlSafe)], [...bytes]);
});

test("带换行/空白的 base64 仍然兼容（剥掉空白后解码）", () => {
  const std = bytesToBase64(new Uint8Array([1, 2, 3, 4, 5]));
  assert.deepEqual([...base64ToBytes(`${std.slice(0, 4)}\n${std.slice(4)}  `)], [...base64ToBytes(std)]);
});

test("真正非法的字符抛错，不再静默剔除产生错误字节", () => {
  assert.throws(() => base64ToBytes("abc!def"), /非法/);
  assert.throws(() => base64ToBytes("ab@c"), /非法/);
  // 静默剔除旧行为会把 "!" 当分隔符，解出完全错误的字节还无任何痕迹
  assert.throws(() => base64ToBytes("!!"), /非法/);
});

test("atobSafe 优先全局 atob，回退实现与字节级解码一致", () => {
  const std = bytesToBase64(new Uint8Array([104, 105]));
  assert.equal(atobSafe(std), String.fromCharCode(104, 105));
});
