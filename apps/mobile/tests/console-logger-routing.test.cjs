const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const mobileRoot = path.resolve(__dirname, "..");
const read = relativePath => fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

// 4a694b7 确立的规则：绕过落盘日志的 console.* 一律改走 logger。
// 这些文件此前存在直接 console.warn 的散点，这里断言落盘路由已收口。
const cases = [
  {
    file: "src/services/wyPlaylistService.ts",
    line: /logger\.warn\("补齐网易云歌单歌曲失败/,
    note: "歌单补齐失败必须落盘（logger.warn）",
  },
  {
    file: "src/services/weapi.ts",
    line: /logger\.warn\("\[weapi\] 原生加密不可用/,
    note: "weapi 原生回退必须落盘（logger.warn）",
  },
  {
    file: "src/services/wyScrobbleService.ts",
    line: /logger\.warn\("网易云听歌打点失败/,
    note: "打点失败必须落盘（logger.warn）",
  },
];

for (const { file, line, note } of cases) {
  test(`${note}：${file}`, () => {
    const source = read(file);
    assert.match(source, line);
    // 文件内不再有裸 console.*（logger.ts 自己写 console 是它的实现细节，不在清单内）
    const bareConsole = source.match(/(^|[^.\w])console\.(log|warn|error|info)\(/);
    assert.equal(bareConsole, null, `${file} 仍有绕过 logger 的 console.*：${bareConsole?.[0]}`);
  });
}

test("三个文件都引入了 logger", () => {
  for (const file of cases.map(item => item.file)) {
    assert.match(read(file), /import \{ logger \} from/, `${file} 缺少 logger import`);
  }
});
