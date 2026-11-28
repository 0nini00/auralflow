import { expect, it } from 'vitest';
import * as core from './index';

it('诊断内容移除凭据、URL、系统路径及邮箱，不修改原始日志', () => {
  const raw = 'Authorization: Bearer very-secret\nCookie: MUSIC_U=private\n{"password":"hunter2"}\n' +
    'GET https://user:pass@example.com/path?token=private\nC:\\Users\\alice\\Music\\secret.mp3\n/data/user/0/app/files/secret.log\nmail alice@example.com\n[ERROR] WebGL context lost';
  const clean = core.redactDiagnosticText(raw);
  for (const secret of ['very-secret', 'MUSIC_U', 'hunter2', 'example.com', 'alice', 'secret.mp3', '/data/user']) expect(clean).not.toContain(secret);
  expect(clean).toContain('WebGL context lost');
  expect(raw).toContain('hunter2');
});
it('JSON多行凭据和换行Header不泄露下一行值', () => {
  const clean = core.redactDiagnosticText('"password":\n"private-value"\nAuthorization:\n Bearer private2\n正常错误');
  expect(clean).not.toContain('private');
  expect(clean).toContain('正常错误');
});

it.each(['"credential":\n"opaque-123"', '密钥：\nopaque-456', '"username":\n"alice"'])('跨行字段与单行共用脱敏规则：%s', raw => {
  const clean = core.redactDiagnosticText(`${raw}\n[ERROR] unavailable`);
  expect(clean).not.toMatch(/opaque|alice/);
  expect(clean).toContain('[ERROR] unavailable');
});

it('诊断导出按完整日志事件脱敏，多行凭据对象不留下内层值', () => {
  const log = '2026-11-28T08:00:00.000Z [ERROR] 接口失败\n{\n"credential": {\n"value": "opaque-value"\n}\n}\n' +
    '2026-11-28T08:00:01.000Z [WARN] WebGL context lost\n';
  const report = core.buildDiagnosticReport('1.0.8', 'Android', log);
  expect(report).not.toContain('opaque-value');
  expect(report).toContain('WebGL context lost');
});

it('日志尾部起点位于事件中间时不导出缺失头部的孤立内容', () => {
  const log = '"value": "orphan-private"\n}\n[2026-11-28][08:00:01][WARN][webview] safe error\n';
  const report = core.buildDiagnosticReport('1.0.8', 'Windows', log);
  expect(report).not.toContain('orphan-private');
  expect(report).toContain('safe error');
});

it('未知或全被截断的日志明确提示，不将孤立内容当作可分享日志', () => {
  expect(core.buildDiagnosticReport('1.0.8', 'Android', 'unlabelled-private-value')).not.toContain('unlabelled-private-value');
  expect(core.buildDiagnosticReport('1.0.8', 'Android', 'unlabelled-private-value')).toContain('未找到完整日志事件');
  expect(core.buildDiagnosticReport('1.0.8', 'Android', '暂无运行日志')).toContain('暂无运行日志');
});
