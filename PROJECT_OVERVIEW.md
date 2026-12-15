---
id: auralflow-architecture
type: architecture-design
status: draft
title: AuralFlow 架构 — 拓扑、模块边界与不变量
parent: auralflow-goal
---

# 项目架构概览

AuralFlow 是基于 TypeScript 与 Rust 构建的双端音乐播放器。桌面端与移动端通过 `@lx/core` 复用平台无关的领域模型与纯逻辑，同时分别维护各自的播放引擎、状态编排、网络适配与系统集成。

> pnpm monorepo · 4 个工作区包 · 双端 1.2.0 · 2026-12-15 校对。版本以各包清单为准，测试数量以对应命令本次输出为准。

## 架构分层

```mermaid
flowchart TB
    subgraph Core["@lx/core（packages/core · TypeScript 源码 · 无构建）"]
        C1[sources/ 源注册与领域模型]
        C2[lyrics/ 解析 · 行定位 · 浮窗时钟]
        C3[playback-quality 质量排序唯一真相源]
        C4[stream-integrity 试听检测]
        C5[webdav-merge 加法合并纯函数]
        C6[outbound-host SSRF 守卫]
        C7[mobile-api 网关 / history/ 等]
    end

    subgraph Desktop["@auralflow/desktop（desktop/）"]
        D1[React 18.3.1 前端<br/>20 条路由 BrowserRouter v6<br/>26 个 Zustand store + 自写 store 工厂]
        D2[playerEngine.ts 494 行<br/>HTMLAudio + rAF + 余弦淡入淡出]
        D3[customSourceRuntime.ts 758 行<br/>new Function 参数遮蔽（非沙箱）+ LRU(8) + HTTP 代理]
        D4[Rust 后端 31 文件<br/>57 IPC 命令]
        D5["@lx/tauri-bridge IPC 桥 类型封装"]
    end

    subgraph Mobile["@auralflow/mobile（apps/mobile/）"]
        M1[React Native 0.86 + React 19.2.3]
        M2[playerStore.ts 1330 行<br/>静音间隙技巧（15s 静音占位轨）]
        M3[playbackService.ts<br/>RNTP 后台 PlaybackActiveTrackChanged]
        M4[21 个持有状态的 Zustand store<br/>NativeStack > BottomTabs]
        M5[Android 原生 Java 与 Kotlin<br/>13 个注册原生模块 + lx_bridge 脚本沙箱]
    end

    Core --> Desktop
    Core --> Mobile
    D5 --> D4
```

## @lx/core 职责清单

