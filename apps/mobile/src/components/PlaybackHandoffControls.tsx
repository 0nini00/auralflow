import React, { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { PlaybackHandoff } from '@lx/core';
import type { ThemePalette } from '@/stores/themeStore';
import { capturePlaybackHandoff, restorePlaybackHandoff } from '@/services/playbackHandoff';
import { uploadPlaybackHandoff, downloadPlaybackHandoff } from '@/services/webdavSyncService';
import { Button } from './ui/Button';
import { SettingsCard } from './settings/SettingsCard';
import { sheet } from '@/theme/sheetTokens';

export function PlaybackHandoffControls({ palette, disabled, prepare }: {
  palette: ThemePalette; disabled: boolean; prepare: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState<PlaybackHandoff | null>(null);
  const lifetime = useRef({ active: false });
  const running = useRef(false);
  const confirmation = useRef<((confirmed: boolean) => void) | null>(null);
  useEffect(() => {
    const owner = { active: true };
    lifetime.current = owner;
    return () => {
      owner.active = false;
      confirmation.current?.(false);
      confirmation.current = null;
    };
  }, []);
  const settle = (confirmed: boolean) => {
    if (!lifetime.current.active) return;
    const finish = confirmation.current;
    confirmation.current = null;
    setPreview(null);
    finish?.(confirmed);
  };
  const run = async (action: (active: () => boolean) => Promise<string>) => {
    const owner = lifetime.current;
    if (!owner.active || running.current || disabled) return;
    running.current = true; setBusy(true); setStatus('');
    try {
      if (!(await prepare()) || !owner.active) return;
      const message = await action(() => owner.active);
      if (owner.active) setStatus(message);
    } catch (cause) {
      if (owner.active) setStatus(cause instanceof Error ? cause.message : String(cause));
    } finally {
      running.current = false;
      if (owner.active) setBusy(false);
    }
  };
  const download = async (active: () => boolean) => {
    const session = await downloadPlaybackHandoff();
    if (!active()) return '';
    const confirmed = await new Promise<boolean>(resolve => {
      confirmation.current = resolve;
      setPreview(session);
    });
    if (!confirmed || !active()) return '已取消接续';
    await restorePlaybackHandoff(session);
    return '队列与进度已恢复，点击播放继续';
  };
  const song = preview?.queue[preview.currentIndex];
  return <SettingsCard><Text style={{ color: palette.text, fontSize: 20, fontWeight: '600' }}>跨设备接着听</Text>
    <Text style={{ color: palette.textMuted }}>手动传递在线歌曲队列与进度，不上传音频。读取后确认，保持暂停；本地文件与账号云盘暂不支持。</Text>
    <View style={styles.actions}>
      <Button label="上传播放接续" disabled={disabled || busy} onPress={() => void run(async () => {
        await uploadPlaybackHandoff(capturePlaybackHandoff()); return '已上传，可在另一台设备读取';
      })} />
      <Button label="读取播放接续" disabled={disabled || busy} onPress={() => void run(download)} />
    </View>{!!status && <Text accessibilityLiveRegion="polite" style={{ color: palette.text }}>{status}</Text>}
    <Modal visible={preview !== null} transparent statusBarTranslucent animationType="fade" onRequestClose={() => settle(false)}>
      <View style={styles.overlay}><View style={[styles.card, { backgroundColor: palette.surface }]} accessibilityViewIsModal>
        <Text style={[styles.title, { color: palette.text }]}>接续另一台设备</Text>
        <ScrollView><Text style={{ color: palette.text }}>{preview ? `${preview.device} · ${new Date(preview.savedAt).toLocaleString()}\n${song?.name} · ${Math.floor(preview.position)} 秒\n共 ${preview.queue.length} 首。确认后替换当前队列，保持暂停，点击播放继续。` : ''}</Text></ScrollView>
        <View style={styles.actions}><Button label="取消" variant="secondary" onPress={() => settle(false)} />
          <Button label="恢复队列" onPress={() => settle(true)} /></View>
      </View></View>
    </Modal>
  </SettingsCard>;
}
const styles = StyleSheet.create({ actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  overlay: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: sheet.scrim },
  card: { borderRadius: 20, padding: 20, gap: 12, maxHeight: '85%' }, title: { fontSize: 20, fontWeight: '600' } });
