import type { LocalMediaPlaybackState } from "@/services/localMediaPlaybackModel";
import { create } from "zustand";
import { reorderQueueState, type QueueReorderStatus } from "@/services/queueReorderModel";
import { shiftQueueIndicesAfterInsert } from "@/services/queueNavigationModel";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import TrackPlayer, {
  State,
  RepeatMode,
  Event,
  AppKilledPlaybackBehavior,
  Capability
} from "react-native-track-player";
import type { MusicInfo } from "@lx/core";
import { buildSongKey } from "@lx/core";
import { normalizeSongSleepTimerCount, parseSleepTimerInput } from "@/services/songSleepTimerModel";
import { getNextMobilePlayMode, type MobilePlayMode } from "@/services/mobilePlayModeModel";
import { clampPlaybackRate, DEFAULT_PLAYBACK_RATE } from "@/services/playerRateModel";
import { DEFAULT_VOLUME, getNextMuteState, getNextVolumeState } from "@/services/playerVolumeModel";
import { insertSongAtQueueEnd, insertSongToPlayNext } from "@/services/songQueueActions";
import { syncPlaybackParameters } from "@/services/androidPitchService";
import { buildMobilePlayRequestKey } from "@/services/playerRequestModel";
import { beginPlaybackRequest, getCurrentPlaybackRequestId, isCurrentPlaybackRequest, notePlaybackSeek, subscribePlaybackRequest } from "@/services/playbackRequest";
import { cancelPendingPlayback } from "@/services/switchStepSession";
import {
  isLyricOverlaySupported,
  setLyricOverlayClockRate,
} from "@/services/lyricOverlayService";
import { syncLyricOverlayPlaybackClock } from "@/services/lyricOverlayPlayback";
import { logger } from "@/services/logger";
import { flushListeningSession, onPlaybackProgress, resetListeningSession, seekListeningSession, startListeningSession } from "@/services/listenTrackerService";



// ── 播放竞态保护 ──

let nativeQueueClear: Promise<void> | null = null;

/** 被取消的装载尚未拥有 currentUrl，不能把上首地址当作本曲的续播凭据。 */
function cancelTransportPlayback(): number {
  const { loading } = usePlayerStore.getState();
  const requestId = cancelPendingPlayback();
  if (loading) usePlayerStore.setState({ loading: false, currentUrl: null });
  return requestId;
}

// 底层 play 最近一次接管的歌曲 key（play 入口同步登记）。PlaybackError 没有曲目归属，
// 据此做同步归属判定（不引入桥接调用，保住错误处置「必须同步完成」的约定）：
// 切歌在途时它 ≠ currentSong 的 key，迟到的旧曲错误不得触发重播。
let lastQueuedTrackOwnerKey: string | null = null;

/**
 * PlaybackError 归属判定：这条错误是否还能归因给 currentSong。
 * 有更新的播放请求在途（用户已点新歌，play 已带着新曲进入解析/reset/add 流程）时，
 * 错误无论属于正被替换的旧曲还是装车中的新曲，都不再归因 currentSong——
 * 旧曲错误重播会劫持刚点的新歌，新曲错误由其自身 play 流程与后续事件收口。
 */
export function shouldAttributePlaybackErrorToCurrentSong(): boolean {
  const { currentSong } = usePlayerStore.getState();
  if (!currentSong) return false;
  const key = buildSongKey(currentSong);
  return lastQueuedTrackOwnerKey === null || lastQueuedTrackOwnerKey === key;
}

// 已判定为试听片段的歌曲 key：进度事件 0.25s 触发一次，防同一首歌重复告警。
// 归 store 持有是因为它与播放会话同寿命：play 成功提交时清空（见 play）。
const previewRejectedKeys = new Set<string>();

/**
 * 认领一次试听判定：本播放会话内首次判定返回 true，已处置过返回 false。
 * 判定后的处置（停播、清各级缓存）属于编排，见 src/player/playerListeners.ts。
 */
export function claimPreviewRejection(songKey: string): boolean {
  if (previewRejectedKeys.has(songKey)) return false;
  previewRejectedKeys.add(songKey);
  return true;
}

// 播放失败的重试额度与处置结论由 @/services/playbackFailurePolicy 统一持有：
// 本 store 与后台 playbackService 监听同一条原生事件，各自记账会得出矛盾结论。

// 同 key 播放进入去重（对齐桌面端 inflightPlayRequest）：同 key 的并发 play 复用同一 Promise，
// 避免重复 reset/add 同一 track；不同 key 不去重，仍靠上面的令牌丢弃过期请求。
// key 含音质：同一首歌切换音质后再切，需发起全新 play 而不是复用旧音质的在途请求。
const nativePlayRequests = new Set<{ requestKey: string; requestId: number; promise: Promise<void> }>();

/**
 * 相邻 play 请求的原生写入屏障：从 getQueue() 快照到 remove() 完成的整段串行。
 * 并发 play 的 skip/remove 都基于各自快照的队列下标，不串行的话后发请求的 skip
 * 会落在先发请求刚加入的真实轨上（UI 显示新歌、实际出声是旧歌），随后先发请求的
 * remove 还会删掉后发请求的活动轨，留下双重占位轨。
 *
 * 等待不必等屏障持有者写完：持有者一旦被更新的请求取代，等待者立即放行——
 * 被取代的请求在自己的下一个检查点就会放弃剩余原生写入（含 remove），不再有
 * 交错写入；clearQueue 的排空语义由 nativePlayRequests 本身保证，不受影响。
 */
interface NativeWriteBarrier {
  done: Promise<void>;
  owner: number;
  /** 持有者被取代时提前放行等待者（清队列等主动放弃路径不经过这里）。 */
  release: () => void;
}
let nativePlayWriteBarrier: NativeWriteBarrier | null = null;





/**
 * 曲末静音占位轨。
 *
 * 每首歌入队时跟一条静音占位（raw/silence_2s.wav，现为 15s），使曲末不会因队列见底而停止播放——播放不停，
 * 前台服务就不会被回收，JS 线程有机会在这段窗口内醒来解析并切下一首。
 * 检测到当前活动轨是它，就等同于「上一首播完了」。
 *
 * 包名固定于 android/app/build.gradle 的 applicationId；若修改需同步此处。
 * 音频文件：android/app/src/main/res/raw/silence_2s.wav
 */
export const SILENCE_GAP_TRACK_ID = "__auralflow_silence_gap__";
const SILENCE_GAP_TRACK_URL = "android.resource://cn.chenle.auralflow.mobile/raw/silence_2s";

// ── 音量持久化 ──

const VOLUME_STORAGE_KEY = "af-player-volume";

let volumePersistTimer: ReturnType<typeof setTimeout> | null = null;



