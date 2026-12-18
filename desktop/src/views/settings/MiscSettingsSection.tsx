import { useEffect, useState } from "react";
import { updateSettings, useLoadedSettings, type SettingsPatch } from "@/stores/settingsStore";
import {
  disableAutostart,
  enableAutostart,
  isAutostartEnabled,
} from "@/services/autostartService";
import { SettingRow } from "./SettingRow";

const KEYBOARD_SHORTCUTS: ReadonlyArray<{ keys: string[]; label: string }> = [
  { keys: ["Space"], label: "播放 / 暂停" },
  { keys: ["←", "→"], label: "快退 / 快进 5 秒" },
  { keys: ["Shift", "← / →"], label: "上一首 / 下一首" },
  { keys: ["↑", "↓"], label: "调大 / 调小音量" },
  { keys: ["M"], label: "静音 / 取消静音" },
  { keys: ["L"], label: "喜欢 / 取消喜欢当前歌曲" },
  { keys: ["Q"], label: "打开 / 收起播放队列" },
  { keys: ["Ctrl", "K"], label: "聚焦顶部搜索框" },
  { keys: ["Esc"], label: "退出沉浸式播放或关闭弹层" },
];

export function MiscSettingsSection() {
  const cursorEffect = useLoadedSettings((s) => s.cursorEffect);
  const followSystemMediaControl = useLoadedSettings((s) => s.followSystemMediaControl);
  const taskbarThumbnails = useLoadedSettings((s) => s.taskbarThumbnails);
  const closeToTray = useLoadedSettings((s) => s.closeToTray);
  const startMinimized = useLoadedSettings((s) => s.startMinimized);
  const miniPlayerEnabled = useLoadedSettings((s) => s.miniPlayerEnabled);
  const [autostart, setAutostart] = useState(false);
  const [status, setStatus] = useState("");
  // 开发模式注册的是 target/debug 下的调试程序，不能把开发构建写进开机启动项。
  const autostartAvailable = !import.meta.env.DEV;

  useEffect(() => {
    if (autostartAvailable) {
      isAutostartEnabled().then(setAutostart).catch(() => undefined);
    }
  }, [autostartAvailable]);

  /** 写入设置；失败时界面由 store 回到真实值，这里只负责把原因告诉用户。 */
  const save = async (patch: SettingsPatch, errorText: string): Promise<boolean> => {
    setStatus("");
    try {
      await updateSettings(patch);
      return true;
    } catch (error) {
      setStatus(`${errorText}：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  const handleCursorChange = (mode: "off" | "trail") => save({ cursorEffect: mode }, "保存鼠标特效失败");

  const handleFollowSystemMediaControlChange = (enabled: boolean) =>
    save({ followSystemMediaControl: enabled }, "保存系统媒体控制设置失败");

  const handleTaskbarThumbnailsChange = (enabled: boolean) =>
    save({ taskbarThumbnails: enabled }, "保存任务栏缩略图设置失败");

  // 用户在这里主动选过，就不再弹关闭确认框：否则下次关窗会拿弹窗里的选择覆盖这里。
  const handleCloseToTrayChange = (enabled: boolean) =>
    save({ closeToTray: enabled, closePromptSeen: true }, "保存关闭行为失败");

  /** 忘掉「已经回答过关闭提示」，让下次关窗重新弹一次确认框。 */
  const handleAskCloseAgain = async () => {
    if (await save({ closePromptSeen: false }, "保存关闭提示设置失败")) setStatus("下次关闭窗口时会再问一次");
  };

  const handleStartMinimizedChange = (enabled: boolean) => save({ startMinimized: enabled }, "保存启动行为失败");

  const handleMiniPlayerEnabledChange = (enabled: boolean) =>
    save({ miniPlayerEnabled: enabled }, "保存迷你播放器设置失败");

  const handleAutostartChange = async (enabled: boolean) => {
    if (!autostartAvailable) return;
    const previous = autostart;
    setAutostart(enabled);
    setStatus("");
    try {
      if (enabled) await enableAutostart();
      else await disableAutostart();
    } catch (error) {
      setAutostart(previous);
      setStatus(`设置开机自启失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <section className="af-settings-section" id="misc">
      <h2 className="af-settings-section-title">其他</h2>

      <div className="af-settings-card">
        <SettingRow label="鼠标拖尾特效" hint="跟随鼠标的衰减圆点，纯装饰">
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="鼠标拖尾特效"
            checked={cursorEffect === "trail"}
            onChange={(e) => { void handleCursorChange(e.target.checked ? "trail" : "off"); }}
          />
        </SettingRow>
        <SettingRow
          label="跟随系统媒体控制"
          hint="键盘媒体键、系统媒体浮层与锁屏控制可直接操作播放，并显示当前曲目与封面"
        >
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="跟随系统媒体控制"
            checked={followSystemMediaControl}
            onChange={(e) => { void handleFollowSystemMediaControlChange(e.target.checked); }}
          />
        </SettingRow>
        <SettingRow
          label="任务栏缩略图按钮"
          hint="悬停任务栏图标时显示上一首 / 播放暂停 / 下一首按钮；缩略图内容仍是系统默认的窗口画面"
        >
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="任务栏缩略图按钮"
            checked={taskbarThumbnails}
            onChange={(e) => { void handleTaskbarThumbnailsChange(e.target.checked); }}
          />
        </SettingRow>
      </div>

      <h3 className="af-settings-subsection-title">窗口与启动</h3>
      <div className="af-settings-card">
        <SettingRow label="关闭时最小化到托盘" hint="关闭主窗口后继续在托盘运行；关闭此项则关闭窗口即退出应用">
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="关闭时最小化到托盘"
            checked={closeToTray}
            onChange={(e) => { void handleCloseToTrayChange(e.target.checked); }}
          />
        </SettingRow>
        <SettingRow
          label="关闭窗口时再次询问"
          hint="首次关闭会弹一次确认框（最小化到托盘 / 退出应用）；想重新看到它就点这里"
        >
          <button
            type="button"
            className="af-btn-secondary"
            aria-label="关闭窗口时再次询问"
            onClick={() => void handleAskCloseAgain()}
          >
            下次再问一次
          </button>
        </SettingRow>
        <SettingRow label="启动时最小化" hint="启动时不显示主窗口，只保留托盘图标">
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="启动时最小化"
            checked={startMinimized}
            onChange={(e) => { void handleStartMinimizedChange(e.target.checked); }}
          />
        </SettingRow>
        <SettingRow
          label="托盘时显示迷你播放器"
          hint="隐藏到托盘后在桌面留一条迷你播放器（封面 / 歌名 / 上一首 / 播放暂停 / 下一首），可拖动、可记住位置，双击回到主窗口；托盘右键菜单里也能随时开关"
        >
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="托盘时显示迷你播放器"
            checked={miniPlayerEnabled}
            onChange={(e) => { void handleMiniPlayerEnabledChange(e.target.checked); }}
          />
        </SettingRow>
        <SettingRow
          label="开机自启"
          hint={autostartAvailable
            ? "登录 Windows 后自动启动 AuralFlow（仍受上面的启动时最小化设置影响）"
            : "开发模式下不可用，打包安装后生效"}
        >
          <input
            type="checkbox"
            className="af-switch"
            role="switch"
            aria-label="开机自启"
            checked={autostart}
            disabled={!autostartAvailable}
            onChange={(e) => { void handleAutostartChange(e.target.checked); }}
          />
        </SettingRow>
      </div>

      <h3 className="af-settings-subsection-title">键盘快捷键</h3>
      <div className="af-settings-card af-shortcuts-card" aria-label="键盘快捷键参考">
        {KEYBOARD_SHORTCUTS.map((item) => (
          <div key={item.label} className="af-shortcut-row">
            <span className="af-shortcut-label">{item.label}</span>
            <span className="af-shortcut-keys">
              {item.keys.map((keyCap) => (
                <kbd key={keyCap} className="af-kbd">{keyCap}</kbd>
              ))}
            </span>
          </div>
        ))}
      </div>

      {status && <p className="af-settings-hint" role="status">{status}</p>}
    </section>
  );
}
