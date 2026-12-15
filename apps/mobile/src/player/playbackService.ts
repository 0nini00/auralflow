import { DeviceEventEmitter } from "react-native";
import TrackPlayer, { Event, State, type EventPayloadByEvent } from "react-native-track-player";
import { buildSongKey } from "@lx/core";
import {
  playNext,
  playPrevious, recoverCurrentSongPlayback, resumePlayback,
} from "../services/playerService";
import { cancelPendingPlayback } from "@/services/switchStepSession";
import { getCurrentPlaybackRequestId, isCurrentPlaybackRequest } from "@/services/playbackRequest";
import { logger } from "@/services/logger";
import { startListeningSession } from "@/services/listenTrackerService";
import { getAudioInterruptionAction } from "@/services/audioInterruptionPolicy";
import { getNextQueueNavigationState } from "@/services/queueNavigationModel";
import { getNextSongSleepTimerState } from "@/services/songSleepTimerModel";
import {
  hasReachedAutoSkipLimit, MAX_CONSECUTIVE_AUTO_SKIPS,
  noteAutomaticSkip, resetPlaybackFailures,
} from "@/services/playbackFailurePolicy";
import { usePlaybackSettingsStore } from "@/stores/playbackSettingsStore";
import { setupPlayerListeners } from "@/player/playerListeners";
import { createPlaybackStallMonitor } from "./playbackStallMonitor";
import { shouldAttributePlaybackErrorToCurrentSong, SILENCE_GAP_TRACK_ID, usePlayerStore } from "@/stores/playerStore";

declare const module: { exports: any };
const SERVICE_DESTROYED_EVENT = "auralflow-playback-service-destroyed";
interface PlaybackServiceSession {
  id: string;
  completion: Promise<void>;
  close: () => void;
}
interface RecoveryOperation {
  requestId: number;
  nativeError: Error | null;
}
let activeService: PlaybackServiceSession | null = null;

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function currentSongKey(): string | null {
  const song = usePlayerStore.getState().currentSong;
  return song ? buildSongKey(song) : null;
}