function persistVolume(volume: number): void {

  if (volumePersistTimer) clearTimeout(volumePersistTimer);

  volumePersistTimer = setTimeout(() => {

    volumePersistTimer = null;

    AsyncStorage.setItem(VOLUME_STORAGE_KEY, String(Math.round(volume * 100))).catch(() => {});

  }, 400);

}



export async function loadPersistedVolume(): Promise<number | null> {

  try {

    const raw = await AsyncStorage.getItem(VOLUME_STORAGE_KEY);

    if (raw != null) {

      const parsed = parseInt(raw, 10);

      if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 100) return parsed / 100;

    }

  } catch { /* 读取/解析失败：无持久化音量，回退 null */ }

  return null;

}



export type PlayMode = MobilePlayMode;
export type PlaybackContextType = "queue" | "personalFm";

/**
 * 私人 FM 播放上下文。
 *
 * 已播与在播的那一批就是顶层的 queue / currentIndex——队列面板的移除、撤销、拖拽、
 * 「下一首播放」改的都是它们，FM 的「下一首」也从它们往后数。这里只放队列表达不了的
 * 东西：还没进队列的推荐缓冲，以及服务端是否还有更多。
 *
 * 对象身份是 FM 会话的版本凭据：store 里每个改动 FM 批次或指针的动作都会换一个新对象，
 * 在途的后台补拉据此判断自己是否过期（见 playerService.playNextPersonalFmSong）。
 */
export interface PersonalFmContext {
  type: "personalFm";
  buffer: MusicInfo[];
  hasMore: boolean;
}

export type PlaybackContext =
  | { type: "queue" }
  | PersonalFmContext;

/** resumeTransport 交还给编排层的重载目标：当前曲在原生侧没有可续播的轨道。 */
export interface PlaybackReloadTarget {
  /** 本次续播认领的播放请求；重载沿用它，期间被新意图取代即作废。 */
  requestId: number;
  song: MusicInfo;
  /** 当前曲仍占着的队列槽位；已不在槽位上（如跨源接管后的替代曲）时为 null。 */
  queueIndex: number | null;
  startPosition: number | undefined;
}

let isPlayerSetup = false;
let playerSetupPromise: Promise<void> | null = null;

/** 原生 TrackPlayer 是否已完成 setupPlayer（单一真相源，供短媒体会话等外部模块判空）。 */
export function isTrackPlayerSetup(): boolean {
  return isPlayerSetup;
}

/**
 * 惰性初始化 TrackPlayer，带并发守卫（复用同一次 Promise，避免并发调用重复 setup）。
 * 快照恢复会先把 currentSong 写回 store 让 PlayerBar 可点，但此时播放器尚未 setup；
 * 所有会触碰原生播放器的控制方法都必须先 await 本函数，避免在未初始化时调用原生而崩溃。
 */
async function ensurePlayerSetup(): Promise<void> {
  if (isPlayerSetup) return;
  if (!playerSetupPromise) {
    playerSetupPromise = (async () => {
      // 把缓冲交给原生（ExoPlayer / AVPlayer），不做桌面端 WebAudio 的精细控制。
      // 移动端让原生播放器自行管理缓冲/节流，只做必要调优。
      // 注意：音频焦点中断（handleAudioFocus）由 RemoteDuck 事件 + audioInterruptionPolicy
      // 自定义处理，故不启用 autoHandleInterruptions，避免双重处理。
      // maxCacheSize：启用 ExoPlayer SimpleCache 边播边缓存，
      // 播放过的歌曲片段落盘，再次播放同一 URL 时离线即开、省流量。默认 1GB。
      await TrackPlayer.setupPlayer({
        minBuffer: 8,
        maxBuffer: 30,
        backBuffer: 6,
        // 起播缓冲从 2.5s 降到 1s：切歌后不必等 CDN 填满 2.5s 才出声。
        // 弱网卡顿由 ExoPlayer 自己回缓冲，不靠拉高这个门槛。
        playBuffer: 1.0,
        maxCacheSize: 1024 * 1024 * 1024,
      });
      await TrackPlayer.updateOptions({
        android: {
          appKilledPlaybackBehavior: AppKilledPlaybackBehavior.ContinuePlayback,
        },
        capabilities: [
          Capability.Play,
          Capability.Pause,
          Capability.Stop,
          Capability.SkipToNext,
          Capability.SkipToPrevious,
          Capability.SeekTo,
        ],
        notificationCapabilities: [
          Capability.Play,
          Capability.Pause,
          Capability.SkipToNext,
          Capability.SkipToPrevious,
        ],
        // 进度事件间隔 0.25s：歌词行高亮/迷你进度在 250ms 内跟随行边界切换。
        // 精确行触发。4 次/秒的状态更新对现代设备负担可忽略，且 position 订阅方
        // 均做了隔离/节流（PlayerBar 迷你歌词为叶子组件、悬浮窗更新有 250ms 节流）。
        progressUpdateEventInterval: 0.25,
      });
      // 原生重复模式固定 Off（见 setPlayMode 注释），保证每次启动的初始原生状态确定
      await TrackPlayer.setRepeatMode(RepeatMode.Off);
      isPlayerSetup = true;
    })();
  }
  try {
    await playerSetupPromise;
  } catch (error) {
    // setup 失败：清空缓存的 Promise，允许下次重试
    playerSetupPromise = null;
    throw error;
  }
}

// ─ 睡眠定时器 ──
//
// 记账模型：剩余毫秒 sleepTimerRemainingMs + 上次结算时间点 sleepTimerLastReconcileAt。
// 每次结算按「真实经过时间」一次性补扣（仅播放中扣减），而不是靠逐分钟 setTimeout 累加。
// 纯 timer 链在后台会被系统冻结/节流，可能整段不回调（设 30 分钟睡到早上还在放）。
// 三个结算入口共用同一个幂等 reconcile：
//   1) 定时器：前台的分钟级心跳，以及到点唤醒；
//   2) AppState 回到 active：把 timer 冻结期间的欠账一次结清，已到点则立即停；
//   3) 原生进度事件（0.25s 一次）：事件在流时无需等 timer，到点即停。
let sleepTimerId: ReturnType<typeof setTimeout> | null = null;
let sleepTimerRemainingMs = 0;
let sleepTimerLastReconcileAt = 0;
let sleepTimerAppStateSubscription: { remove: () => void } | null = null;

/** 前台心跳上限：到点前每分钟唤醒一次刷新剩余分钟显示即可。 */
const SLEEP_TIMER_HEARTBEAT_MS = 60_000;

/** 进度事件驱动的结算节流：4 次/秒的事件不必每次都重排定时器。 */
const SLEEP_TIMER_EVENT_RECONCILE_INTERVAL_MS = 1_000;

/** pause 失败后的最小重试间隔：remaining 已为 0，重排定时器 0ms 后即触发，
 * 进度事件（1s 节流）也会不断到点，原生持续失败时会形成每秒/更密的重试风暴。 */
