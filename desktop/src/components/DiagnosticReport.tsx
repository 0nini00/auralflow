import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { buildDiagnosticReport } from '@lx/core';
import { readRecentLog } from '@lx/tauri-bridge';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { readAppVersion } from '@/services/updateService';
import { useDialogFocus } from '@/hooks/useDialogFocus';

export function DiagnosticReport() {
  const [report, setReport] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  useDialogFocus({ open: report !== null, containerRef: dialog, onClose: () => { if (!busy) setReport(null); } });
  const prepare = async () => {
    setBusy(true); setError('');
    try { const [version, log] = await Promise.all([readAppVersion(), readRecentLog()]); setReport(buildDiagnosticReport(version, 'Windows', log)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const exportReport = async () => {
    if (!report) return;
    setBusy(true); setError('');
    try { const target = await save({ defaultPath: 'AuralFlow-diagnostics.txt', filters: [{ name: '文本报告', extensions: ['txt'] }] });
      if (target) { await writeTextFile(target, report); setReport(null); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <div><button className="af-settings-small-button" disabled={busy} onClick={() => void prepare()}>导出诊断报告</button>
    {error && !report && <p role="alert">{error}</p>}
    {report !== null && createPortal(<div className="af-dialog-overlay"><div ref={dialog} className="af-dialog" role="dialog" aria-modal="true" aria-labelledby={id}>
      <h2 id={id}>诊断报告预览</h2><p>已隐藏识别出的凭据、网络地址和用户路径。请检查内容后保存并自行分享。</p>
      <textarea aria-label="脱敏诊断报告" readOnly value={report} style={{ width: '100%', height: 240 }} />
      {error && <p role="alert">{error}</p>}
      <div className="af-dialog-actions"><button className="af-btn-secondary" disabled={busy} onClick={() => setReport(null)}>取消</button>
        <button className="af-btn-primary" disabled={busy} onClick={() => void exportReport()}>保存报告</button></div>
    </div></div>, document.body)}</div>;
}