export default async function playbackService(data: { serviceId: string }): Promise<void> {
  if (!data || typeof data.serviceId !== "string" || !data.serviceId.trim()) {
    throw new Error("后台播放服务缺少实例标识，请安装包含最新原生补丁的应用");
  }
  if (activeService?.id === data.serviceId) return activeService.completion;
  activeService?.close();
  const subscriptions: { remove: () => void }[] = [];
  let recovery: RecoveryOperation | null = null;
  let chainRequestId = getCurrentPlaybackRequestId();
  let handledNativeRequest: number | null = null;
  let terminalRequest: number | null = null;
  let finish!: () => void;
  const completion = new Promise<void>((resolve) => { finish = resolve; });
  const session: PlaybackServiceSession = {
    id: data.serviceId,
    completion,
    close: () => {
      if (activeService !== session) return;
      activeService = null;
      recovery = null;
      resetPlaybackFailures();
      subscriptions.forEach((subscription) => subscription.remove());
      cancelPendingPlayback();
      // Headless 任务在最后一次统计落盘结束后才能返回。
      void usePlayerStore.getState().flushListeningStats().catch(error => {
        logger.error('后台播放服务结束时保存收听统计失败', error);
      }).finally(finish);
      logger.info("后台播放服务已结束", session.id);
    },
  };
  activeService = session;
  resetPlaybackFailures();
  subscriptions.push(DeviceEventEmitter.addListener(SERVICE_DESTROYED_EVENT, (event: { serviceId?: string }) => {
    if (event?.serviceId === session.id) session.close();
  }));

  function owns(operation: RecoveryOperation): boolean {
    return activeService === session && recovery === operation && isCurrentPlaybackRequest(operation.requestId);
  }

  async function hasNativePlaybackIntent(requestId: number): Promise<boolean> {
    if (activeService !== session || !isCurrentPlaybackRequest(requestId)) return false;
    // 原生意图是唯一依据：暂停期间迟到的 gap/ended/error 不得创建新的播放。
    const playWhenReady = await TrackPlayer.getPlayWhenReady();
    return activeService === session && isCurrentPlaybackRequest(requestId) && playWhenReady;
  }

  function syncExternalIntent(): void {
    const requestId = getCurrentPlaybackRequestId();
    if (requestId === chainRequestId) return;
    recovery = null;
    handledNativeRequest = null;
    terminalRequest = null;
    resetPlaybackFailures();
    chainRequestId = requestId;
  }

  function report(error: unknown): void {
    const message = failureMessage(error);
    logger.warn("后台播放失败", message);
    usePlayerStore.setState({ error: message, loading: false });
  }

  // 所有媒体回调在此接住拒绝；不能把通知栏命令错误遗留成 unhandled rejection。
  function listen<T extends Event>(event: T, listener: (payload: EventPayloadByEvent[T]) => void | Promise<void>) {
    const callback = async (payload: EventPayloadByEvent[Event]) => {
      if (activeService !== session) return;
      let requestId = getCurrentPlaybackRequestId();
      try {
        const pending = listener(payload as EventPayloadByEvent[T]);
        requestId = getCurrentPlaybackRequestId();
        await pending;
      } catch (error) {
        if (activeService === session && isCurrentPlaybackRequest(requestId)) report(error);
      }
    };
    const subscription = TrackPlayer.addEventListener<Event>(event, callback);
    subscriptions.push(subscription);
    return subscription;
  };

  async function runCommand(
    action: () => Promise<void>,
    { cancelPlayback = true }: { cancelPlayback?: boolean } = {},
  ): Promise<void> {
    recovery = null;
    handledNativeRequest = null;
    terminalRequest = null;
    resetPlaybackFailures();
    if (cancelPlayback) cancelPendingPlayback();
    const pending = action();
    chainRequestId = getCurrentPlaybackRequestId();
    await pending;
  }

  async function invoke(operation: RecoveryOperation, action: () => Promise<void>): Promise<void> {
    if (!owns(operation) || !await hasNativePlaybackIntent(operation.requestId) || !owns(operation)) return;
    operation.nativeError = null;
    let pending: Promise<void>;
    try {
      // 播放入口同步认领意图；其后异步步骤不得用用户的新意图替换本操作所有权。
      pending = action();
    } finally {
      operation.requestId = getCurrentPlaybackRequestId();
      chainRequestId = operation.requestId;
    }
    await pending;
  }

  async function stopAfterFailure(operation: RecoveryOperation, message: string): Promise<void> {
    if (!owns(operation)) return;
    terminalRequest = operation.requestId;
    handledNativeRequest = operation.requestId;
    report(message);
    usePlayerStore.setState({ isPlaying: false });
    try {
      await TrackPlayer.stop();
    } catch (error) {
      if (owns(operation)) report(`${message}（停止播放失败：${failureMessage(error)}）`);
    }
  }

  async function recoverFailure(operation: RecoveryOperation, initialError: unknown, nativeFailure: boolean): Promise<void> {
    let error = initialError;
    let shouldRetry = nativeFailure;
    while (owns(operation)) {
      if (!await hasNativePlaybackIntent(operation.requestId) || !owns(operation)) return;
      const song = usePlayerStore.getState().currentSong;
      if (!song) return;
      if (shouldRetry) {
        logger.warn("原生播放失败，继续同歌曲换源", failureMessage(error));
        try {
          await invoke(operation, () => recoverCurrentSongPlayback(operation.requestId, {
            hasPlaybackIntent: () => hasNativePlaybackIntent(operation.requestId),
          }));
          if (!owns(operation)) return;
          if (!operation.nativeError) return;
          error = operation.nativeError;
          continue;
        } catch (retryError) {
          if (!owns(operation)) return;
          error = retryError;
        }
      }
      if (!owns(operation)) return;
      logger.warn("播放恢复失败", failureMessage(error));
      const blockReason = !usePlaybackSettingsStore.getState().autoSkipOnPlaybackError
        ? "自动跳过已关闭"
        : hasReachedAutoSkipLimit()
          ? `连续 ${MAX_CONSECUTIVE_AUTO_SKIPS} 首播放失败，已停止自动跳过`
          : resolveAutoSkipBlockReason();
      if (blockReason) {
        await stopAfterFailure(operation, `${failureMessage(error)}（${blockReason}）`);
        return;
      }
      const previousKey = currentSongKey();
      try {
        await invoke(operation, () => playNext(true));
        if (!owns(operation)) return;
        if (currentSongKey() !== previousKey) noteAutomaticSkip();
        if (!operation.nativeError) return;
        error = operation.nativeError;
        shouldRetry = true;
      } catch (nextError) {
        if (!owns(operation)) return;
        const changedSong = currentSongKey() !== previousKey;
        if (changedSong) noteAutomaticSkip();
        if (!changedSong) {
          // FM 拉新等失败没有换到新曲，继续同一步不会消耗歌曲额度，必须明确停手。
          await stopAfterFailure(operation, failureMessage(nextError));
          return;
        }
        error = nextError;
        shouldRetry = false;
      }
    }
  }

  async function runRecovery(action: (operation: RecoveryOperation) => Promise<void>): Promise<void> {
    syncExternalIntent();
    if (recovery || terminalRequest === getCurrentPlaybackRequestId()) return;
    const operation: RecoveryOperation = { requestId: getCurrentPlaybackRequestId(), nativeError: null };
    recovery = operation;
    try {
      if (await hasNativePlaybackIntent(operation.requestId) && owns(operation)) await action(operation);
    } finally {
      // 实例内令牌释放；旧 finally 不得解除手动接管或新服务的恢复锁。
      if (recovery === operation) recovery = null;
    }
  }

  async function advanceAfterTrackFinished(): Promise<void> {
    await runRecovery(async (operation) => {
      const { playMode, queue, playbackContext, sleepTimerSongActive, sleepTimerSongCount } = usePlayerStore.getState();
      if (sleepTimerSongActive) {
        // 先结算真实曲末，再决定重播或取下一首；换源重载和手动切歌不计为听完。
        const next = getNextSongSleepTimerState({ isActive: true, remainingSongs: sleepTimerSongCount });
        usePlayerStore.setState({ sleepTimerSongActive: next.isActive, sleepTimerSongCount: next.remainingSongs });
        if (next.shouldPause) {
          try {
            await invoke(operation, () => usePlayerStore.getState().pause());
          } catch (error) {
            // 定时停止失败不能触发歌曲故障恢复，否则会再次开始播放。
            if (owns(operation)) report(`睡眠定时停止失败：${failureMessage(error)}`);
          } finally {
            // pause 同步认领了新意图；沿用恢复器终止标记拦住迟到 gap/ended。
            if (owns(operation)) terminalRequest = operation.requestId;
          }
          return;
        }
      }
      try {
        if (playbackContext.type !== "personalFm" && playMode === "single") {
          await TrackPlayer.skip(0);
          if (!owns(operation)) return;
          await TrackPlayer.seekTo(0);
          if (!await hasNativePlaybackIntent(operation.requestId) || !owns(operation)) return;
          await TrackPlayer.play();
          if (!owns(operation)) return;
          const current = usePlayerStore.getState();
          if (current.currentSong) startListeningSession(current.currentSong, 0, current.playbackRate);
          usePlayerStore.setState({ position: 0, isPlaying: true, onSilenceGap: false });
          return;
        }
        if (queue.length === 0 && playbackContext.type !== "personalFm") return;
        await invoke(operation, () => playNext(true));
        if (owns(operation) && operation.nativeError) await recoverFailure(operation, operation.nativeError, true);
      } catch (error) {
        if (owns(operation)) await recoverFailure(operation, error, false);
      }
    });
  }

  async function handleNativeFailure(requestId: number, error: Error): Promise<void> {
    if (activeService !== session || !isCurrentPlaybackRequest(requestId)) return;
    if (!shouldAttributePlaybackErrorToCurrentSong() || !usePlayerStore.getState().currentSong) return;
    syncExternalIntent();
    if (handledNativeRequest === requestId || terminalRequest === requestId) return;
    handledNativeRequest = requestId;
    if (recovery && owns(recovery)) {
      recovery.nativeError = error;
      return;
    }
    await runRecovery(operation => recoverFailure(operation, error, true));
  }

  setupPlayerListeners();
  const stalls = createPlaybackStallMonitor(handleNativeFailure, report);
  subscriptions.push(stalls);
  logger.info("后台播放服务已就绪", session.id);
  // RNTP 原生 HeadlessJsTaskService 已持有服务级 WakeLock，不叠加共享的临时锁。
  // transport 由 store 同步认领意图并收口未完成的装载；正常续播不重建原生队列。
  listen(Event.RemotePlay, () => runCommand(() => resumePlayback(), { cancelPlayback: false }));
  listen(Event.RemotePause, () => runCommand(() => usePlayerStore.getState().pause(), { cancelPlayback: false }));
  listen(Event.RemoteStop, () => runCommand(() => usePlayerStore.getState().stop(), { cancelPlayback: false }));
  // 导航只失效恢复令牌：解析是否可抢占、原生提交如何合并，统一由导航入口决定。
  listen(Event.RemoteNext, () => runCommand(() => playNext(false), { cancelPlayback: false }));
  listen(Event.RemotePrevious, () => runCommand(() => playPrevious(), { cancelPlayback: false }));
  // seek 不作废在途解析：它只挪动播放位置，不表达「换歌」意图。默认的 cancelPlayback
  // 只推进代次不清 loading，解析在途时从锁屏拖进度会把 UI 永久钉在加载态。
  listen(Event.RemoteSeek, ({ position }) => runCommand(() => usePlayerStore.getState().seekTo(position), { cancelPlayback: false }));
  listen(Event.RemoteDuck, async ({ paused, permanent }) => {
    const action = getAudioInterruptionAction({
      paused, permanent,
      pauseOnExternalPlayback: usePlaybackSettingsStore.getState().pauseOnExternalPlayback,
      currentVolume: usePlayerStore.getState().volume,
    });
    if (action.type === "pause") {
      await runCommand(() => usePlayerStore.getState().pause(), { cancelPlayback: false });
      usePlayerStore.setState({ externalDuckVolume: null });
      return;
    }
    if (action.type === "setVolume") {
      await TrackPlayer.setVolume(action.volume);
      usePlayerStore.setState({ externalDuckVolume: paused ? action.volume : null });
      return;
    }
    if (usePlayerStore.getState().externalDuckVolume != null) usePlayerStore.setState({ externalDuckVolume: null });
  });
  listen(Event.PlaybackActiveTrackChanged, async ({ track, lastTrack }) => {
    if (track?.id !== SILENCE_GAP_TRACK_ID) return;
    const song = usePlayerStore.getState().currentSong;
    if (lastTrack && song && lastTrack.id !== `${song.source}-${song.id}`) return;
    stalls.reset();
    await advanceAfterTrackFinished();
  });
  listen(Event.PlaybackQueueEnded, async () => {
    if (usePlayerStore.getState().onSilenceGap === false) return;
    await advanceAfterTrackFinished();
  });
  // 曲末预读已由 setupPlayerListeners 注册，后台只负责检测停滞。
  listen(Event.PlaybackProgressUpdated, ({ position }) => stalls.observe(position));
  listen(Event.PlaybackState, ({ state }) => stalls.stateChanged(state));
  listen(Event.PlaybackPlayWhenReadyChanged, ({ playWhenReady }) => {
    if (playWhenReady) stalls.observe(usePlayerStore.getState().position);
    else stalls.reset();
  });
  listen(Event.PlaybackError, async ({ message }) => {
    if (!shouldAttributePlaybackErrorToCurrentSong() || !usePlayerStore.getState().currentSong) return;
    syncExternalIntent();
    const requestId = getCurrentPlaybackRequestId();
    if (handledNativeRequest === requestId || terminalRequest === requestId) return;
    // PlaybackError 没有轨道或意图 ID；读取当前原生状态，排除新曲已起播后的旧事件。
    const nativeState = await TrackPlayer.getPlaybackState();
    if (nativeState.state !== State.Error) return;
    const error = new Error(typeof message === "string" && message ? message : "播放失败");
    await handleNativeFailure(requestId, error);
  });
  // Promise 与原生 MusicService 同寿命，错误恢复结束不得终结 Headless 任务。
  return completion;
}

function resolveAutoSkipBlockReason(): string | null {
  const { playbackContext, playMode, queue, currentIndex, shuffleHistory, playedIndices } = usePlayerStore.getState();
  if (playbackContext.type === "personalFm") return null;
  if (playMode === "single") return "单曲循环";
  if (queue.length <= 1) return "队列里没有其它歌曲";
  const next = getNextQueueNavigationState({ queueLength: queue.length, currentIndex, playMode, shuffleHistory, playedIndices });
  if (next.nextIndex == null) return "已到队列末尾";
  if (next.nextIndex === currentIndex) return "队列里没有其它歌曲";
  return null;
}

module.exports = playbackService;