| 模块 | 行数 | 职责 |
|---|---|---|
| `sources/registry.ts` | 28 | 音源注册表 |
| `sources/types.ts` | 173 | `MusicSource` / `MusicInfo` / `Lyric` 等领域模型 |
| `sources/tx-meta.ts` | 109 | 腾讯取链元数据（strMediaMid，脚本据此拼 M500/F000 文件名） |
| `sources/cloud.ts` | 193 | 云盘曲目模型与判定（`wyCloud` 曲跳过试听判定：云盘不转码，标称码率估算必然误判） |
| `sources/leaderboard.ts` | 220 | 排行榜模型与榜单曲目归一化 |
| `custom-source/` | 891 | 自定义音源里与宿主无关的部分（6 个模块）：脚本正文 / 版本号 / 远端地址归一化（`remote-script` 61）、头部解析（`script-header` 55）、条目模型（`model` 165）、运行时协议（`runtime-protocol` 200）、远端更新检查（`remote-update` 94）、深度测试编排（`deep-test` 316）；脚本执行宿主仍在两端（`sources/` 下没有同名文件，此前文档写的「两份并存」不存在） |
| `lyrics/parser.ts` | 541 | lrc / enhanced-lrc / yrc / qrc / krc / vtt 6 格式归一化解析 |
| `lyrics/playbackSync.ts` | 276 | `findCurrentLyricLineIndex` 行定位唯一实现（lead 提前量 + 前进滞后带可配，首行前返回 -1）。**桌面 `useLyrics.ts` 与移动端 `playerService.getCurrentLyricIndex` 都已直接 import 本模块**；此前的桌面本地副本已删除，不要再按「超集副本」理解 |
| `lyrics/overlay-clock.ts` | 81 | 悬浮歌词时钟调度：由位置算出当前行与到下一行的毫秒延迟（原生浮窗自走，不依赖 JS 每行推词），并判定前台校准时机 |
| `lyrics/annotations.ts` | 59 | 注音 / 罗马音标注解析（`parseRubyText` / `normalizeRubyLine`） |
| `playback-quality.ts` | 496 | 质量序关系唯一真相源：别名表、阶梯、分轮次表、`raceForBestQuality`（800ms 升级窗）、`raceStaggeredPriority`（交错优先权竞速）、`buildPlaybackCacheQualityOrder`（缓存查询档位口径，必须覆盖写入侧可能落下的全部档位） |
| `playback-budgets.ts` | 69 | 懒切编排的共享预算：`PRIMARY_BUDGET_MS` / `CUSTOM_SOURCE_RESOLVE_BUDGET_MS` / `CUSTOM_SOURCE_SPREAD_MS` / `MAX_INFLIGHT_CUSTOM_SOURCE_REQUESTS` / `withBudget`。**双端都必须 import，不得手抄常量** |
| `playback-candidate.ts` | 27 | 候选评估（探活结果 → verified / uncertain / rejected） |
| `playback-handoff.ts` | 85 | 跨设备播放接续快照的纯函数序列化（不传临时音频 URL / 歌词 / 凭证） |
| `playback-request-scheduler.ts` | 43 | 自定义源取链的调度器（固定期限 + 交错启动） |
| `request-limiter.ts` | 96 | 自定义源取链的并发闸门（租约 + 排队超时 + `abandon()`） |
| `stream-integrity.ts` | 115 | 试听检测（`isPreviewStream` / `isPreviewDuration`） |
| `song-variant.ts` | 259 | 同曲判定与变体排序（跨源匹配、pin 首选置顶、`orderPlaybackCandidates`） |
| `hidden-source.ts` | 262 | 隐藏源（酷我/酷狗）搜索与严格匹配 `matchHiddenCandidates` |
| `webdav-merge.ts` | 211 | 纯函数加法合并，删除不传播 |
| `webdav-sync-error.ts` | 53 | 区分云端较旧、上传冲突和无法确认版本。 |
| `webdav-version.ts` | 见源码 | 读取写入目标快照、生成条件请求头、识别并发冲突和限制自动合并重试次数。 |
| `outbound-host.ts` | 316 | SSRF 守卫，与 Rust 双实现契约（49 条 TSV 用例两侧共读）；自行按 RFC 3986 取 host（不信 RN 的 `URL` polyfill），并归一化到客户端实际连接的形式后再比对黑名单 |
| `mobile-api.ts` | 253 | gdstudio 网关的 URL 构造 / 响应映射 / 码率档位换算的唯一实现，靠注入 `fetchText` 供双端复用（移动端 `musicApi.ts` 与桌面端 `builtinMusicApiModel.ts` 转出本模块，桌面侧没有第二份副本）。**只有单网关**：`BUILTIN_MUSIC_API_BASE` 是硬编码常量，没有多网关竞速；`createRacingBuiltinMusicApiClient` 从未存在过，此前文档写到它「已就绪待接线」是错的，不要再按那条记忆去找 |
| `history/listen-threshold.ts` | 100 | 入历史 / 打点阈值追踪（默认 120s 或 50%；只累计播放中的连续推进，排除 seek 与暂停造成的虚假进度） |
| `history/day-groups.ts` | 121 | 历史按天口径唯一实现：本地日归零、日历加减、今天/昨天标题、分组与月历格子；桌面 `HistoryView` 与移动端 `historyGroupModel` 共用 |
| `history/entries.ts` | 216 | 历史条目模型 `HistoryEntry`、按天去重与保留策略：同日同曲只留一条、365 天窗口 / 4000 条上限 / 按整天裁剪 / 未知时间 200 条；另有 WebDAV 上传窗口（180 天 / 2000 条） |
| `stats/aggregate.ts` | 65 | 只保留结果类型（`ListeningStats` / `ListeningStatsTrack` / `ListeningStatsArtist` / `ListeningStatsDay`）。聚合实现已迁到 `stats/listening-session.ts`；旧的 `aggregateListeningStats` 已删除，不要再按「两套聚合口径」理解 |
| `stats/listening-session.ts` | 259 | 听歌会话聚合实现（按 UTC 月增量持久化 + 差量聚合） |
| `cover-image.ts` | 149 | 缩略图处理 |
| `switch-step-queue.ts` | 57 | 连点合并 |
| `playlist-link.ts` | 39 | 歌单分享链接解析 |
| `release-notes.ts` | 94 | 发布说明清洗（降成纯文本摘要，丢表格 / 分隔线 / 代码块） |
| `github-mirror.ts` | 61 | GitHub 加速镜像地址改写（刻意手写解析而不用 `new URL`，RN 的 polyfill 不完整） |
| `removed-source.ts` | 57 | 已下线来源的历史条目清理（`isRemovedSource` / `dropRemovedSourceEntries`） |
| `bounded-map.ts` | 52 | 带上限的 Map（缓存条目淘汰用） |
| `cloud-drive-snapshot.ts` | 54 | 云盘快照模型 |
| `cloud-drive-store.ts` | 267 | 云盘曲目 store 纯逻辑 |
| `cloud-upload.ts` | 114 | 云盘上传模型与判定 |
| `design-tokens.ts` | 50 | 双端共享设计令牌 |
| `diagnostics.ts` | 43 | 诊断信息归一化 |
| `immersive-background.ts` | 65 | 沉浸页背景参数（双端共用） |
| `paged-search.ts` | 70 | 分页搜索聚合 |
| `queue-edit.ts` | 26 | 播放队列编辑纯函数 |
| `search-cache.ts` | 67 | 搜索结果缓存与分组索引 |
| `share-link.ts` | 12 | 分享链接构造 |
| `shuffle.ts` | 9 | 洗牌纯函数 |
| `user-apis-sync.ts` | 71 | 自定义音源同步文件（v2）构造与解析 |
| `wy-cookie.ts` | 47 | 网易云 Cookie 归一化与 MUSIC_U 检测 |
| `wy-crypto.ts` | 95 | weapi 加密（AES-CBC + RSA NoPadding） |
| `wy-eapi-request.ts` | 80 | eapi 请求构造 |
| `wy-playlist.ts` | 56 | 网易云歌单模型与写后回读 |
| `wy-playlist-tracks.ts` | 83 | 网易云歌单曲目拉取与归一化 |
| `wy-request.ts` | 103 | 网易云请求底层（weapi / eapi 分派） |

