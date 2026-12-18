/**
 * 桌面端播放失败自动切歌调度与连续失败熔断。
 *
 * 统一覆盖起播解析失败（playbackPipeline）与播放中运行期报错（engineSync）：
 * - 普通队列仅在用户开启 playbackFailedAutoNext 时生效；
 * - 连续失败达到 MAX_CONSECUTIVE_AUTO_SKIPS 次后熔断停止，避免离线死循环；
 * - 延迟 250ms 触发，确保当前切歌/播放动作先释放连点锁，并给切歌/暂停留出取消窗口。
 */
import { useSettingsStore } from "@/stores/settingsStore";
import {
  clearAutoSkipMark,
  consumeAutoSkipBudget,
  isActivePlayRequest,
  markNextPlayAsAutoSkip,
  MAX_CONSECUTIVE_AUTO_SKIPS,
  setAutoSkipTimer,
} from "./playRequestState";
import type { PlayerGet, PlayerSet } from "./types";

const AUTO_SKIP_DELAY_MS = 250;

/**
 * 播放失败自动下一首（设置项）；FM 模式连播不受此开关影响。
 * 设置还没读到时按「不自动切」处理：没有用户的明确选择，就不替用户切歌。
 */
export function isPlaybackFailedAutoNextEnabled(): boolean {
  return useSettingsStore.getState().settings?.playbackFailedAutoNext === true;
}

function hasNextQueueTrack(get: PlayerGet): boolean {
  const { queue, currentIndex, repeatMode, isShuffle, pinnedNextSong } = get();
  if (queue.length <= 1) return false;
  if (pinnedNextSong) return true;
  if (isShuffle || repeatMode === "all") return true;
  return currentIndex >= 0 && currentIndex + 1 < queue.length;
}

export function scheduleAutoSkipOnFailure(
  set: PlayerSet,
  get: PlayerGet,
  ownerId: number,
  reason: string,
  options?: { triggerFmNext?: () => Promise<boolean> },
): void {
  if (!isActivePlayRequest(ownerId) || get().status !== "error") return;

  const fmMode = get().fmMode;
  if (fmMode) {
    const triggerFmNext = options?.triggerFmNext;
    if (!triggerFmNext) return;
    setAutoSkipTimer(
      setTimeout(() => {
        if (!isActivePlayRequest(ownerId)) return;
        const store = get();
        if (store.status !== "error" || !store.fmMode) return;
        void triggerFmNext().catch(() => undefined);
      }, AUTO_SKIP_DELAY_MS),
    );
    return;
  }

  if (!isPlaybackFailedAutoNextEnabled() || !hasNextQueueTrack(get)) return;

  if (!consumeAutoSkipBudget()) {
    set({ error: `连续 ${MAX_CONSECUTIVE_AUTO_SKIPS} 首播放失败，已停止自动切歌：${reason}` });
    return;
  }

  setAutoSkipTimer(
    setTimeout(() => {
      if (!isActivePlayRequest(ownerId)) return;
      const store = get();
      if (store.status !== "error" || store.fmMode) return;
      markNextPlayAsAutoSkip();
      void store
        .next()
        .catch(() => undefined)
        .finally(() => {
          clearAutoSkipMark();
        });
    }, AUTO_SKIP_DELAY_MS),
  );
}