const SLEEP_TIMER_RETRY_INTERVAL_MS = 10_000;
let sleepTimerLastPauseFailureAt = 0;

function clearSleepTimerTimeout() {
  if (sleepTimerId) {
    clearTimeout(sleepTimerId);
    sleepTimerId = null;
  }
}

function ensureSleepTimerAppStateListener() {
  if (sleepTimerAppStateSubscription) return;
  sleepTimerAppStateSubscription = AppState.addEventListener("change", (state) => {
    // 后台 timer 被冻结期间账没结：回前台立即按真实经过时间补扣
    if (state === "active") reconcileSleepTimer();
  });
}

function resetSleepTimerAccounting() {
  sleepTimerRemainingMs = 0;
  sleepTimerLastReconcileAt = Date.now();
}

/** 播放/暂停切换时重置结算基准，避免把暂停期间的时间算进播放时长。 */
function syncSleepTimerClock() {
  sleepTimerLastReconcileAt = Date.now();
}

function scheduleSleepTimerTimeout() {
  clearSleepTimerTimeout();
  if (!usePlayerStore.getState().sleepTimerActive) return;
  // 到点已过（remaining=0）但上次 pause 刚失败：按重试间隔重排，避免失败后每次心跳/进度事件都立刻重试。
  const alreadyDue = sleepTimerRemainingMs <= 0;
  let interval = SLEEP_TIMER_HEARTBEAT_MS;
  if (alreadyDue) {
    const sinceFailure = Date.now() - sleepTimerLastPauseFailureAt;
    interval = sinceFailure < SLEEP_TIMER_RETRY_INTERVAL_MS
      ? SLEEP_TIMER_RETRY_INTERVAL_MS - sinceFailure
      : 0;
  }
  sleepTimerId = setTimeout(() => {
    sleepTimerId = null;
    reconcileSleepTimer();
  }, Math.max(0, alreadyDue ? interval : Math.min(sleepTimerRemainingMs, interval)));
}

/**
 * 结算睡眠定时（幂等）：按真实经过时间补扣剩余时长。
 * 暂停中只推进时间点不扣减（对齐主流语义：只统计实际播放时长）。
 */
function reconcileSleepTimer(): void {
  const { sleepTimerActive, sleepTimerMinutes, isPlaying } = usePlayerStore.getState();
  if (!sleepTimerActive || sleepTimerMinutes == null) return;

  const now = Date.now();
  const elapsed = Math.max(0, now - sleepTimerLastReconcileAt);
  sleepTimerLastReconcileAt = now;

  if (isPlaying) {
    sleepTimerRemainingMs = Math.max(0, sleepTimerRemainingMs - elapsed);
    if (sleepTimerRemainingMs <= 0) {
      // 已到点但距上次 pause 失败不足重试间隔：不重试，只把下一次检测排到间隔之后。
      // 判定必须放在这里而不是 scheduleSleepTimerTimeout：进度事件入口
      // （maybeReconcileSleepTimer，1s 节流）不经过定时器，只在定时器上做间隔会漏掉它。
      const sinceFailure = now - sleepTimerLastPauseFailureAt;
      if (sinceFailure < SLEEP_TIMER_RETRY_INTERVAL_MS) {
        scheduleSleepTimerTimeout();
        return;
      }
      // 时间到：先停播，成功后才清定时器状态。提前清状态而 pause 失败的话
      // 定时器已注销、音乐继续播，用户以为的「定时关闭」就再也不会触发。
      clearSleepTimerTimeout();
      const pausePromise = usePlayerStore.getState().pause();
      // 失败处理直接挂在 pause 的 promise 上（不经 .then 链，保证最少的微任务后可见）；
      // pause 会同步认领新意图，不能再用调用前的代次做归属检查。
      pausePromise.catch((error: unknown) => {
        const message = `睡眠定时停止失败：${error instanceof Error ? error.message : String(error)}`;
        logger.error(message, error);
        usePlayerStore.setState({ error: message });
        // pause 失败保留定时器状态：按最小重试间隔重排到点检测，下次结算仍会尝试停播，
        // 且原生持续失败时不形成每次心跳都重试的紧密循环。
        sleepTimerLastPauseFailureAt = Date.now();
        scheduleSleepTimerTimeout();
      });
      void pausePromise.then(() => {
        resetSleepTimerAccounting();
        usePlayerStore.setState({ sleepTimerMinutes: null, sleepTimerActive: false });
      }, () => undefined);
      return;
    }
    const nextMinutes = Math.max(1, Math.ceil(sleepTimerRemainingMs / 60_000));
    if (nextMinutes !== sleepTimerMinutes) {
      usePlayerStore.setState({ sleepTimerMinutes: nextMinutes });
    }
  }

  scheduleSleepTimerTimeout();
}

/** 进度事件驱动入口：节流后走同一次结算。 */
function maybeReconcileSleepTimer(): void {
  if (!usePlayerStore.getState().sleepTimerActive) return;
  if (Date.now() - sleepTimerLastReconcileAt < SLEEP_TIMER_EVENT_RECONCILE_INTERVAL_MS) return;
  reconcileSleepTimer();
}

export interface PlayerState {
  // 当前播放
  currentSong: MusicInfo | null;
  /** 仅播放展示用的派生资料，不写回歌曲、队列或播放快照。 */
  localMedia: LocalMediaPlaybackState | null;
  currentUrl: string | null;

  // 播放状态
  isPlaying: boolean;
  loading: boolean;
  error: string | null;
  /** 跨源降级等一次性播放提示；约 10s 后自动清除 */
  playbackNotice: string | null;
  playbackRate: number;
  volume: number;
  previousVolume: number;
  isMuted: boolean;
  /**
   * 外部音频临时压低（duck）时被压到的音量，null 表示未处于 duck 态。
   * duck 只改原生音量不动 store.volume；切歌淡入时以它为上限，
   * 避免导航播报等外部音频期间自动切歌把音量淡回满格。
   */
  externalDuckVolume: number | null;

  // 播放进度
  position: number;
  duration: number;

  // 播放队列
  queue: MusicInfo[];
  currentIndex: number;
  shuffleHistory: number[];
  /** 随机模式本轮已播放过的索引，用于整轮去重（避免短期内重复随机到同一首） */
  playedIndices: number[];
  /** 「下一首播放」锚点：随机 / FM 模式下取下一首时优先播它（只存曲目身份，避免下标漂移） */
  pinnedNextSong: MusicInfo | null;

  // 播放模式
  playMode: PlayMode;

  // 播放上下文
  playbackContext: PlaybackContext;

  // 歌词
  lyrics: Array<{ time: number; text: string; tr?: string; roma?: string }>;

  // 睡眠定时器
  sleepTimerMinutes: number | null;
  sleepTimerActive: boolean;
  sleepTimerSongCount: number;
  sleepTimerSongActive: boolean;
}