共享核心直接导出 TypeScript 源码，单元测试与实现位于同一目录。

`@lx/core` 独立于 UI 框架与平台运行时，**无构建步骤**（`main` / `types` 直接指向 `src/index.ts`）。播放队列、播放状态、缓存 IO、自定义音源运行时（桌面同 WebView 非沙箱执行、移动端隐藏 WebView）、平台网络请求仍由双端分别实现。跨源匹配与搜索结果合并去重曾位于 `sources/resolver.ts`，f91c469 判定其解析链不可达后删除，该职责现由双端各自实现。

根目录 `pnpm test:all` 串联类型检查、双端 lint、移动端、共享核心、桌面前端和 Rust 测试。CI 额外执行 Windows 发布回归和 Android ARM64 调试构建。跨端出站校验共用 `packages/core/outbound-host.cases.tsv`，移动端部分测试使用真实 Java 编译器、jaudiotagger 和 FFmpeg。

## 各端职责说明

### 桌面端（`@auralflow/desktop`）

Tauri v2 + React 18.3.1 + Vite 5，提供原生 OS 交互体验。

| 层 | 职责 | 关键实现 |
|---|---|---|
| Rust 后端 | 系统级任务，57 IPC 命令 | `outbound.rs`（SSRF + 每跳验证 ≤10）、`lyric_window.rs`（966 行 独立透明窗口：锁定=鼠标穿透+150ms 光标轮询+悬停解锁小窗，置顶 1.5s 巡检 + token/epoch 防竞态）、`local_audio.rs`（walkdir + audiotags/lofty 双库；`set_audio_cover` 按字节魔数校验图片，与手动封面落盘共用同一张表）、`media_cache.rs`（两层：song-audio 2GiB、song-covers 512MiB，命中刷新 mtime 因此是真 LRU；另有启动时的容量守卫 `sweep_caches`）、`downloads.rs`（流式 + 取消 + 180ms 节流 + 2GiB 上限 + `write_download_text_file` 写旁挂 lrc 文本；**音频标签不在 Rust 侧**——下载完成后由前端另调 `set_audio_metadata` / `set_audio_lyrics` / `set_audio_cover`）、`tray.rs`、`logging.rs`（`tauri-plugin-log` 落盘到 `app_log_dir()`，2 MiB×3 轮转）、`smtc.rs`（Windows 系统媒体控制：媒体键 / 媒体浮层 / 锁屏，封面走内存流）、`taskbar.rs`（任务栏缩略图三按钮——用封面替换预览已于 2026-10-09 退役，`SetWindowSubclass` 子类化，全程 fail-soft） |
| React 前端 | UI 与业务 | `playerEngine.ts`（494 行 HTMLAudio + rAF + 500ms 纠偏 + 余弦淡入淡出 90/140ms fadeToken + 外部暂停 500ms 保护窗；进度经 `stores/playerPersistence.ts` 每 10s 刻度落盘、启动后由 `stores/playerResumeTarget.ts` 交给引擎续播，跨窗口由 `stores/playerSync.ts` 经 BroadcastChannel + Tauri 事件同步）、`customSourceRuntime.ts`（758 行 new Function 参数遮蔽，非沙箱——脚本在本 WebView 全权执行 + LRU(8) + HTTP 代理 Rust；能力白名单只有 `musicUrl`（kg/kw/tx/wy），`local` 另有 `lyric`/`pic`）、`webdavSyncService.ts`（同步锁、条件上传和冲突重试）、`wyAccountService.ts`（606 行 weapi/eapi——`wyProvider.ts` 内另有一份 eapiEncrypt——+ 扫码/Cookie 登录，Cookie 经 Rust DPAPI 加密落盘） |
| 播放历史 | 按天条目 + 单日视图 | `stores/historyStore.ts`（`entries` 为真相源，同 `key + 本地日` 去重；`history` 是派生的唯一歌曲列表，仅供最近播放封面/计数）；`views/HistoryView.tsx` 顶部 `‹ 日期 ›` + `HistoryCalendar` 日历弹层，日期口径来自 `@lx/core` 的 `history/day-groups` |
| 缓存 | 播放 URL / 歌词持久索引 | `persistentCache.ts`（URL 6h / 本地 365d / 歌词 30d / 空结果 7d，LRU 500/1000 条） |
| 导航 | 20 路由 BrowserRouter v6 | 首页(index) / search / library→收藏歌单重定向 / local / playlists / downloads / history / stats / playlist/:id / artist/:id / album/:id / daily / cloud / charts / playlist-square / fm / settings / *(兜底重定向) |
| 视觉 | 玻璃拟态 | `--af-*` CSS 变量 + `backdrop-filter`、`ImmersiveLyricsOverlay`（纯 CSS/DOM 逐字卡拉 OK：clip-path/背景渐变） |
| IPC 桥 | `@lx/tauri-bridge` 类型封装 | 部分 Tauri 命令的类型化包装，**不是唯一 IPC 路径**：桌面前端另有 40 处 import（分布于 34 个文件）直接 `import` `@tauri-apps/*`；出站请求与压缩已全部收敛到桥封装，不再有前端直接 `invoke` |

