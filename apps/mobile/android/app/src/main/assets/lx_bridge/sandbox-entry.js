'use strict';
// ============ LX 音源 Android JavaScriptEngine (V8 Isolate) 桥入口 ============
// 协议与 lx_bridge/index.html 完全一致，差异仅在传输层与无 DOM 环境的最小 polyfill：
//   - Isolate → 宿主：console.log('__LX_BRIDGE_MSG__' + JSON.stringify(msg))
//   - 宿主 → Isolate：globalThis.__lxReceive(jsonString)
//   - 定时器：通过 __LX_BRIDGE_TIMER__ / __LX_BRIDGE_TIMER_CLEAR__ 委托宿主 ScheduledExecutorService

(function () {
  var MSG_PREFIX = '__LX_BRIDGE_MSG__';
  var TIMER_SET_PREFIX = '__LX_BRIDGE_TIMER_SET__';
  var TIMER_CLEAR_PREFIX = '__LX_BRIDGE_TIMER_CLEAR__';

  var rawConsoleLog = console.log.bind(console);
  var rawConsoleError = console.error.bind(console);

  // 1. 宿主定时器桥（Isolate 无内置 setTimeout/setInterval）
  var nextTimerId = 1;
  var timerMap = new Map();

  function hostSetTimeout(fn, delay) {
    if (typeof fn !== 'function') throw new TypeError('定时器只接受函数');
    var args = Array.prototype.slice.call(arguments, 2);
    var id = nextTimerId++;
    var ms = Math.max(0, Number(delay) || 0);
    timerMap.set(id, { fn: fn, args: args, repeating: false });
    rawConsoleLog(TIMER_SET_PREFIX + JSON.stringify({ id: id, delay: ms, repeating: false }));
    return id;
  }

  function hostSetInterval(fn, delay) {
    if (typeof fn !== 'function') throw new TypeError('定时器只接受函数');
    var args = Array.prototype.slice.call(arguments, 2);
    var id = nextTimerId++;
    var ms = Math.max(10, Number(delay) || 10);
    timerMap.set(id, { fn: fn, args: args, repeating: true });
    rawConsoleLog(TIMER_SET_PREFIX + JSON.stringify({ id: id, delay: ms, repeating: true }));
    return id;
  }

  function hostClearTimer(id) {
    if (!timerMap.delete(id)) return;
    rawConsoleLog(TIMER_CLEAR_PREFIX + String(id));
  }

  globalThis.__lxFireTimer = function (id) {
    var entry = timerMap.get(id);
    if (!entry) return;
    if (!entry.repeating) timerMap.delete(id);
    try {
      entry.fn.apply(undefined, entry.args);
    } catch (e) {
      rawConsoleError('lx-bridge timer callback threw:', e && e.message ? e.message : e);
    }
  };

  globalThis.setTimeout = hostSetTimeout;
  globalThis.clearTimeout = hostClearTimer;
  globalThis.setInterval = hostSetInterval;
  globalThis.clearInterval = hostClearTimer;

  // 2. 最小 Web API polyfill：atob / btoa / TextEncoder / TextDecoder / crypto.getRandomValues
  if (typeof globalThis.atob !== 'function') {
    var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    globalThis.atob = function (input) {
      var str = String(input).replace(/[\t\n\f\r ]+/g, '');
      if (str.length % 4 === 1) throw new Error('InvalidCharacterError: base64 string length');
      var output = '';
      var bc = 0, bs = 0, buffer, idx = 0;
      while ((buffer = str.charAt(idx++))) {
        buffer = B64_CHARS.indexOf(buffer);
        if (buffer === -1) continue;
        if (buffer === 64) break;
        bs = bc % 4 ? bs * 64 + buffer : buffer;
        if (bc++ % 4) output += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6)));
      }
      return output;
    };
  }

  if (typeof globalThis.btoa !== 'function') {
    var B64_ENC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    globalThis.btoa = function (input) {
      var str = String(input);
      var output = '';
      for (var block = 0, charCode, i = 0, map = B64_ENC;
        str.charAt(i | 0) || ((map = '='), i % 1);
        output += map.charAt(63 & (block >> (8 - (i % 1) * 8)))) {
        charCode = str.charCodeAt((i += 3 / 4));
        if (charCode > 0xff) throw new Error('InvalidCharacterError: btoa non-latin1');
        block = (block << 8) | charCode;
      }
      return output;
    };
  }

  if (typeof globalThis.TextEncoder !== 'function') {
    globalThis.TextEncoder = function TextEncoder() {};
    globalThis.TextEncoder.prototype.encode = function (str) {
      var s = String(str);
      var bytes = [];
      for (var i = 0; i < s.length; i++) {
        var code = s.charCodeAt(i);
        if (code < 0x80) {
          bytes.push(code);
        } else if (code < 0x800) {
          bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
          var next = s.charCodeAt(++i);
          var cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
          bytes.push(
            0xf0 | (cp >> 18),
            0x80 | ((cp >> 12) & 0x3f),
            0x80 | ((cp >> 6) & 0x3f),
            0x80 | (cp & 0x3f)
          );
        } else {
          bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        }
      }
      return new Uint8Array(bytes);
    };
  }

  if (typeof globalThis.TextDecoder !== 'function') {
    globalThis.TextDecoder = function TextDecoder() {};
    globalThis.TextDecoder.prototype.decode = function (input) {
      var bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
      var out = '';
      var i = 0;
      while (i < bytes.length) {
        var c = bytes[i++];
        if (c < 0x80) {
          out += String.fromCharCode(c);
        } else if (c < 0xe0) {
          out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
        } else if (c < 0xf0) {
          out += String.fromCharCode(
            ((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)
          );
        } else {
          var cp =
            ((c & 0x07) << 18) |
            ((bytes[i++] & 0x3f) << 12) |
            ((bytes[i++] & 0x3f) << 6) |
            (bytes[i++] & 0x3f);
          cp -= 0x10000;
          out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        }
      }
      return out;
    };
  }

  if (typeof globalThis.crypto !== 'object' || typeof globalThis.crypto.getRandomValues !== 'function') {
    globalThis.crypto = {
      getRandomValues: function (arr) {
        if (globalThis.forge && globalThis.forge.random) {
          var bin = globalThis.forge.random.getBytesSync(arr.byteLength);
          var u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
          for (var i = 0; i < u8.length; i++) u8[i] = bin.charCodeAt(i);
          return arr;
        }
        var u8Fallback = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
        for (var j = 0; j < u8Fallback.length; j++) u8Fallback[j] = Math.floor(Math.random() * 256);
        return arr;
      },
    };
  }

  // 3. 冻结 intrinsics（SES 已在此文件之前加载）
  lockdown();

  var post = function (msg) {
    try {
      rawConsoleLog(MSG_PREFIX + JSON.stringify(msg));
    } catch (e) {
      rawConsoleError('lx-bridge postMessage failed:', e && e.message ? e.message : e);
    }
  };

  var EVENT_NAMES = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' };
  var runtimes = new Map();

  function makeUtils() {
    var vendor = globalThis.__lxVendor || {};
    var CryptoJS = vendor.CryptoJS;
    var pako = vendor.pako;
    function toBytes(value, encoding) {
      if (typeof value === 'string') {
        if (encoding === 'base64') {
          var bin = atob(value);
          var out = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
          return out;
        }
        if (encoding === 'hex') {
          var hout = new Uint8Array(value.length / 2);
          for (var j = 0; j < hout.length; j++) hout[j] = parseInt(value.substr(j * 2, 2), 16);
          return hout;
        }
        return new TextEncoder().encode(value);
      }
      if (ArrayBuffer.isView(value)) {
        return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      }
      return new Uint8Array(value);
    }
    function bytesToBinaryString(bytes) {
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return s;
    }
    function bytesToString(bytes, format) {
      if (format === 'hex') {
        var h = '';
        for (var i = 0; i < bytes.length; i++) h += bytes[i].toString(16).padStart(2, '0');
        return h;
      }
      if (format === 'base64') return btoa(bytesToBinaryString(bytes));
      if (format === 'binary') return bytesToBinaryString(bytes);
      return new TextDecoder().decode(bytes);
    }
    function bytesToWordArray(bytes) {
      var words = [];
      for (var i = 0; i < bytes.length; i++) words[i >>> 2] |= bytes[i] << (24 - (i % 4) * 8);
      return CryptoJS.lib.WordArray.create(words, bytes.length);
    }
    function wordArrayToBytes(wa) {
      var words = wa.words || [];
      var out = new Uint8Array(wa.sigBytes);
      for (var i = 0; i < out.length; i++) out[i] = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
      return out;
    }
    return {
      crypto: {
        aesEncrypt: function (buffer, mode, key, iv) {
          var encrypted = CryptoJS.AES.encrypt(
            bytesToWordArray(toBytes(buffer)), bytesToWordArray(toBytes(key)),
            {
              iv: iv == null ? undefined : bytesToWordArray(toBytes(iv)),
              mode: /ecb/i.test(mode) ? CryptoJS.mode.ECB : CryptoJS.mode.CBC,
              padding: CryptoJS.pad.Pkcs7,
            }
          );
          return wordArrayToBytes(encrypted.ciphertext);
        },
        rsaEncrypt: function (buffer, key) {
          var data = toBytes(buffer);
          var binary = '';
          for (var b = 0; b < data.length; b++) binary += String.fromCharCode(data[b]);
          var encrypted = globalThis.forge.pki.publicKeyFromPem(key).encrypt(binary, 'RAW');
          var out = new Uint8Array(encrypted.length);
          for (var p = 0; p < encrypted.length; p++) out[p] = encrypted.charCodeAt(p);
          return out;
        },
        md5: function (value) { return CryptoJS.MD5(value).toString(); },
        randomBytes: function (size) {
          var bytes = new Uint8Array(size);
          crypto.getRandomValues(bytes);
          return bytes;
        },
      },
      buffer: {
        from: function (value, encoding) { return toBytes(value, encoding); },
        bufToString: function (buf, format) { return bytesToString(toBytes(buf), format); },
      },
      zlib: {
        inflate: function (value, options) {
          var fmt = options && typeof options === 'object' ? (options.format || 'deflate') : 'deflate';
          var fn = fmt === 'gzip' ? pako.inflate : (fmt === 'deflate-raw' || fmt === 'unzip' ? pako.inflateRaw : pako.inflate);
          return Promise.resolve(fn(toBytes(value)));
        },
        deflate: function (value) { return Promise.resolve(pako.deflate(toBytes(value))); },
      },
    };
  }

  function makeLx(rid, scriptInfo) {
    var rt = runtimes.get(rid);
    return {
      EVENT_NAMES: EVENT_NAMES,
      request: function (url, options, callback) {
        if (runtimes.get(rid) !== rt) return;
        if (rt.httpPending.size >= 64) {
          callback(new Error('自定义音源并发请求过多'), null, null);
          return;
        }
        var id = 'http-' + rid + '-' + Math.random().toString(36).slice(2);
        rt.httpPending.set(id, callback);
        var opts = options || {};
        var isBinary = function (val) { return val instanceof Uint8Array || val instanceof ArrayBuffer; };
        var toBase64 = function (val) {
          var u8 = val instanceof Uint8Array ? val : new Uint8Array(val);
          var bin = '';
          for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
          return { __lxBase64: btoa(bin) };
        };
        var encode = function (val) {
          if (isBinary(val)) return toBase64(val);
          if (Array.isArray(val)) return val.map(encode);
          if (typeof val === 'object' && val !== null) {
            var out = {};
            Object.keys(val).forEach(function (key) { out[key] = encode(val[key]); });
            return out;
          }
          return val;
        };
        var safeOpts = {};
        Object.keys(opts).forEach(function (k) { safeOpts[k] = encode(opts[k]); });
        post({ type: 'http', rid: rid, id: id, ownerId: rt.activeRequest, url: String(url), options: safeOpts });
      },
      send: function (eventName, data) {
        return new Promise(function (resolve, reject) {
          if (runtimes.get(rid) !== rt) { reject(new Error('音源请求已取消')); return; }
          if (eventName === EVENT_NAMES.inited) {
            rt.inited = true;
            post({ type: 'inited', rid: rid, sources: data, updateAlert: rt.pendingAlert });
            resolve();
            return;
          }
          if (eventName === EVENT_NAMES.updateAlert) {
            if (rt.inited) post({ type: 'updateAlert', rid: rid, alert: data });
            else rt.pendingAlert = data;
            resolve();
            return;
          }
          reject(new Error('The event is not supported: ' + eventName));
        });
      },
      on: function (eventName, handler) {
        if (eventName !== EVENT_NAMES.request) {
          return Promise.reject(new Error('The event is not supported: ' + eventName));
        }
        rt.requestHandler = handler;
        return Promise.resolve();
      },
      utils: makeUtils(),
      currentScriptInfo: scriptInfo,
      version: '2.0.0',
      env: 'mobile',
    };
  }

  globalThis.__lxReceive = function (rawJson) {
    var data = null;
    try { data = JSON.parse(rawJson); } catch (e) { return; }
    if (!data || typeof data !== 'object') return;

    if (data.type === 'run') {
      var rid = data.rid;
      var scriptInfo = data.scriptInfo || {};
      scriptInfo.rawScript = data.script;
      var rt = { requestHandler: null, httpPending: new Map(), pendingAlert: null, inited: false, scriptInfo: scriptInfo };
      runtimes.set(rid, rt);
      try {
        var lx = makeLx(rid, scriptInfo);
        rt.timers = new Set();
        var scheduleTimer = function (repeating, callback, delay, args) {
          if (typeof callback !== 'function') throw new TypeError('定时器只接受函数');
          var timer = (repeating ? hostSetInterval : hostSetTimeout)(function () {
            if (!repeating) rt.timers.delete(timer);
            if (runtimes.get(rid) === rt) callback.apply(undefined, args);
          }, delay);
          rt.timers.add(timer);
          return timer;
        };
        var schedule = function (callback, delay) {
          return scheduleTimer(false, callback, delay, Array.prototype.slice.call(arguments, 2));
        };
        var repeat = function (callback, delay) {
          return scheduleTimer(true, callback, delay, Array.prototype.slice.call(arguments, 2));
        };
        var cancel = function (timer) {
          if (!rt.timers.delete(timer)) return;
          hostClearTimer(timer);
        };
        var compartment = new Compartment({
          lx: harden(lx), Date: Date, Math: Math,
          setTimeout: harden(schedule), clearTimeout: harden(cancel),
          setInterval: harden(repeat), clearInterval: harden(cancel),
          console: harden({
            log: function () { rawConsoleLog.apply(undefined, arguments); },
            info: function () { rawConsoleLog.apply(undefined, arguments); },
            warn: function () { rawConsoleLog.apply(undefined, arguments); },
            error: function () { rawConsoleError.apply(undefined, arguments); },
            debug: function () { rawConsoleLog.apply(undefined, arguments); },
          }),
          TextEncoder: TextEncoder, TextDecoder: TextDecoder,
          atob: atob, btoa: btoa,
        });
        compartment.globalThis.window = compartment.globalThis;
        compartment.globalThis.global = compartment.globalThis;
        compartment.globalThis.self = compartment.globalThis;
        compartment.evaluate(data.script);
      } catch (e) {
        post({ type: 'error', rid: rid, message: e && e.message ? e.message : String(e) });
      }
      return;
    }

    if (data.type === 'dispose' || data.type === 'request-cancel') {
      var disposedRuntime = runtimes.get(data.rid);
      if (data.type === 'request-cancel' && disposedRuntime && disposedRuntime.activeRequest !== data.id) return;
      if (disposedRuntime) {
        if (disposedRuntime.timers) disposedRuntime.timers.forEach(hostClearTimer);
        disposedRuntime.httpPending.clear();
        disposedRuntime.requestHandler = null;
        runtimes.delete(data.rid);
      }
      return;
    }

    if (data.type === 'request') {
      var rt2 = runtimes.get(data.rid);
      if (!rt2 || !rt2.requestHandler) {
        post({ type: 'request-response', rid: data.rid, id: data.id, error: '音源脚本未注册取链处理器' });
        return;
      }
      if (rt2.activeRequest) {
        post({ type: 'request-response', rid: data.rid, id: data.id, error: '运行时正在处理其它请求' });
        return;
      }
      rt2.activeRequest = data.id;
      Promise.resolve().then(function () {
        if (runtimes.get(data.rid) !== rt2) return;
        return rt2.requestHandler(data.payload);
      })
        .then(function (result) {
          var reusable = rt2.httpPending.size === 0 && rt2.timers.size === 0;
          if (reusable) rt2.activeRequest = null;
          if (runtimes.get(data.rid) === rt2) post({ type: 'request-response', rid: data.rid, id: data.id, result: result, reusable: reusable });
        })
        .catch(function (err) {
          var reusable = rt2.httpPending.size === 0 && rt2.timers.size === 0;
          if (reusable) rt2.activeRequest = null;
          if (runtimes.get(data.rid) !== rt2) return;
          post({ type: 'request-response', rid: data.rid, id: data.id, error: err && err.message ? err.message : String(err), reusable: reusable });
        });
      return;
    }

    if (data.type === 'http-response') {
      var rt3 = runtimes.get(data.rid);
      var cb = rt3 && rt3.httpPending.get(data.id);
      if (!cb) return;
      rt3.httpPending.delete(data.id);
      try {
        if (data.error) cb(new Error(data.error), null, null);
        else cb(null, data.response, data.body);
      } catch (e) {
        rawConsoleError('lx-bridge http callback threw:', e && e.message ? e.message : e);
      }
      return;
    }
  };

  post({ type: 'ready' });
})();
