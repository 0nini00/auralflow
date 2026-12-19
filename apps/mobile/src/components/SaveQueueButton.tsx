import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View, StyleSheet } from 'react-native';
import type { MusicInfo } from '@lx/core';
import type { ThemePalette } from '@/stores/themeStore';
import { Button } from '@/components/ui/Button';
import { showToast } from '@/components/ui/Toast';
import { sheet } from '@/theme/sheetTokens';
import { radius } from "@/theme/tokens";

export function SaveQueueButton({ queue, palette }: { queue: MusicInfo[]; palette: ThemePalette }) {
  const [songs, setSongs] = useState<MusicInfo[] | null>(null);
  const [name, setName] = useState('播放队列');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const close = () => { if (!saving.current) setSongs(null); };
  const save = async () => {
    if (!songs || !name.trim() || saving.current) return;
    saving.current = true;
    setBusy(true); setError('');
    try {
      const { usePlaylistStore } = await import('@/stores/playlistStore');
      await usePlaylistStore.getState().createLocalPlaylistWithSongs({ name: name.trim(), songs });
      setSongs(null); showToast(`已保存为「${name.trim()}」`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { saving.current = false; setBusy(false); }
  };
  return <>
    <Button label="保存为歌单" size="small" variant="ghost" disabled={!queue.length} onPress={() => { setSongs([...queue]); setError(''); }} />
    <Modal visible={songs !== null} transparent statusBarTranslucent onRequestClose={close} animationType="fade">
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.center}>
          <View style={[styles.card, { backgroundColor: palette.surface }]} accessibilityViewIsModal>
            <Text style={[styles.title, { color: palette.text }]}>保存播放队列</Text>
            <Text style={{ color: palette.textMuted }}>保存打开时的 {songs?.length ?? 0} 首歌曲</Text>
            <TextInput accessibilityLabel="歌单名称" value={name} onChangeText={setName} maxLength={100} editable={!busy}
              style={[styles.input, { color: palette.text, borderColor: palette.border }]} />
            {!!error && <Text accessibilityRole="alert" style={{ color: palette.dangerInk }}>{error}</Text>}
            <View style={styles.actions}><Button label="取消" variant="secondary" disabled={busy} onPress={close} />
              <Button label="保存" loading={busy} disabled={busy || !name.trim()} onPress={() => void save()} /></View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  </>;
}
const styles = StyleSheet.create({ overlay: { flex: 1, backgroundColor: sheet.scrim },
  center: { flexGrow: 1, justifyContent: 'center', padding: 24 }, card: { borderRadius: 20, padding: 20, gap: 12 },
  title: { fontSize: 20, fontWeight: '700' }, input: { borderWidth: 1, borderRadius: radius.md, padding: 12, fontSize: 15 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 } });
