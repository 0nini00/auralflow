const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

// 从 custom-source-isolation.test.cjs 提取的桥页面加载夹具：多个测试共用。
const assets = path.resolve(__dirname, "../../android/app/src/main/assets/lx_bridge");

function bridge(options = {}) {
  const messages = [];
  let receive;
  const consoleError = options.onConsoleError ?? (message => messages.push({ type: "console-error", message }));
  const context = vm.createContext({
    console: {
      log: () => {}, info: () => {}, warn: () => {}, debug: () => {},
      error: (...args) => consoleError(args.map(String).join(" ")),
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    atob: value => Buffer.from(value, "base64").toString("binary"),
    btoa: value => Buffer.from(value, "binary").toString("base64"),
    encodeText: value => [...new TextEncoder().encode(value)],
    decodeText: value => new TextDecoder().decode(value),
    crypto: { getRandomValues: value => crypto.randomFillSync(value) },
    ReactNativeWebView: {
      postMessage: value => {
        if (options.postMessageThrows) throw new Error("postMessage unavailable");
        messages.push(JSON.parse(value));
      },
    },
    addEventListener: (_name, handler) => { receive = handler; },
  });
  vm.runInContext("globalThis.window=globalThis; globalThis.self=globalThis; globalThis.top=globalThis; globalThis.parent=globalThis;", context);
  vm.runInContext(`(() => {
    const encode=encodeText, decode=decodeText;
    delete globalThis.encodeText; delete globalThis.decodeText;
    globalThis.TextEncoder=class TextEncoder { encode(value) { return new Uint8Array(encode(value)); } };
    globalThis.TextDecoder=class TextDecoder { decode(value) { return decode(value); } };
  })();`, context);
  const html = fs.readFileSync(path.join(assets, "index.html"), "utf8");
  for (const match of html.matchAll(/<script(?: src="\.\/([^"]+)")?>([\s\S]*?)<\/script>/g)) {
    const source = match[1] ? fs.readFileSync(path.join(assets, match[1]), "utf8") : match[2];
    vm.runInContext(source, context, { timeout: 5000, displayErrors: false, filename: match[1] || "lx-bridge-inline.js" });
  }
  const send = data => receive({ data: JSON.stringify(data) });
  const run = (script, rid = "fixture") => send({ type: "run", rid, script, scriptInfo: {} });
  return { messages, run, send, context };
}

module.exports = { bridge };