interface PlayerActions {
  // 播放控制
  play: (song: MusicInfo, url: string, headers?: Record<string, string>, startPosition?: number, requestId?: number) => Promise<void>;
  pause: () => Promise<void>;
  /**
   * transport 续播的原生半段：同步认领播放意图并收口未完成的装载。
   * 当前曲在原生侧有可续播的轨道时直接续播，返回 null；
   * 没有（播放器未 setup，或装载被取消后 currentUrl 已清空）时不碰原生，
   * 排空已送入原生的旧提交后把重载目标交还调用方——重新取链是编排，
   * 由 playerService.resumePlayback 完成。界面与媒体按键一律走 resumePlayback。
   */
  resumeTransport: () => Promise<PlaybackReloadTarget | null>;
  /**
   * 切歌起步阶段先压掉声音（只动音量、不动播放状态）。
   *
   * 解析 + 装车那几百毫秒里让上一首继续响，用户会以为「没点上」而重复点击，
   * 结果多跳过一首。暂停会改播放状态（前台服务、暂停语义、锁屏按钮都跟着变），
   * 静音则是零语义改动的做法：新曲起播时 play() 会把音量恢复成目标值。
   */
  silenceCurrentTrack: () => Promise<void>;
  stop: () => Promise<void>;
  seekTo: (position: number) => Promise<void>;
  setPlaybackRate: (rate: number) => Promise<void>;
  flushListeningStats: () => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  toggleMute: () => Promise<void>;

  // 睡眠定时器
  startSleepTimer: (minutes: number) => void;
  startSongSleepTimer: (songCount: number) => void;
  cancelSleepTimer: () => void;

  // 队列控制
  setQueue: (songs: MusicInfo[], startIndex?: number) => void;
  addToQueue: (song: MusicInfo) => void;
  /**
   * 「下一首播放」的队列半段：把歌插到当前曲之后并记下锚点。
   * 返回 true 表示插入前没有当前曲（空队列 / 无指针），这首歌已成为队首且尚未出声——
   * 起播与预取是编排，由 playerService.queueSongToPlayNext 完成，界面一律走它。
   */
  playNextInQueue: (song: MusicInfo) => boolean;
  removeFromQueue: (index: number) => void;
  /** 撤销移除：把歌曲插回原索引，并同步平移当前曲与历史下标。 */
  insertQueueAt: (index: number, song: MusicInfo) => void;
  reorderQueue: (expectedQueue: readonly MusicInfo[], from: number, to: number) => QueueReorderStatus;
  clearQueue: () => Promise<void>;

  // 播放模式
  setPlayMode: (mode: PlayMode) => Promise<void>;
  togglePlayMode: () => Promise<void>;

  // FM 上下文
  setQueuePlaybackContext: () => void;
  setPersonalFmContext: (payload: {
    currentBatch: MusicInfo[];
    currentBatchIndex: number;
    buffer?: MusicInfo[];
    hasMore?: boolean;
  }) => void;
  setPersonalFmBatchIndex: (index: number) => void;
  appendPersonalFmBuffer: (songs: MusicInfo[], hasMore?: boolean) => void;
  shiftPersonalFmBuffer: () => MusicInfo | null;
  markCurrentPersonalFmSongSkipped: () => void;

  // 状态更新
  buffered: number;
  /**
   * 原生活动轨是否为曲末 2s 静音占位轨。
   * 间隙期间进度/时长事件属于占位轨：写入会污染真实进度（进度条跳成 2s），
   * seek 也会被按占位轨时长理解（表现"点了没反应"），消费方据此忽略/映射。
   */
  onSilenceGap: boolean;
  updateProgress: (position: number, duration: number, buffered?: number) => void;
  setLyrics: (lyrics: Array<{ time: number; text: string; tr?: string; roma?: string }>) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  notifyPlaybackNotice: (text: string) => void;
  syncPlayerState: (state: State) => void;
}

type PlayerStore = PlayerState & PlayerActions;

