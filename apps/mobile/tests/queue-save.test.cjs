const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoader, mobileRequire } = require('./helpers/loadTs.cjs');
const React = mobileRequire('react');
const { create, act } = mobileRequire('react-test-renderer');
test('保存队列保留打开时快照，失败保留输入供重试', async t => {
  const calls = []; const toast = []; let fail = true;
  const loader = createLoader({ react: React, 'react-native': { View:'View',Text:'Text',TextInput:'TextInput',Modal:'Modal',ScrollView:'ScrollView',KeyboardAvoidingView:'KeyboardAvoidingView',Platform:{OS:'android'},StyleSheet:{create:x=>x}},
    '@/components/ui/Button': { Button:'Button' }, '@/components/ui/Toast':{showToast:x=>toast.push(x)},
    '@/stores/playlistStore': { usePlaylistStore: { getState: () => ({
      createLocalPlaylistWithSongs: async input => { calls.push(input); if (fail) throw new Error('disk full'); },
    }) } },
  });
  const { SaveQueueButton } = loader('src/components/SaveQueueButton.tsx');
  const queue = [{id:'a',source:'wy',name:'A'}];
  let tree; await act(async()=>{tree=create(React.createElement(SaveQueueButton,{queue,palette:{}}));});
  t.after(()=>act(()=>tree.unmount()));
  const click=async label=>{await act(async()=>tree.root.findAllByType('Button').find(node=>node.props.label===label).props.onPress());};
  await click('保存为歌单');
  await act(async()=>tree.update(React.createElement(SaveQueueButton,{queue:[{id:'b',name:'B'}],palette:{}})));
  await click('保存');
  assert.match(JSON.stringify(tree.toJSON()),/disk full/);
  assert.equal(calls[0].songs[0].id,'a');
  assert.equal(toast.length,0);
  fail=false;await click('保存');assert.equal(toast.length,1);
});

test('同一拍重复点击保存只创建一份歌单', async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const load = createLoader({ react: React,
    'react-native': { View:'View',Text:'Text',TextInput:'TextInput',Modal:'Modal',ScrollView:'ScrollView',KeyboardAvoidingView:'KeyboardAvoidingView',Platform:{OS:'android'},StyleSheet:{create:x=>x} },
    '@/components/ui/Button': { Button:'Button' }, '@/components/ui/Toast':{showToast() {}},
    '@/stores/playlistStore': { usePlaylistStore: { getState: () => ({
      createLocalPlaylistWithSongs: async input => { calls.push(input); await gate; },
    }) } },
  });
  const SaveQueueButton=load('src/components/SaveQueueButton.tsx').SaveQueueButton;
  let tree;
  await act(async()=>{tree=create(React.createElement(SaveQueueButton,{queue:[{id:'a',name:'A'}],palette:{}}));});
  t.after(async()=>{finish();await act(async()=>tree.unmount());delete globalThis.IS_REACT_ACT_ENVIRONMENT;});
  await act(async()=>tree.root.findAllByType('Button').find(node=>node.props.label==='保存为歌单').props.onPress());
  const save=tree.root.findAllByType('Button').find(node=>node.props.label==='保存').props.onPress;
  await act(async()=>{save();save();});
  assert.equal(calls.length,1);
  await act(async()=>finish());
});
