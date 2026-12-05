import { create } from "zustand";
import type { WyUserInfo } from "../services/wyAccountService";
import {
  loginWithCookie,
  checkLoginStatus,
  clearWyAccountAndWebCookie,
  getWyCookie,
} from "../services/wyAccountService";
import { setVipOfficialFirst } from "../services/officialPriority";

/** 会员类型 > 0 即视为会员会话（与账号卡片上的 VIP 徽标同一判定）。 */
function applyVipPriority(user: WyUserInfo | null): void {
  setVipOfficialFirst((user?.vipType ?? 0) > 0);
}

export interface AccountState {
  isLoggedIn: boolean;
  user: WyUserInfo | null;
  loading: boolean;
  error: string | null;
  /**
   * 最近一次退出是否连内置 WebView 里的网易云 Cookie 也清掉了。
   * false 表示当前 APK 不支持清除：账号已退出，但网页登录弹层仍可能自动登录回旧账号。
   */
  webCookieCleared: boolean | null;
}

interface AccountActions {
  login: (cookie: string) => Promise<void>;
  logout: () => Promise<void>;
  checkStatus: () => Promise<void>;
  getCookie: () => Promise<string | null>;
}

type AccountStore = AccountState & AccountActions;

export const useAccountStore = create<AccountStore>((set) => ({
  isLoggedIn: false,
  user: null,
  loading: false,
  error: null,
  webCookieCleared: null,

  login: async (cookie: string) => {
    set({ loading: true, error: null });
    const request = loginWithCookie(cookie);
    try {
      const user = await request;
      if (!request.isCurrent()) throw new Error("账号登录已被后续操作取代");
      set({
        isLoggedIn: true,
        user,
        loading: false,
      });
      applyVipPriority(user);
    } catch (error) {
      if (!request.isCurrent()) throw error;
      const message = error instanceof Error ? error.message : "登录失败";
      set({
        error: message,
        loading: false,
      });
      throw error;
    }
  },

  logout: async () => {
    set({ loading: true, error: null });
    const request = clearWyAccountAndWebCookie();
    try {
      const webCookieCleared = await request;
      if (!request.isCurrent()) throw new Error("账号退出已被后续操作取代");
      set({
        isLoggedIn: false,
        user: null,
        loading: false,
        webCookieCleared,
      });
      applyVipPriority(null);
    } catch (error) {
      if (!request.isCurrent()) throw error;
      const message = error instanceof Error ? error.message : "退出账号失败";
      set({ error: message, loading: false });
      throw error instanceof Error ? error : new Error(message);
    }
  },

  checkStatus: async () => {
    set({ loading: true, error: null });
    const request = checkLoginStatus();
    try {
      const status = await request;
      if (!request.isCurrent()) return;
      if (!status.isLoggedIn) {
        set({
          isLoggedIn: false,
          user: null,
          loading: false,
        });
        applyVipPriority(null);
        return;
      }

      set({
        isLoggedIn: true,
        user: status.user,
        loading: false,
      });
      applyVipPriority(status.user);
    } catch (error) {
      if (!request.isCurrent()) return;
      const message = error instanceof Error ? error.message : "账号状态检查失败";
      set({
        error: message,
        loading: false,
      });
    }
  },

  getCookie: async () => {
    return await getWyCookie();
  },
}));
