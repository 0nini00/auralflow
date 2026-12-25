// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  getVersion: vi.fn(async () => "1.2.5"),
  flushLibraryPersistence: vi.fn(async () => {}),
  showToast: vi.fn(),
  openShell: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: mocks.check,
}));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: mocks.getVersion,
}));
vi.mock("@tauri-apps/plugin-shell", () => ({
  open: mocks.openShell,
}));
vi.mock("@/stores/libraryPersistence", () => ({
  flushLibraryPersistence: mocks.flushLibraryPersistence,
}));
vi.mock("@/components/ui/Toast", () => ({
  showToast: mocks.showToast,
}));

import { checkForUpdate, __resetUpdateServiceForTests } from "../src/services/updateService";
import { useUpdateStore } from "../src/stores/updateStore";
import { UpdateModal } from "../src/components/UpdateModal";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  __resetUpdateServiceForTests();
  useUpdateStore.setState({
    available: null,
    modalOpen: false,
    downloadPhase: "idle",
    downloaded: 0,
    total: null,
    downloadError: null,
  });
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("桌面端后台自动下载更新与轻提示手动安装", () => {
  it("后台静默下载时不弹窗，下好后发带「立即安装」的轻提示；点安装直接调用 install 不重复下载", async () => {
    const download = vi.fn(async (onEvent?: (event: unknown) => void) => {
      onEvent?.({ event: "Started", data: { contentLength: 1000 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 1000 } });
      onEvent?.({ event: "Finished" });
    });
    const install = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    mocks.check.mockResolvedValueOnce({
      version: "1.2.6",
      currentVersion: "1.2.5",
      body: "后台自动更新测试",
      date: "2026-12-25T00:00:00Z",
      download,
      install,
      close,
    });

    await act(async () => {
      root.render(<UpdateModal />);
    });

    const result = await checkForUpdate();
    expect(result.kind).toBe("available");
    if (result.kind !== "available") return;

    await act(async () => {
      await useUpdateStore.getState().startBackgroundUpdate(result);
    });

    // 后台下载完不主动弹窗，而是发轻提示
    expect(download).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().modalOpen).toBe(false);
    expect(useUpdateStore.getState().downloadPhase).toBe("ready");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
    const [message, toastOptions] = mocks.showToast.mock.calls[0];
    expect(message).toContain("v1.2.6");
    expect(toastOptions.actionLabel).toBe("立即安装");

    // 点击轻提示的「立即安装」打开弹窗，直接展示就绪状态
    await act(async () => {
      toastOptions.onAction();
    });
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("新版本已下载就绪");
    expect(dialog?.textContent).toContain("立即安装并重启");

    // 点击主按钮：先落盘，直接调 install()，不再重复 download()
    const installBtn = dialog!.querySelector<HTMLButtonElement>(".af-btn-primary")!;
    await act(async () => {
      installBtn.click();
    });
    expect(mocks.flushLibraryPersistence).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("下载中再次触发同版本 checkForUpdate 不得关闭正在下载的旧 Update 实例，换新版本时推迟释放", async () => {
    let resolveDownloadA!: () => void;
    const downloadA = vi.fn(() => new Promise<void>((resolve) => { resolveDownloadA = resolve; }));
    const closeA = vi.fn(async () => {});
    const installA = vi.fn(async () => {});

    const downloadB = vi.fn(async () => {});
    const closeB = vi.fn(async () => {});

    const downloadC = vi.fn(async () => {});
    const closeC = vi.fn(async () => {});

    mocks.check
      .mockResolvedValueOnce({
        version: "1.2.6",
        currentVersion: "1.2.5",
        download: downloadA,
        install: installA,
        close: closeA,
      })
      .mockResolvedValueOnce({
        version: "1.2.6",
        currentVersion: "1.2.5",
        download: downloadB,
        install: vi.fn(async () => {}),
        close: closeB,
      })
      .mockResolvedValueOnce({
        version: "1.2.7",
        currentVersion: "1.2.5",
        download: downloadC,
        install: vi.fn(async () => {}),
        close: closeC,
      });

    const first = await checkForUpdate();
    expect(first.kind).toBe("available");
    if (first.kind !== "available") return;

    const bgTask = useUpdateStore.getState().startBackgroundUpdate(first);

    // 同版本重检：保留正在下载的 A，直接关闭多余的 B
    await checkForUpdate();
    expect(closeA).not.toHaveBeenCalled();
    expect(closeB).toHaveBeenCalledTimes(1);
    expect(downloadB).not.toHaveBeenCalled();

    // 发现更新版本 1.2.7：A 仍在下载中，不得立刻 closeA，须等 A 下载结束后再关闭
    await checkForUpdate();
    expect(closeA).not.toHaveBeenCalled();

    resolveDownloadA();
    await bgTask;
    await Promise.resolve();
    expect(closeA).toHaveBeenCalledTimes(1);
  });

  it("Finished 后验签尚未完成时不得提前置 ready；验签失败后手动重检自动清除旧错误且可重试", async () => {
    let rejectVerify!: (err: Error) => void;
    const download = vi.fn((onEvent?: (event: unknown) => void) => {
      onEvent?.({ event: "Started", data: { contentLength: 500 } });
      onEvent?.({ event: "Finished" });
      return new Promise<void>((_resolve, reject) => {
        rejectVerify = reject;
      });
    });

    mocks.check.mockResolvedValueOnce({
      version: "1.2.6",
      currentVersion: "1.2.5",
      download,
      install: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    });

    const result = await checkForUpdate();
    if (result.kind !== "available") throw new Error("expected available");

    const bgPromise = useUpdateStore.getState().startBackgroundUpdate(result);
    await Promise.resolve();

    // Finished 已到达但验签尚未 resolve：必须仍为 downloading，绝不能提前置 ready
    expect(useUpdateStore.getState().downloadPhase).toBe("downloading");

    rejectVerify(new Error("signature mismatch"));
    await bgPromise;
    expect(useUpdateStore.getState().downloadPhase).toBe("failed");
    expect(useUpdateStore.getState().downloadError).toContain("signature mismatch");
    expect(mocks.showToast).not.toHaveBeenCalled();

    // 手动重新检查并 setAvailable：必须清除陈旧的 failed 态，不把旧红框带入弹窗
    useUpdateStore.getState().setAvailable(result);
    expect(useUpdateStore.getState().modalOpen).toBe(true);
    expect(useUpdateStore.getState().downloadPhase).toBe("idle");
    expect(useUpdateStore.getState().downloadError).toBeNull();
  });

  it("弹窗已打开时后台下载命中已下载缓存不重复弹 Toast", async () => {
    mocks.check.mockResolvedValueOnce({
      version: "1.2.6",
      currentVersion: "1.2.5",
      download: vi.fn(async () => {}),
      install: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    });

    const result = await checkForUpdate();
    if (result.kind !== "available") throw new Error("expected available");

    // 首次后台下载并就绪
    await useUpdateStore.getState().startBackgroundUpdate(result);
    expect(mocks.showToast).toHaveBeenCalledTimes(1);

    // 打开弹窗并模拟外部重置 phase 后再次命中 isPendingUpdateDownloaded：不应再弹 Toast
    mocks.showToast.mockClear();
    useUpdateStore.setState({ modalOpen: true, downloadPhase: "idle" });
    await useUpdateStore.getState().startBackgroundUpdate(result);
    expect(useUpdateStore.getState().downloadPhase).toBe("ready");
    expect(mocks.showToast).not.toHaveBeenCalled();
  });
});
