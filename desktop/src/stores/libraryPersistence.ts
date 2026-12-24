/**
 * Library 持久化 helper（B-mid）
 *
 * 用于把 zustand store 的数据从浏览器 localStorage 迁到 Rust 侧的
 * AppData/library/<namespace>.json。
 *
 * 用法：以 `createLibraryStore` 创建 store，再调用 `attachLibraryPersistence(useStore, {...})`，
 *  - 启动时一次性读 Rust 侧数据 + 检测 localStorage 旧数据并迁移。
 *  - 每次 setState 后 debounce 写盘。
 */

import { libraryLoad, librarySave, type LibraryNamespace } from "@lx/tauri-bridge";
import { create, type StateCreator, type StoreApi, type UseBoundStore } from "zustand";

interface StartupMutations {
  begin: () => void;
  commit: (partial: object) => boolean;
  discard: () => void;
}

const startupMutations = new WeakMap<object, StartupMutations>();

/** 保留更新操作的语义，读盘后在完整基线上按顺序重放，而不是合并过时快照。 */
function trackStartupMutations<T extends object>(api: StoreApi<T>): StoreApi<T>['setState'] {
  const set = api.setState;
  let baseline: T | null = null;
  let updates: Array<(state: T) => T> = [];
  const trackedSet = ((partial: T | Partial<T> | ((state: T) => T | Partial<T>), replace?: boolean) => {
    if (baseline !== null) {
      updates.push((state) => {
        const value = typeof partial === 'function' ? partial(state) : partial;
        return replace ? value as T : Object.assign({}, state, value);
      });
    }
    if (replace) set(partial as T | ((state: T) => T), true);
    else set(partial, false);
  }) as StoreApi<T>['setState'];
  startupMutations.set(trackedSet, {
    begin() { baseline = api.getState(); },
    commit(partial) {
      const changed = updates.length > 0;
      const restored = Object.assign({}, baseline ?? api.getState(), partial);
      const committed = updates.reduce((state, update) => update(state), restored);
      baseline = null;
      updates = [];
      set(committed, true);
      return changed;
    },
    discard() { baseline = null; updates = []; },
  });
  api.setState = trackedSet;
  return trackedSet;
}

/** 持久化 store 的内部 set 和外部 setState 必须经过同一个初始化提交边界。 */
export function createLibraryStore<T extends object>(): (initializer: StateCreator<T>) => UseBoundStore<StoreApi<T>>;
export function createLibraryStore<T extends object>(initializer: StateCreator<T>): UseBoundStore<StoreApi<T>>;
export function createLibraryStore<T extends object>(initializer?: StateCreator<T>) {
  if (!initializer) return (creator: StateCreator<T>) => createLibraryStore(creator);
  return create<T>((_set, get, api) => initializer(trackStartupMutations(api), get, api));
}

interface AttachOptions<T, S> {
  namespace: LibraryNamespace;
  /** 从 store state 抽取要持久化的子集 */
  pick: (state: T) => S;
  /** 忽略不影响持久化数据的瞬态变化，例如加载状态。 */
  shouldPersist?: (state: T, previous: T) => boolean;
  /** 将盘上的 S 合并回 store state */
  apply: (slice: S, set: (partial: Partial<T>) => void) => void;
  /** 旧 localStorage key —— 用于一次性迁移；可选 */
  legacyLocalStorageKey?: string;
  /** 从 localStorage 读到的 JSON 中抽取要保存的 slice；默认假设结构是 zustand-persist 的 { state, version } */
  extractLegacy?: (parsed: unknown) => S | null;
  /** debounce 写盘毫秒数；默认 300 */
  debounceMs?: number;
}

const DEFAULT_DEBOUNCE = 300;

/** 默认从 zustand-persist 格式 {state, version} 中提取 state */
function defaultExtractLegacy<S>(parsed: unknown): S | null {
  if (parsed && typeof parsed === "object" && "state" in (parsed as object)) {
    return (parsed as { state: S }).state ?? null;
  }
  return (parsed as S) ?? null;
}

