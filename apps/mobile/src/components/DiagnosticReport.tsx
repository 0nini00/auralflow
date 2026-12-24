import React, { useState } from 'react';
import { Modal, Platform, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { buildDiagnosticReport } from '@lx/core';
import { readRecentLog } from '@/services/logger';
import { CURRENT_VERSION } from '@/services/mobileVersion';
import type { ThemePalette } from '@/stores/themeStore';
import { sheet } from '@/theme/sheetTokens';
import { Button } from './ui/Button';

export function DiagnosticReport({ palette }: { palette: ThemePalette }) {
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const prepare = async () => {
    setBusy(true); setError('');
    try { setReport(buildDiagnosticReport(CURRENT_VERSION, `${Platform.OS} ${Platform.Version}`, await readRecentLog())); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const share = async () => {
    if (!report) return;
    setBusy(true); setError('');
    try { await Share.share({ title: 'AuralFlow 诊断报告', message: report }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <View>
    <Button label="导出诊断报告" disabled={busy} onPress={() => void prepare()} />
    {!!error && !report && <Text accessibilityRole="alert" style={{ color: palette.dangerInk }}>{error}</Text>}
    <Modal visible={report !== null} transparent statusBarTranslucent animationType="fade" onRequestClose={() => { if (!busy) setReport(null); }}>
      <View style={styles.overlay}><View style={[styles.card, { backgroundColor: palette.surface }]} accessibilityViewIsModal>
        <Text style={[styles.title, { color: palette.text }]}>诊断报告预览</Text>
        <Text style={{ color: palette.textMuted }}>已隐藏识别出的凭据、地址和用户路径，检查内容后再分享。</Text>
        <ScrollView style={styles.content}><Text selectable style={{ color: palette.text, fontSize: 13 }}>{report}</Text></ScrollView>
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.dangerInk }}>{error}</Text>}
        <View style={styles.actions}><Button label="关闭" variant="secondary" disabled={busy} onPress={() => setReport(null)} />
          <Button label="分享报告" disabled={busy} onPress={() => void share()} /></View>
      </View></View>
    </Modal>
  </View>;
}
const styles = StyleSheet.create({ overlay: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: sheet.scrim },
  card: { padding: 20, gap: 12, borderRadius: 20, maxHeight: '85%' }, title: { fontSize: 20, fontWeight: '700' },
  content: { flexShrink: 1 }, actions: { flexDirection: 'row', gap: 12, justifyContent: 'flex-end' } });
