import { memo, useId, useMemo, useState } from 'react';
import { VirtualList } from '@/components/VirtualList';
import { AlertTriangle, Download, FolderOpen, Play, RefreshCw, Search, Trash2, X, XCircle } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useDownloadStore, type DownloadTask } from '@/stores/downloadStore';
import { showToast } from '@/components/ui/Toast';
import { logger } from '@/services/logger';
import { usePlayerStore } from '@/stores/playerStore';
import { PLAYER_COVER_CSS_SIZE, coverSrc } from '@/utils/imageReferrerPolicy';
import { formatBytes } from '@/utils/formatBytes';

type DownloadFilter = 'all' | 'active' | 'completed' | 'failed';

function isActiveDownload(task: DownloadTask): boolean {
  return task.status === 'queued'
    || task.status === 'resolving'
    || task.status === 'downloading'
    || task.status === 'processing';
}

function isRetryableDownload(task: DownloadTask): boolean {
  return task.status === 'failed' || task.status === 'cancelled';
}

function statusText(task: DownloadTask): string {
  if (task.cancelRequested) return '正在取消，等待下载确认…';
  if (task.status === 'processing') return '后处理中 · 封面/歌词/标签';

  if (task.status === 'queued') return '排队中';

  if (task.status === 'resolving') return '解析地址中';

  if (task.status === 'downloading') return task.speed > 0 ? `下载中 · ${formatBytes(task.speed)}/s` : '下载中';

  if (task.status === 'completed') return '已完成';

  if (task.status === 'cancelled') return '已取消';

  return task.error || '下载失败';

}