export interface LibraryPersistenceController {
  /** 启动后等候首次加载完成；UI 可在 hydrate 后再渲染 */
  ready: Promise<void>;
  /** ready 表示加载结束；失败时不可用空状态继续写盘。 */
  readonly loadError: Error | null;
  /** 已提交或等待中的持久化更新是否仍有未落盘内容。 */
  readonly hasPendingWrites: boolean;
  /** 立刻写盘，跳过 debounce */
  flush: () => Promise<void>;
}

/**
 * 已挂载的持久化控制器注册表。
 *
 * 写盘是 debounce 的：进程被直接结束（托盘退出 → `app.exit(0)`）时，最后一次
 * 修改还躺在定时器里，会静默丢失。退出/隐藏前用 `flushLibraryPersistence()`
 * 把所有 store 的待写内容一把落盘。
 */
const persistenceControllers = new Set<LibraryPersistenceController>();
const beforeFlushHooks = new Set<() => void | Promise<void>>();

/** 分桶存储与普通命名空间共用退出屏障，不能绕过可靠落盘。 */
export function registerLibraryPersistence(controller: LibraryPersistenceController): void {
  persistenceControllers.add(controller);
}

export function registerLibraryFlushHook(hook: () => void | Promise<void>): () => void {
  beforeFlushHooks.add(hook);
  return () => { beforeFlushHooks.delete(hook); };
}

/** 等待所有写盘结束；任一失败必须阻止退出方误报保存成功。 */
export async function flushLibraryPersistence(): Promise<void> {
  await Promise.all([...beforeFlushHooks].map((hook) => hook()));
  do {
    const results = await Promise.allSettled(
      [...persistenceControllers].map((controller) => controller.flush()),
    );
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length) {
      throw new Error(failures.map(({ reason }) => reason instanceof Error ? reason.message : String(reason)).join('\n'));
    }
    // 其它 store 写盘期间，已经完成的命名空间仍可能收到修改；退出必须等全部排空。
  } while ([...persistenceControllers].some((controller) => controller.hasPendingWrites));
}

/** 读盘失败（磁盘上已有数据但读不出来）的命名空间。 */
const degradedNamespaces = new Set<LibraryNamespace>();
const degradedListeners = new Set<() => void>();
/** 快照必须保持引用稳定，否则 useSyncExternalStore 会无限重渲染。 */
let degradedSnapshot: LibraryNamespace[] = [];

/** 命名空间的中文名，供 UI 提示使用。 */
export const LIBRARY_NAMESPACE_LABELS: Record<LibraryNamespace, string> = {
  favorites: "我喜欢的音乐",
  playlists: "本地歌单",
  library: "本地曲库",
  customSources: "自定义音源",
  recent: "最近播放",
  cache: "缓存",
  dailyRecommend: "每日推荐",
  playback: "播放会话",
  cloudDrive: "音乐云盘缓存",
  audioIndex: "本地音频索引",
  listeningStats: "真实收听统计",
  webdavCloudRefs: "WebDAV 云端歌单引用",
  webdavBackup: "WebDAV 同步备份",
};

/** 当前因读盘失败而停用写盘的命名空间（引用稳定，可直接给 useSyncExternalStore）。 */
export function getDegradedLibraryNamespaces(): LibraryNamespace[] {
  return degradedSnapshot;
}

export function subscribeDegradedLibraryNamespaces(listener: () => void): () => void {
  degradedListeners.add(listener);
  return () => {
    degradedListeners.delete(listener);
  };
}

export function markNamespaceDegraded(namespace: LibraryNamespace): void {
  if (degradedNamespaces.has(namespace)) return;
  degradedNamespaces.add(namespace);
  degradedSnapshot = [...degradedNamespaces];
  for (const listener of degradedListeners) listener();
}