/** 跨源降级注记停留时长（对齐桌面端）：足够被看见，又不至于常驻压住迷你栏 */
const PLAYBACK_NOTICE_HOLD_MS = 10_000;
let playbackNoticeToken = 0;

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  // 初始状态
  currentSong: null,
  localMedia: null,
  currentUrl: null,
  isPlaying: false,
  loading: false,
  error: null,
  playbackNotice: null,
  playbackRate: DEFAULT_PLAYBACK_RATE,
  volume: DEFAULT_VOLUME,
  previousVolume: DEFAULT_VOLUME,
  isMuted: false,
  externalDuckVolume: null,
  position: 0,
  duration: 0,
  buffered: 0 as number,
  onSilenceGap: false,
  queue: [],
  currentIndex: -1,
  shuffleHistory: [],
  playedIndices: [],
  pinnedNextSong: null,
  playMode: "list",
  playbackContext: { type: "queue" },
  lyrics: [],
  sleepTimerMinutes: null,
  sleepTimerActive: false,
  sleepTimerSongCount: 0,
  sleepTimerSongActive: false,

  // 播放控制

  play: async (song: MusicInfo, url: string, headers?: Record<string, string>, startPosition?: number, intent?: number) => {
    if (intent !== undefined && !isCurrentPlaybackRequest(intent)) return;
    // 同 key 并发 play 去重：直接复用进行中的同一请求；完成后清除。不同 key 走下方令牌竞态丢弃。
    const requestKey = buildMobilePlayRequestKey(song);
    // 登记本次 play 接管的歌曲：此后到 currentSong 落库前到达的 PlaybackError
    // 一律不归因旧 currentSong（见 shouldAttributePlaybackErrorToCurrentSong）。
    lastQueuedTrackOwnerKey = buildSongKey(song);
    const inflight = Array.from(nativePlayRequests).find(entry =>
      entry.requestKey === requestKey && isCurrentPlaybackRequest(entry.requestId)
    );
    if (inflight) return inflight.promise;

    // 过期请求仍可能持有原生写入，必须保留到真正结束，清空队列才能完整等待它们。
    const requestId = intent ?? beginPlaybackRequest();
    const request = (async () => {

    try {

      set({ loading: true, error: null });



      // 确保播放器已初始化

      // 清队列先等旧原生调用结束再 reset，新请求必须等这个清理屏障。
      if (nativeQueueClear) await nativeQueueClear;
      if (!isCurrentPlaybackRequest(requestId)) return;
      await ensurePlayerSetup();

      // 竞态检查：已有更新的 play 请求，丢弃本次

      if (!isCurrentPlaybackRequest(requestId)) return;



      // 原生写入屏障：等上一次 play 的原生段（getQueue→add→skip→remove）结束（或其
      // 已被取代）再开始，本请求的快照与写入之间不再被相邻 play 交错。
      // 只保留本请求自己的引用：全局槽位可能被同代次的另一个 play 换成它的屏障。
      let ownWriteBarrier: NativeWriteBarrier | null = null;
      {
        const previous = nativePlayWriteBarrier;
        let releaseBarrier = () => {};
        const barrier: NativeWriteBarrier = {
          owner: requestId,
          release: () => releaseBarrier(),
          done: new Promise<void>((resolve) => { releaseBarrier = resolve; }),
        };
        nativePlayWriteBarrier = barrier;
        ownWriteBarrier = barrier;
        // 持有者已被取代（更新请求可能在本请求创建屏障之前就接管了代次）：
        // 它只剩到下一个检查点就会放弃写入，等待它的写完只会放大竞态窗口。
        const previousSettled = previous == null || !isCurrentPlaybackRequest(previous.owner);
        if (!previousSettled) {
          await Promise.race([
            previous.done,
            // 持有者此后被新请求取代时立即放行；正常结束由持有者 finally 释放。
            new Promise<void>((resolve) => {
              const unsubscribe = subscribePlaybackRequest(() => {
                if (!isCurrentPlaybackRequest(previous.owner)) {
                  unsubscribe();
                  resolve();
                }
              });
            }),
          ]);
        }
        // 被更新的请求取代时直接放弃原生写入：这段代码已没有 UI 所有权，
        // 写入只会污染新请求刚建立的队列状态。
        if (!isCurrentPlaybackRequest(requestId)) return;
      }

      try {
        // 切歌不 reset：reset 会拆掉 ExoPlayer 音频管线（停 AudioTrack、清缓冲、关 WakeLock），
        // 下一首要从零重建，听感就是「卡一下」。新曲接到队尾 → skip 过去 → 再删旧轨。
        let previousQueueLength = 0;
        try {
          previousQueueLength = (await TrackPlayer.getQueue()).length;
        } catch {
          previousQueueLength = 0;
        }
        if (!isCurrentPlaybackRequest(requestId)) return;

        // 双轨入队：真实曲目 + 静音占位（文件已扩到 15s，仅作后台保活窗口）。
        // 曲末队列见底会停播，Android 随即失去维持进程的理由；静音尾轨让前台服务继续存活。
        const nextTracks = [
          {
            id: `${song.source}-${song.id}`,
            url,
            title: song.name,
            artist: song.singer || "未知歌手",
            album: song.albumName || "未知专辑",
            artwork: song.picUrl || song.img || undefined,
            duration: song.interval,
            headers: headers ?? undefined,
          },
          {
            id: SILENCE_GAP_TRACK_ID,
            url: SILENCE_GAP_TRACK_URL,
            title: song.name,
            artist: song.singer || "未知歌手",
            album: song.albumName || "未知专辑",
            artwork: song.picUrl || song.img || undefined,
            duration: 0,
          },
        ];
        await TrackPlayer.add(nextTracks);
        if (!isCurrentPlaybackRequest(requestId)) return;

        resetListeningSession();
        const newSongIndex = previousQueueLength;
        try {
          await TrackPlayer.skip(newSongIndex, startPosition && startPosition > 0 ? startPosition : 0);
        } catch {
          // 空队列首次入队时 skip 可能多余，继续 play 即可
        }
        if (!isCurrentPlaybackRequest(requestId)) return;

        // 先出声再清旧轨：remove 会再触发一次轨道切换事件，不必挡在 play() 前面。
        if (previousQueueLength > 0) {
          const staleIndexes = Array.from({ length: previousQueueLength }, (_, i) => i);
          await TrackPlayer.remove(staleIndexes).catch(() => undefined);
        }
      } finally {
        // 只放行自己的屏障：全局槽位可能已被同代次的另一个 play 换成它的屏障，
        // 释放别人的 done 会让后续等待者提前穿过仍在进行的原生写入。
        ownWriteBarrier?.release();
        if (nativePlayWriteBarrier === ownWriteBarrier) nativePlayWriteBarrier = null;
      }

      if (!isCurrentPlaybackRequest(requestId)) return;



      const { playbackRate, volume, externalDuckVolume } = get();

      const nextPlaybackRate = clampPlaybackRate(playbackRate);
      await TrackPlayer.setRate(nextPlaybackRate);
      if (!isCurrentPlaybackRequest(requestId)) return;
      // 无淡入淡出：入原生前直接落到目标音量。外部音频压低（duck）期间以压低音量为上限，
      // 避免 duck 中自动切歌把音量拉回满格、盖住导航播报等外部音频。
      const targetVolume = externalDuckVolume != null ? Math.min(volume, externalDuckVolume) : volume;
      await TrackPlayer.setVolume(targetVolume);
      if (!isCurrentPlaybackRequest(requestId)) return;
      await TrackPlayer.play();

      if (!isCurrentPlaybackRequest(requestId)) return;

      set({
        currentSong: song,
        localMedia: null,
        currentUrl: url,
        isPlaying: true,
        loading: false,
        playbackRate: nextPlaybackRate,
        position: startPosition && startPosition > 0 ? startPosition : 0,
        duration: song.interval || 0,
      });
      startListeningSession(song, get().position, nextPlaybackRate);
      // 新播放会话重新允许试听检测（用户手动重试时再次拦截，防缓存命中后漏网）
      previewRejectedKeys.clear();

    } catch (error) {
      // 已取消请求的失败没有当前 UI 所有权，不得覆盖新播放或触发旧请求重试。
      if (!isCurrentPlaybackRequest(requestId)) return;
      const message = error instanceof Error ? error.message : "播放失败";
      set({
        error: message,
      });
      throw error;
    } finally {
      // loading 的兜底出口：竞态令牌提前 return、异常、正常完成
      // 都会走到这里。只有本次仍是最新请求时才落回 false —— 已被新请求接管时
      // loading 归它管，这里照写会抹掉新请求刚点亮的加载态；反之若完全不写，设过
      // loading:true 后走提前 return 的路径会把 UI 永久钉在加载中（转圈不停、按钮点不动）。
      // 成功路径已连同 currentSong 原子置过 false，故先读一下避开多余的 set 广播。
      if (isCurrentPlaybackRequest(requestId) && get().loading) {
        set({ loading: false });
      }
    }
    })();

    const entry = { requestKey, requestId, promise: request };
    nativePlayRequests.add(entry);

    // 按任务实例删除，不会误删同 key 的新尝试。
    const clearInflightRequest = () => { nativePlayRequests.delete(entry); };

    void request.then(clearInflightRequest, clearInflightRequest);

    return request;
  },

  pause: async () => {
    const requestId = cancelTransportPlayback();
    if (isPlayerSetup) await TrackPlayer.pause();
    if (!isCurrentPlaybackRequest(requestId)) return;
    get().syncPlayerState(State.Paused);
  },

  silenceCurrentTrack: async () => {
    // 播放器都没 setup（首次播放 / 快照恢复前）时没有可压的声音，也不该在这里建管线。
    if (!isPlayerSetup) return;
    // 已经不在出声（暂停 / 首播前）就不用多打一次原生调用。
    if (!get().isPlaying) return;
    try {
      // 只改原生音量，不动 volume 状态：下一首起播时 play() 会按 volume 重新落音量。
      await TrackPlayer.setVolume(0);
    } catch {
      // 静音失败不影响切歌主流程（下一首起播仍会设置目标音量）
    }
  },

  resumeTransport: async () => {
    const requestId = cancelTransportPlayback();
    const { currentSong, currentUrl, currentIndex, queue, position } = get();
    if (currentSong && (!isPlayerSetup || !currentUrl)) {
      // 取消不能撤回已送入原生的 add/skip；先排空它们再重建本曲，避免交错提交。
      await Promise.all(Array.from(nativePlayRequests, entry => entry.promise));
      if (!isCurrentPlaybackRequest(requestId)) return null;
      const queuedSong = queue[currentIndex];
      const sameSlot = queuedSong?.source === currentSong.source && String(queuedSong.id) === String(currentSong.id);
      return {
        requestId,
        song: currentSong,
        queueIndex: sameSlot ? currentIndex : null,
        startPosition: position > 0 ? position : undefined,
      };
    }
    if (!isPlayerSetup) return null;
    if (get().onSilenceGap) {
      // 定时停在占位轨时复用真实曲目的 seek 映射，从头续播已听完的当前曲。
      await get().seekTo(0);
      if (!isCurrentPlaybackRequest(requestId)) return null;
    }
    await TrackPlayer.play();
    if (!isCurrentPlaybackRequest(requestId)) return null;
    // IDLE/ENDED 的 play 可能是 no-op，回读原生状态，不能伪造播放成功。
    const state = await TrackPlayer.getState();
    if (!isCurrentPlaybackRequest(requestId)) return null;
    get().syncPlayerState(state);
    return null;
  },

  stop: async () => {
    const requestId = cancelTransportPlayback();
    resetListeningSession();
    if (isPlayerSetup) {
      // stop 不保证清除 ExoPlayer 的 playWhenReady，先明确关闭唯一播放意图。
      await TrackPlayer.setPlayWhenReady(false);
      if (!isCurrentPlaybackRequest(requestId)) return;
      await TrackPlayer.stop();
    }
    if (!isCurrentPlaybackRequest(requestId)) return;
    get().syncPlayerState(State.Stopped);
    set({ position: 0 });
  },

  seekTo: async (position: number) => {
    // 拖动进度可能传入非有限值（见 ProgressBar），入原生前兜底。
    if (!Number.isFinite(position)) return;
    notePlaybackSeek();
    const requestId = getCurrentPlaybackRequestId();
    if (!isPlayerSetup) {
      set({ position });
      return;
    }
    const previous = get();
    onPlaybackProgress(previous.position, previous.isPlaying, previous.playbackRate);
    seekListeningSession(position, previous.isPlaying, previous.playbackRate);
    try {
      if (previous.onSilenceGap) {
        // 曲末 2s 静音间隙内的 seek：原生活动轨是占位轨，直接 seekTo 会被按
        // 占位轨时长按比例理解，表现"点了没反应"。映射回真实曲目（index 0）再 seek。
        await TrackPlayer.skip(0);
        if (!isCurrentPlaybackRequest(requestId)) return;
      }
      await TrackPlayer.seekTo(position);
      if (!isCurrentPlaybackRequest(requestId)) return;
    } catch (error) {
      if (!isCurrentPlaybackRequest(requestId)) return;
      seekListeningSession(previous.position, previous.isPlaying, previous.playbackRate);
      set({ error: error instanceof Error ? error.message : '跳转播放位置失败' });
      throw error;
    }
    set({ position });
    if (previous.onSilenceGap) {
      set({ onSilenceGap: false });
      // 曲末已结束旧收听会话，重新定位后创建新会话并保留当前暂停状态。
      if (previous.currentSong) {
        startListeningSession(previous.currentSong, position, get().playbackRate);
        seekListeningSession(position, get().isPlaying, get().playbackRate);
      }
    }
    void syncLyricOverlayPlaybackClock().catch((error) => logger.warn("悬浮歌词进度同步失败", error));
  },

  setPlaybackRate: async (rate: number) => {
    const nextRate = clampPlaybackRate(rate);
    const previous = get();
    onPlaybackProgress(previous.position, previous.isPlaying, previous.playbackRate);
    set({ playbackRate: nextRate });
    try {
      await syncPlaybackParameters(nextRate);
    } catch (error) {
      set({ playbackRate: previous.playbackRate, error: error instanceof Error ? error.message : '修改播放速度失败' });
      throw error;
    }
    seekListeningSession(get().position, get().isPlaying, nextRate);
    if (isLyricOverlaySupported()) {
      void setLyricOverlayClockRate(nextRate).catch(() => {});
    }
  },

  flushListeningStats: async () => {
    const state = get();
    if (!state.onSilenceGap) onPlaybackProgress(state.position, state.isPlaying, state.playbackRate);
    await flushListeningSession();
  },

  setVolume: async (volume: number) => {

    const next = getNextVolumeState(get(), volume);

    // 未 setup 时仅记录音量，下次 play() 会通过 setVolume 应用。

    if (isPlayerSetup) {

      try {

        await TrackPlayer.setVolume(next.volume);

      } catch { /* 原生 setVolume 失败：下次 play 会重新应用 */ }

    }

    set(next);

    persistVolume(next.volume);

  },



  toggleMute: async () => {

    const next = getNextMuteState(get());

    if (isPlayerSetup) {

      try {

        await TrackPlayer.setVolume(next.volume);

      } catch { /* 原生 setVolume 失败：下次 play 会重新应用 */ }

    }

    set(next);

    persistVolume(next.volume);

  },

  // 睡眠定时器
  startSleepTimer: (minutes: number) => {
    const m = parseSleepTimerInput(minutes, "minutes");
    if (m === null) throw new RangeError("请输入有效的分钟数");
    clearSleepTimerTimeout();
    ensureSleepTimerAppStateListener();
    sleepTimerRemainingMs = m * 60_000;
    sleepTimerLastReconcileAt = Date.now();
    set({
      sleepTimerMinutes: m,
      sleepTimerActive: true,
      sleepTimerSongCount: 0,
      sleepTimerSongActive: false,
    });
    scheduleSleepTimerTimeout();
  },

  startSongSleepTimer: (songCount: number) => {
    const normalizedCount = normalizeSongSleepTimerCount(songCount);
    clearSleepTimerTimeout();
    resetSleepTimerAccounting();
    set({
      sleepTimerMinutes: null,
      sleepTimerActive: false,
      sleepTimerSongCount: normalizedCount,
      sleepTimerSongActive: true,
    });
  },

  cancelSleepTimer: () => {
    clearSleepTimerTimeout();
    resetSleepTimerAccounting();
    set({
      sleepTimerMinutes: null,
      sleepTimerActive: false,
      sleepTimerSongCount: 0,
      sleepTimerSongActive: false,
    });
  },

  // 队列控制
  setQueue: (songs: MusicInfo[], startIndex = 0) => {
    set({
      // 每次重建都拥有新数组，复用输入数组也会使旧拖拽基线失效。
      queue: [...songs],
      currentIndex: startIndex,
      shuffleHistory: [],
      playedIndices: [],
      pinnedNextSong: null,
      playbackContext: { type: "queue" },
    });
  },

  addToQueue: (song: MusicInfo) => {
    set((state) => ({
      ...insertSongAtQueueEnd({ queue: state.queue, currentIndex: state.currentIndex, song }),
      playbackContext: { type: "queue" },
    }));
  },

  playNextInQueue: (song: MusicInfo) => {
    const before = get();
    const shouldStartNow = before.queue.length === 0 || before.currentIndex < 0;
    // 立即插入主队列当前曲之后（对齐桌面端）：队列面板当场可见。此前只写独立的
    // 「稍后播放」暂存区，队列里看不到任何东西，直到播到它才突然冒出来。
    set((state) => {
      const inserted = insertSongToPlayNext({ queue: state.queue, currentIndex: state.currentIndex, song });
      // 插入点之后的索引整体 +1：否则随机历史与已播集合会指向错位的歌。
      const grew = inserted.queue.length === state.queue.length + 1;
      // 无当前曲时插到队首，插入点是 0；有当前曲时插在其后。
      const insertPoint = before.currentIndex < 0 ? 0 : inserted.currentIndex + 1;
      return {
        queue: inserted.queue,
        currentIndex: inserted.currentIndex,
        shuffleHistory: shiftQueueIndicesAfterInsert(state.shuffleHistory, insertPoint, grew),
        playedIndices: shiftQueueIndicesAfterInsert(state.playedIndices, insertPoint, grew),
        pinnedNextSong: shouldStartNow ? null : song,
      };
    });
    return shouldStartNow;
  },

  reorderQueue: (expectedQueue, from, to) => {
    const result = reorderQueueState(get(), expectedQueue, from, to);
    // 只改队列索引元数据，不调用 play/setQueue，不触碰原生队列、进度或临时插播区。
    if (result.status === "reordered") set(result.patch);
    return result.status;
  },

  removeFromQueue: (index: number) => {
    set((state) => {
      const newQueue = state.queue.filter((_, i) => i !== index);
      let newIndex = state.currentIndex;
      if (index < state.currentIndex) {
        newIndex--;
      } else if (index === state.currentIndex) {
        newIndex = Math.min(newIndex, newQueue.length - 1);
      }
      const nextShuffleHistory = state.shuffleHistory
        .filter((historyIndex) => historyIndex !== index)
        .map((historyIndex) => (historyIndex > index ? historyIndex - 1 : historyIndex));
      const nextPlayedIndices = state.playedIndices
        .filter((playedIndex) => playedIndex !== index)
        .map((playedIndex) => (playedIndex > index ? playedIndex - 1 : playedIndex));
      return {
        queue: newQueue,
        currentIndex: newIndex,
        shuffleHistory: nextShuffleHistory,
        playedIndices: nextPlayedIndices,
      };
    });
  },

  insertQueueAt: (index, song) => {
    set((state) => {
      const at = Math.max(0, Math.min(index, state.queue.length));
      const queue = [...state.queue];
      queue.splice(at, 0, song);
      const shift = (value: number) => (value >= at ? value + 1 : value);
      return {
        queue,
        currentIndex: at <= state.currentIndex ? state.currentIndex + 1 : state.currentIndex,
        shuffleHistory: state.shuffleHistory.map(shift),
        playedIndices: state.playedIndices.map(shift),
      };
    });
  },

  clearQueue: async () => {
    const requestId = cancelPendingPlayback();
    const pendingPlays = Array.from(nativePlayRequests, entry => entry.promise);
    const previousClear = nativeQueueClear;
    lastQueuedTrackOwnerKey = null;
    resetListeningSession();
    get().cancelSleepTimer();
    // 同步清 UI；等待原生清理时发起的新请求不应被本次完成后的 set 覆盖。
    set({
      currentSong: null,
      localMedia: null,
      currentUrl: null,
      isPlaying: false,
      loading: false,
      error: null,
      position: 0,
      duration: 0,
      buffered: 0,
      lyrics: [],
      onSilenceGap: false,
      queue: [],
      currentIndex: -1,
      shuffleHistory: [],
      playedIndices: [],
      pinnedNextSong: null,
      playbackContext: { type: "queue" },
    });
    const clearing = (async () => {
      if (previousClear) await previousClear;
      await Promise.all(pendingPlays);
      // 旧 add/skip 全部退出后再清原生队列，避免延迟入队留下可被媒体键恢复的曲目。
      if (isPlayerSetup) await TrackPlayer.reset();
    })();
    nativeQueueClear = clearing;
    try {
      await clearing;
    } catch (error) {
      if (isCurrentPlaybackRequest(requestId)) {
        set({ error: error instanceof Error ? error.message : "清空播放队列失败" });
      }
      throw error;
    } finally {
      if (nativeQueueClear === clearing) nativeQueueClear = null;
    }
  },

  // FM 上下文
  setQueuePlaybackContext: () => {
    set({ playbackContext: { type: "queue" } });
  },

  setPersonalFmContext: ({ currentBatch, currentBatchIndex, buffer = [], hasMore = true }) => {
    set({
      playbackContext: {
        type: "personalFm",
        buffer,
        hasMore,
      },
      // 每次重建都拥有新数组，复用输入数组也会使旧拖拽基线失效。
      queue: [...currentBatch],
      currentIndex: currentBatchIndex,
      shuffleHistory: [],
      playedIndices: [],
    });
  },

  setPersonalFmBatchIndex: (index: number) => {
    set((state) => {
      if (state.playbackContext.type !== "personalFm") {
        return state;
      }

      const maxIndex = Math.max(0, state.queue.length - 1);
      const nextIndex = Math.max(0, Math.min(index, maxIndex));
      return {
        // 指针变了即换新上下文对象：作废在途的后台补拉（版本凭据，见 PersonalFmContext）。
        playbackContext: { ...state.playbackContext },
        currentIndex: nextIndex,
      };
    });
  },

  appendPersonalFmBuffer: (songs: MusicInfo[], hasMore = true) => {
    set((state) => {
      if (state.playbackContext.type !== "personalFm") {
        return state;
      }

      return {
        playbackContext: {
          ...state.playbackContext,
          buffer: [...state.playbackContext.buffer, ...songs],
          hasMore,
        },
      };
    });
  },

  shiftPersonalFmBuffer: () => {
    const state = get();
    if (state.playbackContext.type !== "personalFm") {
      return null;
    }

    const [nextSong, ...rest] = state.playbackContext.buffer;
    if (!nextSong) {
      return null;
    }

    set({
      playbackContext: {
        ...state.playbackContext,
        buffer: rest,
      },
    });

    return nextSong;
  },

  markCurrentPersonalFmSongSkipped: () => {
    const state = get();
    const context = state.playbackContext;
    if (context.type !== "personalFm") {
      return;
    }

    const nextBatch = state.queue.filter((_, index) => index !== state.currentIndex);
    const nextIndex = Math.max(0, Math.min(state.currentIndex, nextBatch.length - 1));

    set({
      playbackContext: { ...context },
      queue: nextBatch,
      currentIndex: nextIndex,
    });
  },

  // 播放模式
  setPlayMode: async (mode: PlayMode) => {
    // 切换播放模式（尤其进/出 shuffle）视为开新一轮，清空本轮去重记录。
    set({ playMode: mode, playedIndices: [] });

    // 原生 RepeatMode 固定为 Off：列表循环/单曲循环/随机/顺序全部由 JS 驱动
    // （PlaybackQueueEnded → playNext / 单曲重置），避免原生自动循环/切歌造成
    // currentIndex、歌词、进度等 JS 状态不同步（原生只播单曲，
    // 切歌一律由 JS 调度）。未 setup（如快照恢复后未播放）或原生异常时兜底，仅保留 UI 状态。
    try {
      await TrackPlayer.setRepeatMode(RepeatMode.Off);
    } catch { /* 未 setup 或原生异常：仅保留 UI 模式状态 */ }
  },

  togglePlayMode: async () => {
    const { playMode } = get();
    await get().setPlayMode(getNextMobilePlayMode(playMode));
  },

  // 状态更新
  updateProgress: (position: number, duration: number, buffered?: number) => {
    if (!get().currentUrl) return;
    set({ position, duration, buffered: buffered ?? get().buffered });
    onPlaybackProgress(position, get().isPlaying, get().playbackRate);
  },

  setLyrics: (lyrics: Array<{ time: number; text: string; tr?: string; roma?: string }>) => {
    set({ lyrics });
  },

  setLoading: (loading: boolean) => {
    set({ loading });
  },

  setError: (error: string | null) => {
    set({ error });
  },

  notifyPlaybackNotice: (text: string) => {
    const token = ++playbackNoticeToken;
    set({ playbackNotice: text });
    setTimeout(() => {
      if (playbackNoticeToken === token) set({ playbackNotice: null });
    }, PLAYBACK_NOTICE_HOLD_MS);
  },

  syncPlayerState: (state: State) => {
    const isPlaying = Boolean(get().currentUrl) &&
      (state === State.Playing || state === State.Buffering);
    // 原生事件驱动的播放/暂停切换（如音频焦点中断）同样重置结算基准
    if (isPlaying !== get().isPlaying) {
      syncSleepTimerClock();
    }
    set({ isPlaying });
    onPlaybackProgress(get().position, state === State.Playing && isPlaying, get().playbackRate);
    void syncLyricOverlayPlaybackClock(state).catch((error) => logger.warn("悬浮歌词播放状态同步失败", error));
  },
}));

