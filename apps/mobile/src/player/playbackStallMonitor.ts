import TrackPlayer, { State } from "react-native-track-player";
import { getCurrentPlaybackRequestId, getPlaybackSeekRevision, subscribePlaybackRequest } from "@/services/playbackRequest";
import { usePlayerStore } from "@/stores/playerStore";

// 给短暂网络抖动留出时间，同时给同曲换源保留原有解析预算。
const STALL_TIMEOUT_MS = 12_000;

interface Sample {
  requestId: number;
  seekRevision: number;
  position: number;
}

function canAdvance(state: State): boolean {
  return state === State.Playing || state === State.Buffering || state === State.Loading;
}

/** 缓冲时 RNTP 可能完全不发进度事件，超时后再向原生复核一次。 */
export function createPlaybackStallMonitor(
  onStall: (requestId: number, error: Error) => Promise<void>,
  onError: (error: unknown) => void,
) {
  let sample: Sample | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    sample = null;
  }

  async function confirm(expected: Sample) {
    const [{ state }, { position }, playWhenReady] = await Promise.all([
      TrackPlayer.getPlaybackState(), TrackPlayer.getProgress(), TrackPlayer.getPlayWhenReady(),
    ]);
    if (sample !== expected) return;
    const { currentUrl, loading, onSilenceGap } = usePlayerStore.getState();
    if (!playWhenReady || !canAdvance(state) || !currentUrl || loading || onSilenceGap) {
      reset();
      return;
    }
    if (position !== expected.position || getPlaybackSeekRevision() !== expected.seekRevision) {
      observe(position);
      return;
    }
    await onStall(expected.requestId, new Error(`播放连续 ${STALL_TIMEOUT_MS / 1000} 秒无进度`));
  }

  function observe(position: number) {
    if (usePlayerStore.getState().onSilenceGap) return reset();
    const seekRevision = getPlaybackSeekRevision();
    if (sample?.position === position && sample.seekRevision === seekRevision) return;
    reset();
    const expected = { requestId: getCurrentPlaybackRequestId(), seekRevision, position };
    sample = expected;
    timer = setTimeout(() => {
      void confirm(expected).catch(error => {
        if (sample === expected) onError(error);
      });
    }, STALL_TIMEOUT_MS);
  }

  const unsubscribe = subscribePlaybackRequest(reset);
  return {
    observe,
    reset,
    stateChanged(state: State) {
      if (canAdvance(state)) observe(usePlayerStore.getState().position);
      else reset();
    },
    remove() {
      unsubscribe();
      reset();
    },
  };
}
