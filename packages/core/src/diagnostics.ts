const SENSITIVE_FIELDS = 'authorization|cookie|password|passwd|token|secret|credential|api[-_]?key|private[-_ ]?key|bearer|username|email|密码|凭证|密钥|用户名|账号';
const SENSITIVE = new RegExp(SENSITIVE_FIELDS, 'i');
const MULTILINE_SENSITIVE = new RegExp(`((?:${SENSITIVE_FIELDS})["']?\\s*[:=：]\\s*)\\r?\\n[^\\r\\n]*`, 'gi');
// 与移动 logger.formatLine、桌面 tauri-plugin-log 的时间/级别前缀保持一致。
const LOG_RECORD_START = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z \[(?:TRACE|DEBUG|INFO|WARN|ERROR)\]|\[\d{4}-\d{2}-\d{2}\]\[\d{2}:\d{2}:\d{2}\]\[(?:TRACE|DEBUG|INFO|WARN|ERROR)\])/;

/** 导出副本上脱敏，原日志不改写；含凭据字段的整行省略，保留错误类别和时间。 */
export function redactDiagnosticText(text: string): string {
  const joined = text.replace(MULTILINE_SENSITIVE, '$1[已隐藏]');
  return joined.split(/\r?\n/).map(line => {
    if (SENSITIVE.test(line)) return '[含敏感字段的日志已省略]';
    return line
      .replace(/\b(?:https?|file|content|asset):[^\s<>"']+/gi, '[地址已隐藏]')
      .replace(/[A-Za-z]:[\\/][^\r\n<>"']*/g, '[路径已隐藏]')
      .replace(/(?:\\\\|\/(?:data|storage|sdcard|Users|home|tmp|var)\/)[^\r\n<>"']*/g, '[路径已隐藏]')
      .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[邮箱已隐藏]');
  }).join('\n');
}

export function buildDiagnosticReport(version: string, platform: string, log: string, now = Date.now()): string {
  const safe = redactLogRecords(log).split('\n').slice(-100).join('\n');
  return `AuralFlow 诊断报告\n版本：${redactDiagnosticText(version)}\n平台：${redactDiagnosticText(platform)}\n生成时间：${new Date(now).toISOString()}\n\n最近日志（最多 100 行，已脱敏）\n${safe}`;
}

function redactLogRecords(log: string): string {
  if (log.trim() === '暂无运行日志') return log.trim();
  const records: string[] = [];
  let record: string[] = [];
  let clipped = false;
  for (const line of log.split(/\r?\n/)) {
    if (LOG_RECORD_START.test(line)) {
      if (record.length) records.push(record.join('\n'));
      record = [line];
    } else if (record.length) record.push(line);
    else if (line.trim()) clipped = true;
  }
  if (record.length) records.push(record.join('\n'));
  if (!records.length) return '[未找到完整日志事件，已省略截断或未知格式的内容]';
  // 凭据可能是跨行对象/数组；整条事件一起省略，不能只去掉键而留下值。
  const safe = records.map(entry => SENSITIVE.test(entry) ? '[含敏感字段的日志记录已省略]' : redactDiagnosticText(entry));
  if (clipped) safe.unshift('[日志起点位于事件中间，已省略不完整片段]');
  return safe.join('\n');
}
