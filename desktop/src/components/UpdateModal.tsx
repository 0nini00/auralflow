import { useEffect, useRef, useState } from "react";
import { ArrowRight, Download, Loader2, Sparkles, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-shell";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useUpdateStore } from "@/stores/updateStore";
import { flushLibraryPersistence } from "@/stores/libraryPersistence";
import { installPendingUpdate, type UpdateProgress } from "@/services/updateService";
import { formatBytes } from "@/utils/formatBytes";

/**
 * 软件更新弹窗。
 *
 * 与旧版的区别：旧版只把用户送进浏览器手动下载；现在点「立即更新」会直接下载、
 * 验签、静默安装，并在装完后由安装器把应用重新拉起（NSIS passive + `/R /ARGS`，
 * 见 tauri-plugin-updater 与 tauri-bundler 的 installer.nsi）。
 *
 * Windows 上安装步骤是**终态**：Rust 侧一调起安装器就 `exit(0)`，这个组件的
 * Promise 不会正常返回。所以「安装中」态必须自己画出来，不能等返回值。
 */
type Phase =
  | { kind: "idle" }
  | { kind: "downloading"; downloaded: number; total: number | null }
  | { kind: "installing" }
  | { kind: "failed"; reason: string };

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function UpdateModal() {
  const info = useUpdateStore((s) => s.available);
  const modalOpen = useUpdateStore((s) => s.modalOpen ?? Boolean(s.available));
  const bgDownloadPhase = useUpdateStore((s) => s.downloadPhase ?? "idle");
  const bgDownloaded = useUpdateStore((s) => s.downloaded ?? 0);
  const bgTotal = useUpdateStore((s) => s.total ?? null);
  const bgDownloadError = useUpdateStore((s) => s.downloadError ?? null);
  const setAvailable = useUpdateStore((s) => s.setAvailable);
  const closeModal = useUpdateStore((s) => s.closeModal);
  const syncDownloadState = useUpdateStore((s) => s.syncDownloadState);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const latestVersion = info?.latestVersion;
  const dialogRef = useRef<HTMLDivElement>(null);

  // 仅查看后台下载进度时允许收起回后台继续下载；用户主动点击「立即更新」开始下载/安装后锁定关闭，
  // 防止安装器拉起前误关弹窗导致状态不可见。
  const isInstalling = phase.kind === "installing";
  const lockClose = phase.kind === "downloading" || phase.kind === "installing";
  const isDownloading = phase.kind === "downloading" || bgDownloadPhase === "downloading";
  const isReadyToInstall = !isInstalling && !isDownloading && bgDownloadPhase === "ready";
  const effectiveDownloaded = phase.kind === "downloading" ? phase.downloaded : bgDownloaded;
  const effectiveTotal = phase.kind === "downloading" ? phase.total : bgTotal;
  const effectiveFailure =
    phase.kind === "failed"
      ? phase.reason
      : bgDownloadPhase === "failed" && bgDownloadError
        ? bgDownloadError
        : null;

  // 换了待装版本（或重新打开弹窗）就重置本地阶段，免得把上一次的进度/错误带过来
  useEffect(() => {
    setPhase({ kind: "idle" });
  }, [latestVersion, modalOpen]);

  const close = () => {
    if (lockClose) return;
    if (typeof closeModal === "function") {
      closeModal();
    } else {
      setAvailable(null);
    }
  };
  useDialogFocus({ open: Boolean(info) && modalOpen, containerRef: dialogRef, onClose: close, closeOnEscape: !lockClose });

  if (!info || !modalOpen) return null;

  const handleInstall = async () => {
    const targetVersion = info.latestVersion;
    let downloadReady = isReadyToInstall;
    setPhase(isReadyToInstall ? { kind: "installing" } : { kind: "downloading", downloaded: effectiveDownloaded, total: effectiveTotal });
    if (!isReadyToInstall) {
      syncDownloadState?.({
        version: targetVersion,
        downloadPhase: "downloading",
        downloaded: effectiveDownloaded,
        total: effectiveTotal,
        downloadError: null,
      });
    }
    try {
      // Rust 侧一调起安装器就 exit(0)，不走 JS 的 pagehide/visibilitychange，
      // 所以先把可能还在 debounce 里的写盘落盘，否则会丢最后一批收藏/歌单/历史。
      await flushLibraryPersistence();
      await installPendingUpdate((progress: UpdateProgress) => {
        if (progress.readyToInstall) {
          downloadReady = true;
          setPhase({ kind: "installing" });
        } else {
          setPhase({ kind: "downloading", downloaded: progress.downloaded, total: progress.total });
          syncDownloadState?.({
            version: targetVersion,
            downloadPhase: "downloading",
            downloaded: progress.downloaded,
            total: progress.total,
            downloadError: null,
          });
        }
      });
      // 正常情况下在 Windows 上走不到这里（进程已被安装器接管并在装完后重新拉起）
      syncDownloadState?.({ version: targetVersion, downloadPhase: "ready", downloadError: null });
      setPhase({ kind: "installing" });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // 若下载与验签已经完成、只是 install() 阶段报错，保留全局 ready 状态方便后续直接重试安装。
      syncDownloadState?.({
        version: targetVersion,
        downloadPhase: downloadReady ? "ready" : "failed",
        downloadError: downloadReady ? null : reason,
      });
      setPhase({ kind: "failed", reason });
    }
  };

  const percent =
    isDownloading && effectiveTotal && effectiveTotal > 0
      ? Math.min(100, Math.round((effectiveDownloaded / effectiveTotal) * 100))
      : null;

  const buttonLabel = isDownloading
    ? percent == null
      ? "下载中…"
      : `下载中 ${percent}%`
    : isInstalling
      ? "安装中…"
      : effectiveFailure
        ? "重试"
        : isReadyToInstall
          ? "立即安装并重启"
          : "立即更新";

  const dateText = formatDate(info.date);

  return (
    <div className="af-dialog-overlay af-update-overlay" onClick={close}>
      <div
        ref={dialogRef}
        aria-busy={isInstalling || isDownloading}
        className="af-dialog af-update-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="af-update-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="af-update-hero">
          <span className="af-update-hero-badge" aria-hidden="true">
            <Sparkles size={20} />
          </span>
          <div className="af-update-hero-text">
            <h2 id="af-update-title">{isReadyToInstall ? "新版本已下载就绪" : "发现新版本"}</h2>
            <p>
              {isReadyToInstall
                ? "安装包已在后台校验完成，点击立即安装并重启"
                : dateText
                  ? `${dateText}发布`
                  : "可立即下载并安装"}
            </p>
          </div>
          <button
            type="button"
            className="af-menu-trigger"
            onClick={close}
            disabled={lockClose}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </header>

        <div className="af-update-versions">
          <span className="af-update-chip">当前 {info.currentVersion}</span>
          <ArrowRight size={16} className="af-update-arrow" aria-hidden="true" />
          <span className="af-update-chip af-update-chip-new">最新 {info.latestVersion}</span>
        </div>

        <div className="af-update-notes">
          <div className="af-update-notes-label">更新内容</div>
          <div className="af-update-notes-body">
            {info.notes || "本次发布未附更新说明。"}
          </div>
        </div>

        {isDownloading && (
          <div className="af-update-progress" role="status" aria-live="polite">
            <div className="af-update-progress-row">
              <span>正在后台下载安装包…</span>
              <span className="af-update-progress-num">
                {effectiveTotal
                  ? `${formatBytes(effectiveDownloaded)} / ${formatBytes(effectiveTotal)}`
                  : formatBytes(effectiveDownloaded)}
              </span>
            </div>
            <div className="af-update-progress-track">
              <div
                className={
                  percent == null
                    ? "af-update-progress-fill af-update-progress-fill-indeterminate"
                    : "af-update-progress-fill"
                }
                style={percent == null ? undefined : { width: `${percent}%` }}
              />
            </div>
          </div>
        )}

        {isInstalling && (
          <div className="af-update-notice" role="status" aria-live="polite">
            <Loader2 size={16} className="af-spin" aria-hidden="true" />
            <span>正在安装。应用会自动退出，并在安装完成后自动重新打开。</span>
          </div>
        )}

        {effectiveFailure && !isDownloading && !isInstalling && (
          <div className="af-update-error" role="alert">
            <strong>自动更新失败</strong>
            <p>{effectiveFailure}</p>
            <button
              type="button"
              className="af-update-link"
              onClick={() => void open(info.releaseUrl).catch(() => undefined)}
            >
              打开发布页手动下载
            </button>
          </div>
        )}

        <footer className="af-dialog-actions">
          <button type="button" className="af-btn-secondary" onClick={close} disabled={lockClose}>
            {isDownloading && !lockClose ? "后台继续下载" : effectiveFailure ? "关闭" : "稍后再说"}
          </button>
          <button
            type="button"
            className="af-btn-primary"
            onClick={() => void handleInstall()}
            disabled={isDownloading || isInstalling}
          >
            {isDownloading || isInstalling ? (
              <Loader2 size={16} className="af-spin" aria-hidden="true" />
            ) : (
              <Download size={16} />
            )}
            <span>{buttonLabel}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