const DownloadRow = memo(function DownloadRow({ task }: { task: DownloadTask }) {
  const retryTask = useDownloadStore(state => state.retryTask);
  const removeTask = useDownloadStore(state => state.removeTask);
  const cancelTask = useDownloadStore(state => state.cancelTask);
  const toLocalMusic = useDownloadStore(state => state.toLocalMusic);
  const playQueue = usePlayerStore(state => state.playQueue);
  const handleRetry = (task: DownloadTask) => {
    retryTask(task.id).catch((error) => {
      logger.warn('[下载] 重试失败', error);
      const detail = error instanceof Error ? error.message : String(error);
      showToast(`重试下载失败：${detail}`, { kind: 'error' });
    });
  };

  const handlePlay = (task: DownloadTask) => {
    const localMusic = toLocalMusic(task);
    // 下载目录点播 = 新播放上下文:走 playQueue(单曲队列),自动退出 FM,
    // 避免在 FM 中听下载曲播完/切歌被拉回推荐流。
    if (localMusic) playQueue([localMusic]).catch(() => undefined);
  };

  return (
    <div className={`af-download-item af-download-${task.status}`}>
      <div className="af-download-cover">
        {task.music.img || task.music.picUrl ? (
          <img src={coverSrc(task.music.img || task.music.picUrl, PLAYER_COVER_CSS_SIZE)} alt={task.music.name} />
        ) : (
          <Download size={22} />
        )}
      </div>

      <div className="af-download-main">
        <div className="af-download-title-row">
          <div>
            <h3>{task.music.name}</h3>
            <p>{task.music.singer || '未知歌手'} · {task.quality || task.music.quality || '默认音质'}</p>
          </div>
          <span className={`af-download-status af-status-${task.status}`}>{statusText(task)}</span>
        </div>

        <div className="af-download-progress">
          <div className="af-download-progress-bar" style={{ width: `${Math.max(0, Math.min(100, task.progress))}%` }} />
        </div>

        <div className="af-download-meta">
          <span>{task.fileName}</span>
          <span>{formatBytes(task.downloaded)} / {formatBytes(task.total)}</span>
          {task.error && task.status === 'downloading' && <span role="alert">{task.error}</span>}
          {task.status === 'completed' && task.warning && (
            <span className="af-download-warning" title={task.warning}>
              <AlertTriangle size={12} /> 标签或歌词未完全写入
            </span>
          )}
        </div>
      </div>

      <div className="af-download-actions">
        {task.status === 'completed' && (
          <button
            type="button"
            className="af-action-btn"
            onClick={() => handlePlay(task)}
            aria-label="播放本地文件"
            title="播放本地文件"
          >
            <Play size={15} fill="currentColor" aria-hidden="true" />
          </button>
        )}

        {(task.status === 'queued' || task.status === 'resolving' || task.status === 'downloading') && (
          <button
            type="button"
            className="af-action-btn"
            onClick={() => { void cancelTask(task.id); }}
            aria-label="取消下载"
            title="取消下载"
            disabled={task.cancelRequested}
          >
            <XCircle size={15} aria-hidden="true" />
          </button>
        )}

        {(task.status === 'failed' || task.status === 'cancelled') && (
          <button
            type="button"
            className="af-action-btn"
            onClick={() => handleRetry(task)}
            aria-label="重试"
            title="重试"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        )}

        {task.status === 'failed' && <XCircle className="af-download-error-icon" size={16} aria-hidden="true" />}

        <button
          type="button"
          className="af-action-btn"
          onClick={() => removeTask(task.id)}
          aria-label="移除任务"
          title="移除任务"
        >
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});

const downloadKey = (task: DownloadTask) => task.id;
const renderDownload = (task: DownloadTask) => <DownloadRow task={task} />;

export function DownloadsView() {
  const navigate = useNavigate();
  const tasks = useDownloadStore(state => state.tasks);
  const downloadDir = useDownloadStore(state => state.downloadDir);
  const chooseDownloadDir = useDownloadStore(state => state.chooseDownloadDir);
  const clearCompleted = useDownloadStore(state => state.clearCompleted);
  const retryTask = useDownloadStore(state => state.retryTask);
  const toLocalMusic = useDownloadStore(state => state.toLocalMusic);
  const playQueue = usePlayerStore(state => state.playQueue);
  const [statusFilter, setStatusFilter] = useState<DownloadFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [retryingAll, setRetryingAll] = useState(false);
  const tabBaseId = useId();

  const counts = useMemo(() => {
    let active = 0;
    let completed = 0;
    let failed = 0;
    for (const task of tasks) {
      if (isActiveDownload(task)) active += 1;
      else if (task.status === 'completed') completed += 1;
      else if (isRetryableDownload(task)) failed += 1;
    }
    return { all: tasks.length, active, completed, failed };
  }, [tasks]);

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const visibleTasks = useMemo(() => {
    if (statusFilter === 'all' && !trimmedQuery) return tasks;
    return tasks.filter((task) => {
      if (statusFilter === 'active' && !isActiveDownload(task)) return false;
      if (statusFilter === 'completed' && task.status !== 'completed') return false;
      if (statusFilter === 'failed' && !isRetryableDownload(task)) return false;
      if (!trimmedQuery) return true;
      return task.music.name.toLowerCase().includes(trimmedQuery)
        || (task.music.singer ?? '').toLowerCase().includes(trimmedQuery)
        || task.fileName.toLowerCase().includes(trimmedQuery);
    });
  }, [tasks, statusFilter, trimmedQuery]);

  const completedVisibleTracks = useMemo(() => {
    const result = [];
    for (const task of visibleTasks) {
      if (task.status !== 'completed') continue;
      const local = toLocalMusic(task);
      if (local) result.push(local);
    }
    return result;
  }, [visibleTasks, toLocalMusic]);

  const handlePlayAllCompleted = () => {
    if (completedVisibleTracks.length === 0) return;
    void playQueue(completedVisibleTracks, 0).catch(() => undefined);
  };

  const handleRetryAllFailed = async () => {
    if (retryingAll) return;
    const targets = tasks.filter(isRetryableDownload);
    if (targets.length === 0) return;
    setRetryingAll(true);
    let failedCount = 0;
    try {
      for (const task of targets) {
        try {
          await retryTask(task.id);
        } catch (error) {
          failedCount += 1;
          logger.warn('[下载] 批量重试单条失败', error);
        }
      }
      if (failedCount > 0) {
        showToast(`有 ${failedCount} 个任务未能重新开始下载`, { kind: 'error' });
      }
    } finally {
      setRetryingAll(false);
    }
  };

  const filterTabs: Array<{ id: DownloadFilter; label: string; count: number }> = [
    { id: 'all', label: '全部', count: counts.all },
    { id: 'active', label: '进行中', count: counts.active },
    { id: 'completed', label: '已完成', count: counts.completed },
    { id: 'failed', label: '失败/取消', count: counts.failed },
  ];

  return (
    <div className="af-downloads-view">
      <div className="af-downloads-header">
        <div>
          <p className="af-page-kicker">Download Center</p>
          <h1>下载中心</h1>
          <p>管理当前设备上的音乐下载任务。</p>
        </div>
        <div className="af-downloads-actions">
          {completedVisibleTracks.length > 0 && (
            <button type="button" className="af-btn-primary" onClick={handlePlayAllCompleted}>
              <Play size={16} fill="currentColor" aria-hidden="true" />
              <span>播放已完成（{completedVisibleTracks.length}）</span>
            </button>
          )}
          {counts.failed > 0 && (
            <button
              type="button"
              className="af-btn-secondary"
              disabled={retryingAll}
              onClick={() => { void handleRetryAllFailed(); }}
            >
              <RefreshCw size={16} className={retryingAll ? 'af-spin' : undefined} aria-hidden="true" />
              <span>{retryingAll ? '重试中…' : `重试失败（${counts.failed}）`}</span>
            </button>
          )}
          <button className="af-btn-secondary" onClick={() => {
            // store 返回 null 表示用户取消，保持静默；真实失败用 toast 提示原因。
            chooseDownloadDir().catch((error) => {
              const detail = error instanceof Error ? error.message : String(error);
              showToast(`选择下载目录失败：${detail}`, { kind: 'error' });
            });
          }}>
            <FolderOpen size={18} />
            <span>{downloadDir ? '更改目录' : '选择目录'}</span>
          </button>
          <button className="af-btn-secondary" onClick={() => clearCompleted()} disabled={!tasks.some((t) => t.status === 'completed' || t.status === 'cancelled')}>
            清理已完成
          </button>
        </div>
      </div>

      {downloadDir && <div className="af-download-dir">保存到：{downloadDir}</div>}

      {tasks.length > 0 && (
        <div className="af-downloads-toolbar">
          <div className="af-downloads-tabs" role="tablist" aria-label="下载任务状态筛选">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                id={`${tabBaseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.id}
                aria-controls={`${tabBaseId}-panel`}
                className={`af-downloads-tab${statusFilter === tab.id ? ' af-active' : ''}`}
                onClick={() => setStatusFilter(tab.id)}
              >
                {tab.label}（{tab.count}）
              </button>
            ))}
          </div>
          <div className="af-list-filter-bar af-downloads-search">
            <Search size={15} className="af-list-filter-icon" aria-hidden="true" />
            <input
              type="text"
              className="af-list-filter-input"
              aria-label="筛选下载任务"
              placeholder="筛选歌名、歌手或文件名…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="af-list-filter-clear"
                aria-label="清空下载筛选"
                onClick={() => setSearchQuery('')}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="af-empty-state af-download-empty">
          <Download size={40} />
          <p>还没有下载任务</p>
          <span>右键点击任意歌曲选择「下载」挑选音质（或在正在播放右栏点击下载）；下载完成的歌曲会出现在这里，可离线播放。</span>
          <div className="af-empty-state-action">
            <button type="button" className="af-btn-primary" onClick={() => navigate('/search')}>去搜索音乐</button>
          </div>
        </div>
      ) : visibleTasks.length === 0 ? (
        <div
          id={`${tabBaseId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-${statusFilter}`}
          className="af-empty-state af-download-empty"
        >
          <Download size={36} />
          <p>没有匹配的下载任务</p>
          <span>可切换状态分类或清空搜索词查看全部 {tasks.length} 条记录。</span>
        </div>
      ) : (
        <div
          id={`${tabBaseId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-${statusFilter}`}
        >
          <VirtualList items={visibleTasks} rowHeight={126} measureRows
            className="af-download-list" scrollRootSelector=".af-content-scroll"
            getItemKey={downloadKey} renderItem={renderDownload} />
        </div>
      )}

      <style>{`
        /* 横向留白由 .af-content-scroll 统一给（32px），这里只保留纵向节奏 */
        .af-downloads-view {
          container: downloads / inline-size;
          padding: 32px 0;
          max-width: var(--af-content-max);
          margin: 0;
        }

        .af-downloads-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 24px;
          margin-bottom: 18px;
        }

        .af-downloads-header h1 {
          margin: 4px 0 8px;
          font-size: 32px;
          color: var(--af-text-primary);
        }

        /* 排除 kicker：.af-page-kicker 自己的强调色不该被这条次级文案色覆盖 */
        .af-downloads-header p:not(.af-page-kicker) {
          margin: 0;
          color: var(--af-text-secondary);
        }

        .af-downloads-actions {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
          justify-content: flex-end;
        }

        .af-download-dir {
          margin-bottom: 18px;
          padding: 12px 14px;
          border: 1px solid var(--af-border-primary);
          border-radius: var(--af-radius-lg);
          color: var(--af-text-secondary);
          background: var(--af-bg-secondary);
          font-size: 13px;
        }

        .af-downloads-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 12px;
          margin-bottom: 16px;
        }

        .af-downloads-tabs {
          display: inline-flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 4px;
          padding: 3px;
          border: 1px solid var(--af-border-secondary);
          border-radius: var(--af-radius-full);
          background: var(--af-bg-surface);
        }

        .af-downloads-tab {
          padding: 5px 12px;
          border: 0;
          border-radius: var(--af-radius-full);
          background: transparent;
          color: var(--af-text-secondary);
          font: inherit;
          font-size: var(--af-font-size-xs);
          font-weight: 500;
          cursor: pointer;
          transition: background var(--af-transition-fast), color var(--af-transition-fast);
        }

        .af-downloads-tab:hover {
          color: var(--af-text-primary);
        }

        .af-downloads-tab.af-active {
          background: rgba(var(--af-accent-primary-rgb), 0.14);
          color: var(--af-accent-ink);
          font-weight: 600;
        }

        .af-downloads-tab:focus-visible {
          outline: 2px solid var(--af-border-focus);
          outline-offset: 2px;
        }

        .af-downloads-search {
          margin-bottom: 0;
          min-width: 220px;
          flex: 0 1 280px;
        }

        .af-download-empty {
          min-height: 360px;
        }

        .af-download-item {
          display: grid;
          margin-bottom: 12px;
          grid-template-columns: 56px minmax(0, 1fr) auto;
          align-items: center;
          gap: 16px;
          padding: 14px;
          border: 1px solid var(--af-border-primary);
          border-radius: var(--af-radius-xl);
          background: var(--af-bg-surface);
        }

        .af-download-cover {
          width: 56px;
          height: 56px;
          border-radius: var(--af-radius-md);
          overflow: hidden;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--af-bg-secondary);
          color: var(--af-text-tertiary);
        }

        .af-download-cover img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }

        .af-download-main {
          min-width: 0;
        }

        .af-download-title-row {
          display: flex;
          justify-content: space-between;
          gap: 16px;
          margin-bottom: 10px;
        }

        .af-download-title-row h3 {
          margin: 0 0 4px;
          font-size: 16px;
          color: var(--af-text-primary);
          overflow-wrap: anywhere;
        }

        .af-download-title-row > div {
          min-width: 0;
        }

        .af-download-title-row p,
        .af-download-meta {
          margin: 0;
          color: var(--af-text-secondary);
          font-size: 13px;
        }

        .af-download-warning {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          color: var(--af-error-ink);
        }

        .af-download-status {
          max-width: 45%;
          overflow-wrap: anywhere;
          flex-shrink: 0;
          font-size: 13px;
          color: var(--af-text-secondary);
        }

        .af-status-completed {

          color: var(--af-accent-strong);

        }



        .af-status-failed {

          color: var(--af-error-ink);

        }



        .af-status-cancelled {

          color: var(--af-text-secondary);

        }



        .af-status-queued {

          color: var(--af-text-secondary);

        }

        .af-download-progress {
          height: 6px;
          border-radius: var(--af-radius-full);
          background: var(--af-bg-secondary);
          overflow: hidden;
        }

        .af-download-progress-bar {
          height: 100%;
          border-radius: inherit;
          background: var(--af-accent-primary);
          transition: width 0.2s ease;
        }

        .af-download-meta {
          display: flex;
          justify-content: space-between;
          gap: 16px;
          margin-top: 8px;
          flex-wrap: wrap;
          overflow-wrap: anywhere;
        }

        .af-download-actions {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .af-download-error-icon {
          color: var(--af-error);
        }
        @container downloads (max-width: 620px) {
          .af-downloads-header { flex-direction: column; gap: 12px; }
          .af-downloads-actions { justify-content: flex-start; }
          .af-download-item { grid-template-columns: 40px minmax(0, 1fr); gap: 12px; }
          .af-download-cover { width: 40px; height: 40px; align-self: start; }
          .af-download-title-row { flex-direction: column; gap: 6px; }
          .af-download-status { max-width: none; }
          .af-download-actions { grid-column: 2; justify-content: flex-end; }
          .af-download-dir { overflow-wrap: anywhere; }
        }
      `}</style>
    </div>
  );
}