### 移动端（`@auralflow/mobile`）

React Native 0.86 + React 19.2.3，面向 Android（minSdk 24）。

| 层 | 职责 | 关键实现 |
|---|---|---|
| 播放核心 | 前台保活 + 后台推进 | `playerStore.ts`（1330 行 原生恒单曲槽 + 静音间隙技巧：尾部 SILENCE_GAP_TRACK 15s 静音占位轨保持前台服务；播放快照持久化 AsyncStorage）、`playbackService.ts`（RNTP 后台 `PlaybackActiveTrackChanged` 驱动推进，终局失败由 `playbackFailurePolicy` 判定后自动跳歌） |
| 导航 | NativeStack > BottomTabs，首页、搜索、音乐库、我的四个标签 | `navigation/` |
| 沉浸歌词 | PagerView 2 页 | `ImmersiveLyricsScreen`（useImmersiveController 548 行 + 下拉关闭）、`LyricView`（548 行 动态行高 + 累积偏移；仅行级高亮，逐字渲染为桌面能力） |
| 列表 | 增量挂载（非 FlatList） | — |
| 图片 | CachedImage（Glide） | `cacheService.ts` 共用 2 GiB 容量上限。音频实际播放推进后每个请求刷新一次 mtime，预读和拖动不计。歌词保留 30 天，清理前复核当前播放文件。 |
| Android 原生 | Java 与 Kotlin | `LocalMusicPackage` 注册 **13 个模块**：`LocalMusicModule`（1030 行 MediaStore + jaudiotagger，读写标签与内嵌封面）、`DownloadFileModule`（下载提交：临时文件 → 最终文件，校验非空）、`DownloadTagModule`（下载临时 MP3 的后台标签事务，不把音频字节传过 JS 桥）、`SecureStorageModule`（Keystore AES-256-GCM）、`WebLoginModule`（网易云网页登录与 Cookie 清理）、`CloudUploadModule`、`ListeningStatsModule`、`CryptoModule`（原生 weapi：AES-CBC + RSA NoPadding，固定向量会话自校验，失败回退 weapiJs）、`CustomSourceFilePickerModule`、`LyricOverlayModule` + `LyricOverlayService`（332 + 741 行 WindowManager 悬浮歌词，配套 `LyricOverlayPreferences` / `LyricNotificationReceiver`）、`ApkInstallerModule`、`OrientationModule`、`BatteryOptimizationModule`（另有 `LocalAudioAssetsReader` / `LocalTagEditor` / `ListeningStatsFiles` / `ScanDirectorySignatures` 等未注册的辅助类，被 `LocalMusicModule` 与原生契约测试直接编译使用）；`lx_bridge`（隐藏 WebView 沙箱跑 LX 脚本：lx 注入 + 13 个全局名参数遮蔽 + RN 侧静态扫描拒 eval/Function，vendor.js 2510 行 CryptoJS + pako；RN fetch 不能禁重定向，自定义源能力白名单仅 musicUrl（kg/kw/tx/wy）+ local 的 musicUrl/lyric/pic）；通知栏歌词按钮（`apply-track-player-patch.js` 补丁 RNTP `MusicService`） |
| 权限 | 无 RECORD_AUDIO | INTERNET / SYSTEM_ALERT_WINDOW / WAKE_LOCK / FOREGROUND_SERVICE_MEDIA_PLAYBACK / POST_NOTIFICATIONS / READ_MEDIA_AUDIO |