export function attachLibraryPersistence<T extends object, S>(
  store: UseBoundStore<StoreApi<T>> | StoreApi<T>,
  opts: AttachOptions<T, S>,
): LibraryPersistenceController {
  const {
    namespace,
    pick,
    apply,
    legacyLocalStorageKey,
    extractLegacy = defaultExtractLegacy,
    debounceMs = DEFAULT_DEBOUNCE,
  } = opts;

  const api: StoreApi<T> = store;
  const mutationBoundary = startupMutations.get(api.setState);
  if (!mutationBoundary) throw new Error('持久化 store 必须通过 createLibraryStore 创建，以保留启动期间的修改');
  mutationBoundary.begin();

  let suppressed = false;
  let loaded = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: S | null = null;
  let writing = false;
  /**
   * 磁盘上已有数据但读不出来（损坏/权限）时为 true。
   *
   * 此时内存里是空数据，若继续写盘就会把用户数据整个覆盖掉；
   * 宁可本轮不写，也不能用「读失败后的空状态」落盘。
   */
  let loadError: Error | null = null;
  let resolveReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const writePending = async () => {
    await ready;
    if (loadError) throw loadError;
    if (pending == null) return;
    const snapshot = pending;
    pending = null;
    writing = true;
    try {
      await librarySave(namespace, snapshot as unknown);
    } catch (err) {
      // 必须留痕：用户数据（收藏/歌单/历史）静默不落盘比报错更难排查
      console.error(`[library] 写入 ${namespace} 失败`, err);
      // 不覆盖等待期间产生的新快照；手动重试或退出 flush 可再次提交。
      if (pending == null) pending = snapshot;
      throw err;
    } finally {
      writing = false;
    }
  };

  let writeQueue: Promise<void> = Promise.resolve();
  const writeNow = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    // 按命名空间串行提交；上一调用的错误已被记录/返回，不让失败阻塞新快照。
    const write = writeQueue.catch(() => undefined).then(writePending);
    writeQueue = write;
    return write;
  };

  const schedule = (slice: S) => {
    if (!loaded || loadError) return;
    pending = slice;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      // 定时自动保存没有调用方，错误已由 writeNow 记录；显式 flush 仍向 UI 拒绝。
      void writeNow().catch(() => undefined);
    }, debounceMs);
  };

  // 订阅状态变化
  api.subscribe((state, previous) => {
    if (suppressed || (opts.shouldPersist && !opts.shouldPersist(state, previous))) return;
    schedule(pick(state));
  });

  // 启动加载
  void (async () => {
    try {
      let slice: S | null = (await libraryLoad<S>(namespace)) ?? null;

      // 一次性 localStorage → Rust 迁移
      if (slice == null && legacyLocalStorageKey) {
        const raw = typeof localStorage !== "undefined"
          ? localStorage.getItem(legacyLocalStorageKey)
          : null;
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            const extracted = extractLegacy(parsed);
            if (extracted != null) {
              slice = extracted;
              await librarySave(namespace, extracted as unknown);
              localStorage.removeItem(legacyLocalStorageKey);
            }
          } catch (err) {
            console.error(`[library] 迁移 localStorage(${legacyLocalStorageKey}) 失败`, err);
          }
        }
      }

      let restored: Partial<T> = {};
      if (slice != null) apply(slice, (partial) => { restored = { ...restored, ...partial }; });
      suppressed = true;
      const changed = mutationBoundary.commit(restored);
      suppressed = false;
      loaded = true;
      if (changed) schedule(pick(api.getState()));
    } catch (err) {
      suppressed = false;
      mutationBoundary.discard();
      loadError = err instanceof Error ? err : new Error(String(err));
      markNamespaceDegraded(namespace);
      console.error(
        `[library] 加载 ${namespace} 失败：已停用本命名空间的写盘，避免用空数据覆盖磁盘上的用户数据`,
        err,
      );
    } finally {
      resolveReady();
    }
  })();

  const controller: LibraryPersistenceController = {
    ready,
    get loadError() { return loadError; },
    get hasPendingWrites() { return pending !== null || writing; },
    async flush() {
      do {
        await writeNow();
      } while (pending !== null);
    },
  };
  registerLibraryPersistence(controller);
  return controller;
}
