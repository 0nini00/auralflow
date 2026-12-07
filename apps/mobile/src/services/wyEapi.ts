import CryptoJS from "crypto-js";
import { encryptWyEapi, type WyEapiPrimitives } from "@lx/core";

/** eapi 加密只依赖原语，歌单写入不需要导入播放服务及其账号请求循环。 */
const eapiPrimitives: WyEapiPrimitives = {
  md5Hex: (text) => CryptoJS.MD5(text).toString(),
  aesEcbEncryptHex(plainText, keyText) {
    return CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(plainText), CryptoJS.enc.Utf8.parse(keyText), {
      mode: CryptoJS.mode.ECB,
      padding: CryptoJS.pad.Pkcs7,
    }).ciphertext.toString(CryptoJS.enc.Hex);
  },
};

export function eapiEncrypt(path: string, data: Record<string, unknown>): string {
  return encryptWyEapi(eapiPrimitives, path, data);
}
