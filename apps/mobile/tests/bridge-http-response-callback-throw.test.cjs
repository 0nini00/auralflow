const test = require("node:test");
const assert = require("node:assert/strict");
const { bridge } = require("./helpers/bridgeFixture.cjs");

// requestHandler 经 Promise.resolve().then 分发，脚本侧动作要 flush 微任务后才可见
const flush = () => new Promise(setImmediate);

// WebView 桥的失败路径：httpPending 封顶、回调抛错不中断 listener、postMessage 失败留痕。

test("脚本回调抛异常不中断 listener，消息处理继续", async () => {
  const h = bridge();
  h.run("lx.on(lx.EVENT_NAMES.request, function () { return new Promise(function (resolve) { lx.request('https://fixture.invalid', {}, function () { throw new Error('callback boom'); }); }); }); lx.send(lx.EVENT_NAMES.inited, {});", "throwing");
  h.send({ type: "request", rid: "throwing", id: "r1", payload: {} });
  await flush();
  const http = h.messages.find(item => item.type === "http");
  assert.ok(http, "脚本请求应发出 http 消息");
  // 回调收到应答后抛错：listener 必须吞下这次抛错继续工作
  assert.doesNotThrow(() => h.send({ type: "http-response", rid: "throwing", id: http.id, body: {} }));
  // listener 仍存活：另一个 runtime 的请求照常处理（同一 runtime 的脚本 promise
  // 因自身回调抛错而悬挂，属于脚本缺陷，宿主不再受理其新请求）
  h.run("lx.on(lx.EVENT_NAMES.request, function () { return 'ok'; }); lx.send(lx.EVENT_NAMES.inited, {});", "healthy");
  h.send({ type: "request", rid: "healthy", id: "r2", payload: {} });
  await flush();
  assert.ok(
    h.messages.some(item => item.type === "request-response" && item.rid === "healthy" && item.result === "ok"),
    "回调抛错后 listener 仍能处理新 runtime 的消息",
  );
});

test("回调正常时 promise 链路仍完整（未改动成功路径）", async () => {
  const h = bridge();
  h.run("lx.on(lx.EVENT_NAMES.request, function () { return new Promise(function (resolve) { lx.request('https://fixture.invalid', {}, function (err) { resolve(err ? 'failed' : 'ok'); }); }); }); lx.send(lx.EVENT_NAMES.inited, {});");
  h.send({ type: "request", rid: "fixture", id: "r1", payload: {} });
  await flush();
  const http = h.messages.find(item => item.type === "http");
  h.send({ type: "http-response", rid: "fixture", id: http.id, body: {} });
  await flush();
  const settled = h.messages.find(item => item.type === "request-response" && item.id === "r1");
  assert.equal(settled.result, "ok");
});

test("httpPending 达到上限后新请求按错误回调拒绝，不无限排队", async () => {
  const h = bridge();
  // SES Compartment 的全局对宿主不可见，溢出错误经 updateAlert 带出
  h.run("lx.on(lx.EVENT_NAMES.request, function (payload) { var overflow = []; for (var i = 0; i < payload.count; i++) { lx.request('https://fixture.invalid/' + i, {}, function (err) { if (err) overflow.push(String(err.message)); }); } lx.send(lx.EVENT_NAMES.updateAlert, { overflow: overflow }); return 'issued'; }); lx.send(lx.EVENT_NAMES.inited, {});");
  // 一条取链里连续发起 65 个 lx.request：前 64 个占满 httpPending，第 65 个被立即拒绝
  h.send({ type: "request", rid: "fixture", id: "fill", payload: { count: 65 } });
  await flush();
  const issued = h.messages.filter(item => item.type === "http");
  assert.equal(issued.length, 64, `上限 64，第 65 条不应再发出 http 消息，实际 ${issued.length}`);
  const alert = h.messages.find(item => item.type === "updateAlert");
  assert.ok(alert && Array.isArray(alert.alert.overflow), "溢出错误应经回调带给脚本");
  assert.equal(alert.alert.overflow.length, 1, "第 65 条回调应收到错误");
  assert.match(alert.alert.overflow[0], /并发请求过多/);
});

test("postMessage 失败时 console.error 留痕而不是静默吞掉", () => {
  const errors = [];
  const h = bridge({ postMessageThrows: true, onConsoleError: message => errors.push(message) });
  h.run("lx.send(lx.EVENT_NAMES.inited, {});");
  assert.ok(
    errors.some(message => /postMessage failed/.test(message)),
    `postMessage 抛错应留痕，实际 console.error：${JSON.stringify(errors)}`,
  );
});
