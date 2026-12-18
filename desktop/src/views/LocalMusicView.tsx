import { useState } from 'react';
import { FolderOpen, Plus, RefreshCw, X } from 'lucide-react';
import { useLibraryStore } from '@/stores/libraryStore';
import { usePlayerStore } from '@/stores/playerStore';
import { LocalMusicService, localSongToMusicInfo, type LocalSong } from '@/services/localMusicService';
import { MetadataEditModal } from '@/components/MetadataEditModal';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { showToast } from '@/components/ui/Toast';
import { LocalLibraryBrowser } from '@/components/LocalLibraryBrowser';
import { logger } from '@/services/logger';

export function LocalMusicView() {
  const { localSongs, addSongs, removeSong, isScanning, setScanning, addScanPath, removeScanPath, scanPaths, refreshLibrary } = useLibraryStore();
  // 不订阅播放进度，避免高频推送导致整库重渲染。
  const currentTrack = usePlayerStore((state) => state.current);
  const queue = usePlayerStore((state) => state.queue);
  const status = usePlayerStore((state) => state.status);
  const playQueue = usePlayerStore((state) => state.playQueue);
  const playNext = usePlayerStore((state) => state.playNext);
  const togglePlay = usePlayerStore((state) => state.togglePlay);
  const [editingSong, setEditingSong] = useState<LocalSong | null>(null);
  const [error, setError] = useState('');

  const handleSelectDirectory = async () => {
    setError('');
    try {
      const path = await LocalMusicService.selectDirectory();
      if (!path) return;
      setScanning(true);
      const songs = await LocalMusicService.scanDirectory(path);
      addSongs(songs);
      addScanPath(path);
    } catch (cause) {
      setError(`扫描文件夹失败：${String(cause)}`);
    } finally {
      setScanning(false);
    }
  };

  const handleAddFiles = async () => {
    setError('');
    try {
      const paths = await LocalMusicService.selectFiles();
      if (paths.length === 0) return;
      setScanning(true);
      // 逐个文件结算：坏文件不拖累其余文件，但要说清是哪个、为什么。
      const results = await Promise.allSettled(paths.map((path) => LocalMusicService.getAudioInfo(path)));
      const songs = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      const failures = results.flatMap((result, index) => (
        result.status === 'rejected' ? [`${paths[index]}：${String(result.reason)}`] : []
      ));
      addSongs(songs);
      if (failures.length) {
        logger.warn('[本地音乐] 部分文件读取失败', failures);
        setError(`${failures.length} 个文件读取失败，其余文件已添加：\n${failures.join('\n')}`);
      }
    } catch (cause) {
      setError(`添加音乐失败：${String(cause)}`);
    } finally {
      setScanning(false);
    }
  };

  const handleRefresh = async () => {
    setError('');
    try {
      const { failedPaths } = await refreshLibrary();
      if (failedPaths.length) setError(`以下文件夹刷新失败，已保留原有歌曲：\n${failedPaths.join('\n')}`);
    } catch (cause) {
      setError(`刷新曲库失败：${String(cause)}`);
    }
  };

  const handleTrackClick = async (track: LocalSong, visibleSongs: LocalSong[]) => {
    setError('');
    const index = visibleSongs.findIndex((song) => song.id === track.id);
    if (index < 0) throw new Error('播放歌曲不在当前筛选结果中');
    const queueMatches = queue.length === visibleSongs.length && queue.every((item, position) =>
      item.source === 'local' && item.id === visibleSongs[position].id);
    if (currentTrack?.id === track.id && currentTrack.source === 'local' && queueMatches) {
      togglePlay();
      return;
    }
    try {
      await playQueue(visibleSongs.map(localSongToMusicInfo), index);
    } catch (cause) {
      setError(`播放失败：${String(cause)}`);
    }
  };

  const handlePlayNext = (track: LocalSong) => {
    playNext(localSongToMusicInfo(track));
    showToast(`已将「${track.title}」设为下一首播放`);
  };

  const handleRemoveScanPath = async (path: string) => {
    const ok = await confirmAction({
      title: '移除扫描目录',
      message: `确定移除扫描目录「${path}」吗？后续刷新将不再扫描此目录，已有本地歌曲保留不变。`,
      confirmLabel: '移除',
      danger: true,
    });
    if (ok) {
      removeScanPath(path);
      showToast('已移除扫描目录');
    }
  };

  const handleRemoveTrack = async (trackId: string) => {
    const ok = await confirmAction({
      title: "移出曲库",
      message: "确定要从此曲库移除这首歌吗？不会删除本地文件。",
      confirmLabel: "移除",
      danger: true,
    });
    if (ok) removeSong(trackId);
  };

  return (
    <div className="af-local-music-view af-animate-slide-in">
      <header className="af-local-header">
        <div>
          <h1 className="af-heading-1">本地音乐</h1>
          <p className="af-text-body">{localSongs.length} 首歌曲 {isScanning && '· 扫描中...'}</p>
        </div>
        <div className="af-local-actions">
          <button type="button" aria-label="扫描文件夹" onClick={handleSelectDirectory} disabled={isScanning} className="af-button-secondary"><FolderOpen size={16} />扫描文件夹</button>
          {scanPaths.length > 0 && <button type="button" aria-label="刷新" onClick={handleRefresh} disabled={isScanning} className="af-button-secondary" title={`重新扫描 ${scanPaths.length} 个已记录文件夹`}><RefreshCw size={16} className={isScanning ? 'af-spin' : ''} />刷新</button>}
          <button type="button" aria-label="添加文件" onClick={handleAddFiles} disabled={isScanning} className="af-button-primary"><Plus size={16} />添加文件</button>
        </div>
      </header>
      {scanPaths.length > 0 && (
        <div className="af-local-scan-paths" aria-label="已扫描文件夹">
          <span className="af-local-scan-paths-label">扫描目录：</span>
          {scanPaths.map((path) => (
            <span key={path} className="af-local-scan-path-chip" title={path}>
              <FolderOpen size={12} aria-hidden="true" />
              <span className="af-local-scan-path-text">{path}</span>
              <button
                type="button"
                className="af-local-scan-path-remove"
                aria-label={`移除扫描目录 ${path}`}
                title="移除扫描目录"
                disabled={isScanning}
                onClick={() => { void handleRemoveScanPath(path); }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <p className="af-local-error" role="alert">{error}</p>}
      <LocalLibraryBrowser localSongs={localSongs} currentTrack={currentTrack} isPlaying={status === 'playing'}
        onPlay={handleTrackClick} onPlayNext={handlePlayNext} onEdit={setEditingSong} onRemove={handleRemoveTrack} />
      <MetadataEditModal song={editingSong} onClose={() => setEditingSong(null)} />
    </div>
  );
}
