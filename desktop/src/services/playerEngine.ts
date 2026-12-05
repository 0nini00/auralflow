import type { MusicInfo } from "@lx/core";
import { isPreviewDuration } from "@lx/core";
import {
  normalizePauseOnExternalPlayback,
  shouldResumeAfterExternalPause,
} from "@/services/mediaInterruptionPolicy";

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "error";

const INTERNAL_PAUSE_GUARD_MS = 500;
const FADE_OUT_MS = 90;
const FADE_IN_MS = 140;

export interface PlayerEngineState {
  currentMusic: MusicInfo | null;
  status: PlayerStatus;
  currentUrl: string | null;
  duration: number;
  currentTime: number;
  /** currentTime 的采样时刻（Date.now()）：跨 WebView 同一时间基准，UI 插值用它做锚点 */
  currentTimeSampledAt: number;
  /** 与媒体位置同次采样的单调时钟，仅供本进程真实收听统计。 */
  currentTimeSampledAtMonotonic: number;
  volume: number;
  playbackRate: number;
  error: string | null;
}

type Unsubscribe = () => void;
type StateListener = (state: PlayerEngineState) => void;
type EndedListener = () => void;
type PreviewListener = (duration: number) => void;

class PlayerEngine {
  private readonly audio = new Audio();
  private loadVersion = 0;
  /** 最近一次开始且尚未结束的 play() 链的编号；null 表示没有链在途。 */
  private pendingPlayChain: number | null = null;
  private playChainSeq = 0;
  private rejectedPlayback: Error | null = null;
  private preloadAudio: HTMLAudioElement | null = null;
  private preloadedUrl: string | null = null;
  private state: PlayerEngineState = {
    currentMusic: null,
    status: "idle",
    currentUrl: null,
    duration: 0,
    currentTime: 0,
    currentTimeSampledAt: Date.now(),
    currentTimeSampledAtMonotonic: performance.now(),
    volume: 0.8,
    playbackRate: 1.0,
    error: null,
  };
  private stateListeners = new Set<StateListener>();
  private endedListeners = new Set<EndedListener>();
  private previewListeners = new Set<PreviewListener>();
  private progressRaf: number | null = null;
  /** 上一次向 store 推进度锚点的时刻：rAF 每帧都推会让所有订阅者 60fps 重渲染。 */
  private lastProgressEmitAt = 0;
  /** rAF 被窗口遮挡 / 全屏 / 合成器繁忙而节流时，用低频 interval 兜底推送真实 currentTime，避免 store 进度与歌词冻结。 */
  private progressInterval: ReturnType<typeof setInterval> | null = null;
  private fadeRaf: number | null = null;
  private fadeResolve: (() => void) | null = null;
  private fadeToken = 0;
  private pauseOnExternalPlayback = true;
  private internalPauseGuardUntil = 0;

  constructor() {
    this.bindAudioEvents(this.audio);
  }