## 关键设计决策摘要

### 1. 双 React 版本共存

桌面端 React 18.3.1，移动端 React 19.2.3，双端共享同一个 store 与核心。`pnpm-workspace.yaml` 的 `packageExtensions` 将 `@types/react@18.3.31` 钉到 `react@18`、`lucide-react@0.460.0`、`react-router@6`、`react-router-dom@6`，避免桌面端解析到提升的 `@types/react@19` 而触发 TS2786 JSX 组件错误。

### 2. @lx/core 无构建

`@lx/core` 的 `main` 与 `types` 直接指向 `src/index.ts`，无编译产物。双端通过 TypeScript 路径直接消费源码，改完即生效，不引入额外的构建链与产物同步成本。

### 3. SSRF 双实现契约

`outbound-host.ts` 是出站主机判定的书面定义（JS 侧），`desktop/src-tauri/src/outbound.rs` 是 Rust 侧的同一套规则。桌面端请求由 Rust 发出，移动端请求在 JS 侧发出；两份实现**仍有手工维护的成分**，但一致性已由自动校验钉住——两侧测试共读 `packages/core/outbound-host.cases.tsv`（49 条 URL，每个网段都带边界内/边界外样本，另有一批公网放行样本作反向约束），任一侧改规则而另一侧没跟上就会红。显式边界：只允许 http/https；拒绝 localhost / `.local` / 回环 / 私有 / 链路本地 / CGNAT / 未指定 / 多播 / 广播 / 文档示例地址（`192.0.0.0/16` / `198.51.0.0/16` / `203.0.0.0/16`，均按 /16 拦）/ `0.0.0.0/8` / `198.18.0.0/15` / `240.0.0.0/4`；**不做** DNS 解析后校验（DNS rebinding 不在拦截范围）。

