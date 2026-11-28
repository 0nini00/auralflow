import React, { useCallback, useEffect, useState } from "react";
import { Alert } from "react-native";
import type { MusicInfo } from "@lx/core";

import { HistorySection } from "@/components/HistorySection";
import { PlaybackErrorState } from "@/components/PlaybackErrorState";
import { ScreenScaffold, ScreenScrollView } from "@/components/ScreenScaffold";
import { ErrorState, LoadingState } from "@/components/ScreenState";
import { logger } from "@/services/logger";
import { playQueue } from "@/services/playerService";
import { runPlaybackUiAction } from "@/services/playbackUiAction";
import { useHistoryStore } from "@/stores/historyStore";

/** 从我的或存储设置进入，返回由根栈处理，不改变曲库分区。 */
export function HistoryScreen() {
  const entries = useHistoryStore(state => state.entries);
  const loading = useHistoryStore(state => state.loading);
  const error = useHistoryStore(state => state.error);
  const loadHistory = useHistoryStore(state => state.loadHistory);
  const removeFromHistory = useHistoryStore(state => state.removeFromHistory);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const reload = useCallback(() => {
    void loadHistory().catch(cause => logger.warn("[历史] 读取播放历史失败", cause));
  }, [loadHistory]);
  useEffect(reload, [reload]);

  const play = useCallback(async (songs: MusicInfo[], index: number) => {
    setPlaybackError(null);
    const result = await runPlaybackUiAction(() => playQueue(songs, index));
    if (!result.ok) setPlaybackError(result.message);
  }, []);
  const remove = useCallback((song: MusicInfo, dayStart: number) => {
    void removeFromHistory(song.id, song.source, dayStart).catch(cause => {
      Alert.alert("移除历史失败", cause instanceof Error ? cause.message : String(cause));
    });
  }, [removeFromHistory]);

  return (
    <ScreenScaffold>
      <ScreenScrollView>
        <PlaybackErrorState message={playbackError} onDismiss={() => setPlaybackError(null)} />
        {error ? <ErrorState message={error} onRetry={reload} />
          : loading && entries.length === 0 ? <LoadingState label="正在读取播放历史" />
          : <HistorySection entries={entries} onPlay={play} onDelete={remove} />}
      </ScreenScrollView>
    </ScreenScaffold>
  );
}