  private bindAudioEvents(audio: HTMLAudioElement): void {
    const on = (event: string, listener: () => void) => {
      audio.addEventListener(event, listener);
    };
    audio.volume = this.state.volume;
    audio.playbackRate = this.state.playbackRate;

    on("loadedmetadata", () => {
      const duration = this.audio.duration || 0;
      this.patchState({ duration });
      // 试听兜底：解析期拿不到长度头的流式响应靠播放器实际时长判定（见 @lx/core stream-integrity）
      const music = this.state.currentMusic;
      if (
        music &&
        isPreviewDuration({ actualDurationSeconds: duration, expectedDurationSeconds: music.interval })
      ) {
        this.previewListeners.forEach((listener) => listener(duration));
      }
    });

    on("timeupdate", () => {
      this.patchState({ currentTime: this.audio.currentTime || 0 });
    });

    on("play", () => {
      if (this.rejectedPlayback) { this.rejectCurrentPlayback(this.rejectedPlayback.message); return; }
      this.startProgressLoop();
      this.patchState({ status: "playing", currentTime: this.audio.currentTime || 0 });
    });

    on("pause", () => {
      const wasPlayingBeforePause = this.state.status === "playing";
      this.stopProgressLoop();
      if (shouldResumeAfterExternalPause({
        pauseOnExternalPlayback: this.pauseOnExternalPlayback,
        wasPlayingBeforePause,
        internalPausePending: this.isInternalPausePending(),
        hasCurrentUrl: Boolean(this.state.currentUrl),
        mediaEnded: this.audio.ended,
      })) {
        this.audio.play().catch((error) => {
          this.patchState({
            status: "paused",
            currentTime: this.audio.currentTime || 0,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      if (this.state.status !== "loading") {
        this.patchState({ status: "paused", currentTime: this.audio.currentTime || 0 });
      }
    });

    on("ended", () => {
      this.stopProgressLoop();
      // 先发布原生确认的末尾位置，统计才能结算最后一次 timeupdate 后的播放。
      this.patchState({ currentTime: this.audio.currentTime || 0 });
      this.patchState({ status: "idle", currentTime: 0 });
      this.endedListeners.forEach((l) => l());
    });

    on("error", () => {
      const error = this.audio.error
        ? `播放失败（code: ${this.audio.error.code}）`
        : "播放失败";
      // 必须显式停循环：src 加载失败发生在 play() 之后时 audio.paused 仍为 false，
      // tick 里的 !paused 守卫拦不住，rAF 会以 60fps 空转并每帧 patchState，
      // 上层每帧写一条日志 + 一次 Tauri IPC，直到用户手动切歌。
      this.stopProgressLoop();
      this.patchState({ status: "error", error, currentTime: this.audio.currentTime || 0 });
    });
  }

  getState(): PlayerEngineState {
    return { ...this.state };
  }

  sampleCurrentTime(): PlayerEngineState {
    this.patchState({ currentTime: this.audio.currentTime || 0 });
    return this.getState();
  }

  subscribe(listener: StateListener): Unsubscribe {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onEnded(listener: EndedListener): Unsubscribe {
    this.endedListeners.add(listener);
    return () => this.endedListeners.delete(listener);
  }

  /** 播放器解析出试听片段时通知（duration 为实际流时长）。 */
  onPreviewDetected(listener: PreviewListener): Unsubscribe {
    this.previewListeners.add(listener);
    return () => this.previewListeners.delete(listener);
  }

  setPauseOnExternalPlayback(value: unknown): void {
    this.pauseOnExternalPlayback = normalizePauseOnExternalPlayback(value);
  }

  /** 曲库资料变化只更新元信息，不能重新启动歌曲或重置进度。 */
  updateCurrentMusic(music: MusicInfo): void {
    const current = this.state.currentMusic;
    if (!current || current.id !== music.id || current.source !== music.source) return;
    this.patchState({ currentMusic: music });
  }

  async load(music: MusicInfo, url: string, assertPlaybackAllowed?: () => void, startAtSeconds?: number): Promise<void> {
    const version = ++this.loadVersion;
    const assertCurrent = () => { if (version !== this.loadVersion) throw new Error("播放加载已被更新的操作取消"); };
    assertPlaybackAllowed?.();
    await this.fadeOut();
    // 淡出会让出执行权；切歌、暂停或停止后不能再提交旧加载。
    assertCurrent();
    assertPlaybackAllowed?.();
    this.audio.volume = this.state.volume;
    this.rejectedPlayback = null;
    this.patchState({
      currentMusic: music,
      currentUrl: url,
      status: "loading",
      duration: 0,
      currentTime: 0,
      error: null,
    });

    this.markInternalPause();
    this.audio.src = url;
    this.audio.load();
    // 恢复上次播放位置：此刻还没有 metadata，赋 currentTime 会被浏览器记成「默认起播位置」，
    // 元数据到位后自动落到该处；顺手把状态推给 UI，进度条不必等 metadata 才正确。
    if (typeof startAtSeconds === "number" && startAtSeconds > 0) {
      this.audio.currentTime = startAtSeconds;
      this.patchState({ currentTime: startAtSeconds });
    }
    // load() 会重置播放速率，必须在装载后恢复用户设置。
    this.audio.playbackRate = this.state.playbackRate;
  }

  async play(music: MusicInfo, url: string, assertPlaybackAllowed?: () => void, startAtSeconds?: number): Promise<void> {
    const version = this.loadVersion + 1;
    const chain = ++this.playChainSeq;
    this.pendingPlayChain = chain;
    try {
      try {
        await this.load(music, url, assertPlaybackAllowed, startAtSeconds);
        if (version !== this.loadVersion) throw new Error("播放加载已被更新的操作取消");
        assertPlaybackAllowed?.();
        await this.audio.play();
        if (this.rejectedPlayback) throw this.rejectedPlayback;
      } catch (error) {
        if (version === this.loadVersion) {
          this.cancelFade();
          this.audio.volume = this.state.volume;
        }
        throw error;
      }
      if (version === this.loadVersion) void this.fadeIn();
    } finally {
      // 只清自己的标记：被取消的旧链可能晚于新链结束，不能把新链的「在途」抹掉。
      if (this.pendingPlayChain === chain) this.pendingPlayChain = null;
    }
  }

  /**
   * 作废尚未出声的播放链（load 之后、audio.play() 兑现之前的 play() 调用）。
   *
   * 新播放请求开始时调用：旧请求的链若还挂着，迟到的 audio.play() 会让旧歌在新歌
   * 解析期间突然出声，而界面已是新歌 loading。由**新请求**在接管时作废，而不是旧请求
   * 事后去停引擎——后者分不清「被新请求取代」和「被用户暂停」，会把暂停变成停止。
   *
   * 已在播的音频不受影响：保持出声，直到新请求解析完成后由它自己的 load 淡出。
   */
  cancelPendingPlay(): void {
    if (this.pendingPlayChain === null) return;
    this.pendingPlayChain = null;
    // load 之后的版本检查全部作废；fadeOut / fadeIn 立即结束。
    this.loadVersion += 1;
    this.cancelFade();
    this.audio.volume = this.state.volume;
    // 链已进入「已装载、audio.play() 挂起」阶段：必须 pause 让挂起的 play 以
    // AbortError 结束，否则它随后会兑现并出声。淡出阶段（状态仍是 playing）不能
    // pause，否则会把还在播的旧歌掐掉。
    if (this.state.status === "loading") {
      this.markInternalPause();
      this.audio.pause();
    }
  }

  /** 元数据证明流是试听时，走与原生网络/解码失败一致的恢复入口。 */
  rejectCurrentPlayback(message: string): void {
    this.rejectedPlayback = new Error(message);
    this.markInternalPause();
    this.audio.pause();
    this.patchState({ status: 'error', error: message });
  }

  pause(): void {
    this.loadVersion += 1;
    this.cancelFade();
    this.audio.volume = this.state.volume;
    this.markInternalPause();
    this.audio.pause();
  }

  resume(): void {
    this.audio.play().catch((e) => {
      this.patchState({
        status: "error",
        error: e instanceof Error ? e.message : String(e),
      });
    });
  }

  /** 暂停并把进度归零，但保留 currentMusic / currentUrl，便于 UI 继续显示"刚刚那首"。 */
  pauseAtEnd(): void {
    this.stopProgressLoop();
    this.cancelFade();
    this.markInternalPause();
    this.audio.pause();
    this.audio.volume = this.state.volume;
    this.audio.currentTime = 0;
    this.patchState({
      status: "paused",
      currentTime: 0,
    });
  }

  stop(): void {
    this.loadVersion += 1;
    this.stopProgressLoop();
    this.cancelFade();
    this.markInternalPause();
    this.audio.pause();
    this.audio.volume = this.state.volume;
    this.audio.src = "";
    this.audio.load();
    this.patchState({
      status: "idle",
      currentMusic: null,
      currentUrl: null,
      duration: 0,
      currentTime: 0,
      error: null,
    });
  }

  seek(seconds: number): void {
    const duration = this.state.duration;
    if (!Number.isFinite(duration)) return;
    // duration 未知（0）时钳制恒为 0：写 currentTime 会把正在解析的曲目静默跳到开头，
    // 必须忽略而不是成功返回。
    if (duration <= 0) return;
    const clamped = Math.max(0, Math.min(seconds, duration));
    this.audio.currentTime = clamped;
    this.patchState({ currentTime: clamped });
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(volume, 1));
    this.cancelFade();
    this.audio.volume = clamped;
    this.patchState({ volume: clamped });
  }

  /** 切歌前做短淡出，避免爆音和瞬时音量跳变。 */
  private async fadeOut(): Promise<void> {
    if (this.audio.paused || this.state.status !== "playing") return;
    await this.fadeAudioVolume(0, FADE_OUT_MS);
  }

  /** 新歌起播后淡入。 */
  private fadeIn(): void {
    this.audio.volume = 0;
    void this.fadeAudioVolume(this.state.volume, FADE_IN_MS);
  }

  private fadeAudioVolume(targetVolume: number, durationMs: number): Promise<void> {
    this.cancelFade();
    const fromVolume = this.audio.volume;
    const toVolume = Math.max(0, Math.min(targetVolume, 1));
    const token = this.fadeToken;
    const startedAt = performance.now();

    if (durationMs <= 0 || fromVolume === toVolume) {
      this.audio.volume = toVolume;
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this.fadeResolve = resolve;
      const tick = (now: number) => {
        if (token !== this.fadeToken) {
          resolve();
          return;
        }

        const progress = Math.min(1, (now - startedAt) / durationMs);
        const eased = 0.5 - Math.cos(progress * Math.PI) / 2;
        this.audio.volume = fromVolume + (toVolume - fromVolume) * eased;

        if (progress < 1) {
          this.fadeRaf = requestAnimationFrame(tick);
          return;
        }

        this.fadeRaf = null;
        this.fadeResolve = null;
        resolve();
      };

      this.fadeRaf = requestAnimationFrame(tick);
    });
  }

  private cancelFade(): void {
    this.fadeToken += 1;
    if (this.fadeRaf != null) {
      cancelAnimationFrame(this.fadeRaf);
      this.fadeRaf = null;
    }
    if (this.fadeResolve) {
      const resolve = this.fadeResolve;
      this.fadeResolve = null;
      resolve();
    }
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(rate, 3.0));
    this.audio.playbackRate = clamped;
    this.patchState({ playbackRate: clamped, currentTime: this.audio.currentTime || 0 });
  }

  /** 预加载下一首 URL，让浏览器提前缓存，切换时更快起播。 */
  preload(url: string): void {
    if (!url || url === this.preloadedUrl) return;
    if (!this.preloadAudio) {
      this.preloadAudio = new Audio();
      this.preloadAudio.preload = "auto";
      this.preloadAudio.muted = true;
    }
    this.preloadedUrl = url;
    this.preloadAudio.src = url;
    this.preloadAudio.load();
  }

  private startProgressLoop(): void {
    if (this.progressRaf != null) return;

    const tick = () => {
      // 锚点 4 次/秒就够：UI 用 progress + progressSampledAt 的插值时钟自行外推；
      // 播放/暂停、seek、切歌、ended 仍由各自的 patchState 立即刷新。
      const now = performance.now();
      if (now - this.lastProgressEmitAt >= 250) {
        this.lastProgressEmitAt = now;
        this.patchState({ currentTime: this.audio.currentTime || 0 });
      }
      if (!this.audio.paused && !this.audio.ended) {
        this.progressRaf = requestAnimationFrame(tick);
      } else {
        this.progressRaf = null;
        this.stopProgressFallbackInterval();
      }
    };

    this.progressRaf = requestAnimationFrame(tick);
    this.startProgressFallbackInterval();
  }

  /**
   * 兜底进度推送：rAF 正常时几乎不触发（阈值 0.15s），仅在 rAF 被节流
   * （窗口遮挡 / 原生全屏 / 沉浸页重合成）导致 currentTime 落后时校正 store。
   */
  private startProgressFallbackInterval(): void {
    if (this.progressInterval != null) return;
    this.progressInterval = setInterval(() => {
      if (this.audio.paused || this.audio.ended) return;
      const current = this.audio.currentTime || 0;
      // 阈值要高于锚点推送间隔（250ms）对应的正常滞后，否则会变成重复推送
      if (Math.abs(current - this.state.currentTime) > 0.45) {
        this.patchState({ currentTime: current });
      }
    }, 500);
  }

  private stopProgressFallbackInterval(): void {
    if (this.progressInterval == null) return;
    clearInterval(this.progressInterval);
    this.progressInterval = null;
  }

  private stopProgressLoop(): void {
    if (this.progressRaf != null) {
      cancelAnimationFrame(this.progressRaf);
      this.progressRaf = null;
    }
    this.stopProgressFallbackInterval();
  }

  private markInternalPause(): void {
    this.internalPauseGuardUntil = Date.now() + INTERNAL_PAUSE_GUARD_MS;
  }

  private isInternalPausePending(): boolean {
    return Date.now() <= this.internalPauseGuardUntil;
  }

  private patchState(patch: Partial<PlayerEngineState>): void {
    // 采样时刻与 currentTime 同帧写入，供 UI 层按真实采样时间外推
    if (patch.currentTime !== undefined) {
      patch = { ...patch, currentTimeSampledAt: Date.now(), currentTimeSampledAtMonotonic: performance.now() };
    }
    this.state = { ...this.state, ...patch };
    this.stateListeners.forEach((l) => l(this.getState()));
  }
}

export const playerEngine = new PlayerEngine();