**手工同步真的漏过（2026 复盘）**：逐条比对发现 7 处差异，**全部同一方向——JS 侧更严、Rust 侧更宽松**，而文档一直声称两者「契约一致」。根因是 Rust 侧只用标准库判定（`is_loopback` / `is_private` / …），而标准库没有 `0.0.0.0/8`、`192.0.0.0/16`、`198.18.0.0/15`、`240.0.0.0/4` 这四段——JS 侧一直是手写的。四段已补进 `is_blocked_v4`，并由 `outbound.rs` 的测试钉住（含 mapped IPv6 的继承关系）。**不变量：宽松的那份就是实际的攻击面**，所以分歧一律对齐到更严的一侧。另有两处**有意保留**：`http:example.com`（JS 要求字面 `://`，Rust 交给 WHATWG 归一化——两者都会拦下内网 host）；「形似 IPv4 但解析失败」的 fail-closed（Rust 侧该情形经归一化后只可能落到公开 IP）。**同类遗漏又发现一处（2026-10）**：文档示例网段——JS 侧拦的是整个 `198.51.0.0/16` 与 `203.0.0.0/16`（代码里那两行注释还误写成 `/24`），而 Rust 侧靠标准库 `is_documentation()` 只拦 RFC 5737 的三个 `/24`，方向仍是「JS 更严、Rust 更松」。已把 Rust 侧按 `/16` 补齐、订正 JS 侧注释。**跨端一致性从此有自动校验**：`packages/core/outbound-host.cases.tsv` 由两侧测试共读（49 条 URL），各断言一遍，替代了纯人工逐条比对。

守卫要成立，判定的 host 必须与 HTTP 客户端真正连接的 host 是同一个，因此 JS 侧不复用任何 `URL` 实现：RN 的 polyfill 构造函数从不抛错，`hostname` 的 userinfo 分组不排除 `/` `?` `#`，`http://127.0.0.1/@evil.com` 会被读成 `evil.com`。取 host 按 RFC 3986 手写（authority 终止于 `/` `?` `#` `\`，userinfo 取最后一个 `@` 之前），再归一化到客户端实际连接的形式：单次百分号解码、IDNA 句点变体（`。．｡`）折成 ASCII 点、小写、剥尾点；解码出分隔符、畸形百分号序列、形似 IPv4/IPv6 但解析失败，全部按拒绝处理，不 fail-open。inet_aton 写法（`2130706433` / `0177.0.0.1` / `127.1`）先还原再判定。尾点剥离在 Rust 侧同步实现，其余归一化步骤由 `reqwest::Url` 自身完成。移动端补充：RN 的 fetch（whatwg-fetch over XHR）无法禁用重定向，出站校验因此只拦截响应回流（最终 URL），拦不住重定向落点。

### 4. 静音间隙技巧

移动端 `playerStore.ts` 在每首真实歌曲尾部插入 `SILENCE_GAP_TRACK`（15s 静音占位轨，`android.resource://.../raw/silence_2s`——文件名与常量名沿用旧名，音频实际 15s，track 的 `duration` 填 0）。`playbackService.ts` 监听 `PlaybackActiveTrackChanged`，当激活轨为 `SILENCE_GAP_TRACK_ID` 时推进到下一首真实歌曲。播放终局失败由 `playbackFailurePolicy` 判定、同一后台服务自动跳歌（有限连跳，默认关闭）；播放快照（曲目/进度/音量）持久化到 AsyncStorage，启动后恢复。借此在不依赖额外定时器的前提下保持前台服务存活、实现无缝衔接。

