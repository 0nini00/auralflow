import { useState } from "react";
import { useWyAccountStore } from "@/stores/wyAccountStore";
import { useUiStore } from "@/stores/uiStore";
import { SettingRow } from "./SettingRow";

export function AccountSettingsSection() {
  const account = useWyAccountStore((s) => s.account);
  const logout = useWyAccountStore((s) => s.logout);
  const openWyLoginModal = useUiStore((s) => s.openWyLoginModal);
  const [logoutPending, setLogoutPending] = useState(false);
  const [status, setStatus] = useState("");

  const handleLogout = async () => {
    if (logoutPending) return;
    setLogoutPending(true);
    setStatus("");
    try {
      await logout();
      setStatus("已退出网易云账号");
    } catch (error) {
      setStatus(`退出登录失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLogoutPending(false);
    }
  };

  return (
    <section className="af-settings-section" id="account">
      <h2 className="af-settings-section-title">账号</h2>

      <div className="af-settings-card">
        <SettingRow
          label="网易云音乐账号"
          hint={
            account
              ? `已登录：${account.nickname}${account.isVip ? "（黑胶 VIP）" : ""}`
              : "登录后可使用每日推荐、私人 FM、音乐云盘及账号歌单同步"
          }
        >
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              className="af-settings-small-button"
              onClick={openWyLoginModal}
            >
              {account ? "管理 / 切换账号" : "登录网易云账号"}
            </button>
            {account && (
              <button
                type="button"
                className="af-settings-small-button"
                disabled={logoutPending}
                onClick={() => { void handleLogout(); }}
              >
                {logoutPending ? "退出中…" : "退出登录"}
              </button>
            )}
          </div>
        </SettingRow>
      </div>

      {status && (
        <p className="af-settings-hint" role="status">
          {status}
        </p>
      )}
    </section>
  );
}
