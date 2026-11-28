const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoader, deferred, mobileRequire } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { act, create } = mobileRequire('react-test-renderer');
const session = { device: 'Windows', savedAt: Date.now(), queue: [{ name: 'Remote' }], currentIndex: 0, position: 42 };

async function fixture(t, read = async () => session) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const alerts = [], restored = [], uploaded = [];
  const load = createLoader({ react: React,
    'react-native': { View:'View',Text:'Text',Modal:'Modal',ScrollView:'ScrollView',StyleSheet:{ create:x=>x }, Alert:{alert:(...args)=>alerts.push(args)} },
    '@/services/playbackHandoff':{capturePlaybackHandoff:()=>session,restorePlaybackHandoff:async s=>restored.push(s)},
    '@/services/webdavSyncService':{downloadPlaybackHandoff:read,uploadPlaybackHandoff:async s=>uploaded.push(s)},
    './ui/Button':{Button:'Button'}, './settings/SettingsCard':{SettingsCard:'SettingsCard'},
  });
  const Component = load('src/components/PlaybackHandoffControls.tsx').PlaybackHandoffControls;
  let tree;
  await act(async()=>{tree=create(React.createElement(Component,{palette:{},disabled:false,prepare:async()=>true}));});
  t.after(async()=>{await act(async()=>tree.unmount());delete globalThis.IS_REACT_ACT_ENVIRONMENT;});
  const click=async label=>{await act(async()=>tree.root.findAllByType('Button').find(node=>node.props.label===label).props.onPress());};
  return {tree,alerts,restored,uploaded,click};
}

test('退出同步页后迟到的读取结果不能弹确认或改播放状态', async t=>{
  const gate=deferred();const h=await fixture(t,()=>gate.promise);
  await h.click('读取播放接续');await act(async()=>h.tree.unmount());
  await act(async()=>gate.resolve(session));
  assert.equal(h.alerts.length,0);
  assert.equal(h.restored.length,0);
});

test('预览由当前页面持有，卸载时关闭，旧确认按钮不能接续', async t=>{
  const h=await fixture(t);await h.click('读取播放接续');
  const preview=h.tree.root.findAllByType('Modal').find(node=>node.props.visible);
  assert.ok(preview,'接续预览应跟随页面生命周期');
  const confirm=h.tree.root.findAllByType('Button').find(node=>node.props.label==='恢复队列').props.onPress;
  await act(async()=>h.tree.unmount());await act(async()=>confirm());
  assert.equal(h.restored.length,0);
});

test('读取先预览，确认恢复一次；取消保留当前队列', async t=>{
  const h=await fixture(t);await h.click('读取播放接续');
  assert.equal(h.restored.length,0);
  await h.click('取消');assert.equal(h.restored.length,0);
  await h.click('读取播放接续');await h.click('恢复队列');
  assert.deepEqual(h.restored,[session]);
});