### 5. 质量竞速

双端按选定音质生成候选轮次。主源先行，未达标才唤醒自定义源。`raceForBestQuality` 的默认升级窗口为 800 毫秒，未达到目标的候选可以继续等待，达到当前最高档时提前结束。

### 6. WebDAV 加法合并

`webdav-merge.ts` 是纯函数、无副作用、可单测。合并规则：收藏按 `source:id` 去重取并集；本地歌单同名 id 按 `updatedAt` 新者胜、歌曲保留并集；云端引用歌单按 id 并集保留较新者；播放历史按 `key + 本地日` 求并集（同曲不同天各自保留）；本地保留最近 365 天 / 最多 4000 条，上传只带最近 180 天 / 最多 2000 条，控制每次同步体积。**删除不传播**——本地有而远端无的实体保留本地版本。远端布局：新根 `/AuralFlow/`（读时回退旧根 `/LX_Music/`），`playlists.json`（v3）+ `user_apis.json`（v2），桌面脚本以 `gz_` 前缀压缩互通。

歌单自动同步在同一把本地锁中完成下载、合并和上传。两端共用 `webdav-version.ts`，新文件用 `If-None-Match: *`，现有文件有强 ETag 时用 `If-Match`。新目录缺少正文时可以读取旧目录，写入条件始终取新目录目标的版本。

缺少强 ETag 时，上传前复读目标正文并比较。这能发现合并期间的改动，仍存在复读后到提交前的竞争窗口。正文发生变化或服务端返回 HTTP 412 时，自动同步重新读取、合并、上传一次。再次冲突就停止并报告。手动上传保留新旧检查和用户确认覆盖。自定义音源按列表整体替换，不做自动并集合并。

桌面端每次自动同步只备份一次原始数据，云端歌单引用保存失败时中止上传。Android 保留本机编辑的云端歌单歌曲快照。自动同步只在上传成功后推进同步标记。

密码落盘保护两端都已加密：**桌面端**由 `secret_store` 按 DPAPI 处理（`DPAPI:v1:<base64>`，直接读设置 JSON 只拿到密文）；**移动端**的密码经 `secureStorageService` → `SecureStorageModule`（AndroidKeyStore AES/GCM，键 `auralflow.mobile.webdav.password.v1`）落盘，AsyncStorage 里只剩 url / username / autoSync，并带旧明文（`auralflow.mobile.webdavConfig`）的迁移路径。

### 7. 播放地址解析链（双端）

两端共享 30 秒播放地址解析总预算，主源先行 2.5 秒。自定义源单个候选最多 8 秒，同时最多 3 个请求。网易云会员优先官方直连，账号云盘曲单独直连。Android 在 `playbackSourceRace.ts` 处理音源竞速及候选校验，在 `playerService.ts` 编排播放和恢复。

桌面端按候选版本批量提交有序缓存键。五档音质、四个后端和旧键全部未命中时，25 个键只需一次跨进程查询。Rust 按序返回首个可用文件，前端复用文件大小判断试听残包。批量删除串行更新离线索引，每批读取一次、最多保存一次。Android 在 `playbackDiskCache.ts` 并发查询同一版本的音质档，按优先级取结果。

桌面端会复核较旧的远端缓存地址并在预取阶段检查链接。Android 后台服务用 `playbackStallMonitor.ts` 观察播放进度，连续 12 秒没有推进时复核原生状态、播放意图和拖动记录。确认停滞后复用原有错误恢复流程，暂停、切歌和服务销毁会取消旧判断。