// 监听播放器事件：只做「原生事件 → store 状态」的同步，幂等。
// 需要取链缓存 / 预读的处置（曲末预读、试听兜底）在 src/player/playerListeners.ts；
// 应用入口只调用它的 setupPlayerListeners，由它先注册这里、再注册处置。
let playerStateListenersSetup = false;

export function setupPlayerStateListeners() {
  if (playerStateListenersSetup) return;
  playerStateListenersSetup = true;
  AppState.addEventListener('change', state => {
    if (state !== 'active') {
      void usePlayerStore.getState().flushListeningStats().catch(error => logger.error('后台保存收听统计失败', error));
    }
  });

  const updateProgress = usePlayerStore.getState().updateProgress;

  const syncPlayerState = usePlayerStore.getState().syncPlayerState;

  const setError = usePlayerStore.getState().setError;



  // 恢复上次保存的音量（独立通道 af-player-volume，只存 volume 数值）。
  // 播放快照恢复完成后 currentSong 非空：快照携带 volume+previousVolume+isMuted 完整状态，
  // 此时跳过本通道，避免把静音/历史音量覆盖成单一数值造成状态矛盾。
  // 两个 AsyncStorage 恢复无论谁先完成该约束都成立：先完成会被快照整体覆盖，后完成被跳过。
  loadPersistedVolume().then((saved) => {

    if (saved != null && !usePlayerStore.getState().currentSong) {

      usePlayerStore.setState({ volume: saved });

    }

  }).catch(() => {});

  // 播放进度更新
  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, ({ position, duration, buffered }) => {
    // 睡眠定时器的进度驱动结算：后台 timer 可能被冻结，只要进度事件在流就能到点停播
    maybeReconcileSleepTimer();
    // 静音占位轨期间（曲末 2s 窗口）：position/duration 是占位轨的，
    // 写入会把真实进度污染成 2s 长度。整段忽略。
    if (usePlayerStore.getState().onSilenceGap) return;
    updateProgress(position, duration, buffered);
  });

  // 播放状态变化
  TrackPlayer.addEventListener(Event.PlaybackState, ({ state }) => {
    syncPlayerState(state);
  });

  // 原生活动轨切换：进入/离开曲末静音占位轨时打标，供进度忽略与 seek 映射使用。
  // （切歌主逻辑在 playbackService 的同名监听里，这里只维护 UI 状态标记。）
  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, ({ track, lastTrack, lastPosition }) => {
    const onSilenceGap = track?.id === SILENCE_GAP_TRACK_ID;
    if (onSilenceGap) {
      const state = usePlayerStore.getState();
      // 归属不符 = 上一首遗留的占位轨事件（currentSong 已经换了），整条忽略：
      // 否则标记会被陈旧事件置真，后续进度与听歌统计会被当成「间隙」吞掉。
      if (lastTrack && state.currentSong && lastTrack.id !== `${state.currentSong.source}-${state.currentSong.id}`) return;
      if (typeof lastPosition === 'number') onPlaybackProgress(lastPosition, false, state.playbackRate);
      resetListeningSession();
    }
    if (usePlayerStore.getState().onSilenceGap !== onSilenceGap) {
      usePlayerStore.setState({ onSilenceGap });
    }
  });

  // 这里只同步错误状态；重解析、缓存失效及有限跳过由后台服务唯一处置。
  TrackPlayer.addEventListener(Event.PlaybackError, ({ message }) => {
    if (!shouldAttributePlaybackErrorToCurrentSong()) return;
    setError(message);
  });

}





