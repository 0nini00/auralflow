import { useCallback, useEffect, useRef, useState } from 'react';

interface ScrubSeekOptions {
  /** 提交 seek（拖动结束时才调用一次）。 */
  onSeek: (value: number) => void;
  /** 拖动开始时的当前进度（用于初始化本地预览值）。 */
  currentTime: number;
  /** 当前曲目标识：切歌后残留的拖动手势不得把旧值提交给新歌。 */
  trackKey: string;
}

/**
 * 进度条两阶段 scrub 的共享实现：按下只写本地草稿（rAF 进度回写不会顶回去），
 * 抬起才提交一次 seek。PlayerBar 与沉浸页进度条共用，拖动不再逐次 seek。
 */
export function useScrubSeek({ onSeek, currentTime, trackKey }: ScrubSeekOptions) {
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState(0);
  const draft = useRef<{ trackKey: string; value: number; changed: boolean } | null>(null);

  const onSeekStart = useCallback((current?: number) => {
    draft.current = { trackKey, value: current ?? currentTime, changed: false };
    setScrubValue(current ?? currentTime);
    setIsScrubbing(true);
  }, [trackKey, currentTime]);

  /** 拖动中只更新本地预览；无草稿时（键盘/无障碍直接 onChange）立即提交。 */
  const onChange = useCallback((value: number) => {
    if (!Number.isFinite(value)) return;
    if (draft.current) {
      if (draft.current.trackKey !== trackKey) return;
      draft.current.value = value;
      draft.current.changed = true;
      setScrubValue(value);
      return;
    }
    onSeek(value);
  }, [trackKey, onSeek]);

  // 切歌后显示回到实时进度；手势身份（draft）保留到抬起/取消，避免仍在移动的指针
  // 被当成新歌的键盘 seek 提交旧值。
  useEffect(() => {
    setIsScrubbing(false);
  }, [trackKey]);

  const cancel = useCallback(() => {
    draft.current = null;
    setIsScrubbing(false);
  }, []);

  const onSeekEnd = useCallback(() => {
    const pending = draft.current;
    cancel();
    if (pending?.changed && pending.trackKey === trackKey) onSeek(pending.value);
  }, [trackKey, onSeek, cancel]);

  return { isScrubbing, scrubValue, onSeekStart, onChange, onSeekEnd, cancel };
}