**本地测量边界（2026-12-15）** 在 Windows 无头 Edge 159 中加载 Vite 生产前端，5 个新页面从导航到主界面文字出现后两帧的中位数为 446 毫秒。页面缺少 Tauri 事件桥，出现 `transformCallback` 错误。独立加载同一份播放引擎，切换两个内存 WAV 音频 10 次，调用播放到首次观察进度大于零的中位数为 311 毫秒。播放时采样 4 秒，浏览器进程合计占单核约 5.4%，私有提交内存约 236 MiB。这些值仅描述本轮浏览器测试，未覆盖原生壳、网络取链、扬声器输出或 Android 设备。

- **解析期覆盖所有竞速胜出路径**，包括网关结果与官方直连兜底——探活的 `totalBytes` 是解析期判定的唯一数据来源，跳过探活就等于放弃这一层。两端 `streamProbe` 同语义分三档：服务端明确拒绝（403/404/410/451）判死换档；超时 / 抖动 / 5xx 下不了结论、放行给播放器错误回调兜底；通过则做试听判定。**两端唯一的尺度差异是自定义音源**：移动端任何探活失败都换档（黑盒代理会 TCP 握手成功后永不返数据，ExoPlayer 表现为无限缓冲、进度永远 00:00 且无错误回调），桌面端只认明确拒绝——差异源自两端播放器行为不同，是有意保留的，不要「统一」掉。
- **播放期兜底命中后必须同时失效三层缓存**：持久 URL 缓存、预取/预读缓存、**磁盘音频文件**。第三层不能省——它正是上面「命中不探活」的那一层，不删就形成死循环（磁盘命中 → 播放试听 → 判定 → 只清 URL → 再命中），用户只能手动清空整个音频缓存才能恢复。移动端的作废只有一个入口 `playerService.invalidateResolvedPlayback`（试听兜底与原生报错重试共用；后者只在报错的就是本地文件时才删磁盘音频），删文件用 `deleteCachedAudioForMusic`（按 `source-id-` 前缀扫目录 + 剪索引）；桌面端用 Rust 命令 `remove_cached_media(kind, cache_key)` 逐音质档删除——此前只有整体清空的 `clear_song_cache`，按 key 失效的能力是本次补的。


### 8. 本地曲的封面与歌词

本地歌曲使用内嵌标签、同目录旁挂图片或歌词，以及用户在元数据编辑中输入的歌词。缺失时使用占位图或显示无歌词，不自动联网匹配。

## 对齐状态

两端均支持网易云、QQ、本地音乐、日推、私人 FM、WebDAV、播放模式与倍速。桌面端支持网易云扫码和 Cookie 登录，移动端支持内置网页及 Cookie 登录。

差异为平台原生：

| 端 | 差异能力 |
|---|---|
| 桌面 | 浮动歌词窗口 / 托盘 / 系统媒体控制（SMTC：媒体键、系统媒体浮层、锁屏控制）/ 任务栏缩略图三按钮（用封面替换预览已于 2026-10-09 退役）/ 窗口内快捷键（keydown，自定义组合键未做）/ 扫码登录 / Rust 文件操作 / 可变下载目录 / cursor 特效 |
| 移动 | 通知栏 / TrackPlayer 后台 / 锁屏 / deep link / 分享 / MV / 首页 feed / Android 浮窗歌词 / 自动检查自定义源 |

## 常用命令

```bash
# 开发
pnpm desktop:dev          # Vite dev（浏览器）
pnpm desktop:tauri:dev    # Tauri dev（原生窗口）
pnpm mobile:start         # Metro
pnpm mobile:android       # 运行到设备

# 类型检查
pnpm desktop:typecheck
pnpm mobile:typecheck
pnpm desktop:lint
pnpm mobile:lint

# 全量验证（三端类型检查 + 双端 lint + core 测试 + cargo test）
pnpm test:all

# Rust 检查
cargo check --manifest-path desktop/src-tauri/Cargo.toml

# 构建
pnpm desktop:tauri:build   # 桌面安装包
pnpm mobile:build:debug    # 移动 debug APK
```
