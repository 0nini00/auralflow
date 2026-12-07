import { extractWyCsrfToken } from "./wy-cookie";
import { isWyAuthExpiredCode, parseWyResponseText, WyAuthExpiredError, type WyHttpRequest, type WyResponseContext } from "./wy-request";

const EAPI_ORIGIN = "https://interface.music.163.com";
const PC_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.0.18.203152";
const ANDROID_USER_AGENT = "NeteaseMusic/9.1.65.240927161425(9001065);Dalvik/2.1.0 (Linux; U; Android 14; 23013RK75C Build/UKQ1.230804.001)";

// 与上游客户端协议一致；Cookie 已有的客户端字段优先，不能替换登录身份。
const CLIENT_DEFAULTS: Record<string, { appver: string; osver: string; channel: string }> = {
  pc: { appver: "3.1.17.204416", osver: "Microsoft-Windows-10-Professional-build-19045-64bit", channel: "netease" },
  android: { appver: "8.20.20.231215173437", osver: "14", channel: "xiaomi" },
  linux: { appver: "1.2.1.0428", osver: "Deepin 20.9", channel: "netease" },
  "iPhone OS": { appver: "9.0.90", osver: "16.2", channel: "distribution" },
};

interface WyAuthenticatedEapiInput {
  path: string;
  data: Record<string, unknown>;
  cookie: string;
  requestId: string;
}

type WyEapiEncrypt = (path: string, data: Record<string, unknown>) => string;

function parseCookie(cookie: string): Record<string, string> {
  const entries = cookie.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const equals = part.indexOf("=");
    if (equals <= 0 || /[\r\n]/.test(part)) throw new Error("网易云 Cookie 格式无效");
    return [part.slice(0, equals), decodeURIComponent(part.slice(equals + 1))];
  });
  return Object.fromEntries(entries);
}

/** eapi 把登录身份同时放入加密 header 和 HTTP Cookie，两个客户端共用同一拼装规则。 */
export function buildWyAuthenticatedEapiRequest(input: WyAuthenticatedEapiInput, encrypt: WyEapiEncrypt): WyHttpRequest {
  if (!input.path.startsWith("/api/")) throw new Error(`网易云 eapi 路径必须以 /api/ 开头: ${input.path}`);
  const cookie = parseCookie(input.cookie);
  if (!cookie.MUSIC_U) throw new WyAuthExpiredError("Cookie 中缺少 MUSIC_U，请重新登录网易云");
  const os = cookie.os || "pc";
  const defaults = CLIENT_DEFAULTS[os] || CLIENT_DEFAULTS.pc;
  const header: Record<string, string> = {
    os,
    appver: cookie.appver || defaults.appver,
    osver: cookie.osver || defaults.osver,
    channel: cookie.channel || defaults.channel,
    versioncode: cookie.versioncode || "140",
    mobilename: cookie.mobilename || "",
    resolution: cookie.resolution || "1920x1080",
    __csrf: decodeURIComponent(extractWyCsrfToken(input.cookie)),
    requestId: input.requestId,
    MUSIC_U: cookie.MUSIC_U,
  };
  for (const key of ["deviceId", "buildver"]) {
    if (cookie[key]) header[key] = cookie[key];
  }
  const params = encrypt(input.path, { ...input.data, e_r: false, header });
  return {
    url: `${EAPI_ORIGIN}/eapi/${input.path.slice("/api/".length)}`,
    method: "POST",
    headers: {
      "User-Agent": os === "android" ? ANDROID_USER_AGENT : PC_USER_AGENT,
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: Object.entries(header).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("; "),
    },
    body: `params=${encodeURIComponent(params)}`,
  };
}

/** HTTP 失败与登录失效不能被业务层的 200/201 判定掩盖；其余业务码交给具体操作处理。 */
export function parseWyAuthenticatedEapiResponse(text: string, context: WyResponseContext): Record<string, unknown> {
  const body = parseWyResponseText(text, context);
  if (isWyAuthExpiredCode(body.code)) {
    throw new WyAuthExpiredError(typeof body.message === "string" ? body.message : undefined);
  }
  if (context.status < 200 || context.status >= 300) {
    throw new Error(String(body.message || body.msg || `网易云请求失败（${context.path}，HTTP ${context.status}）`));
  }
  return body;
}
