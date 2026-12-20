import { strict as assert } from 'node:assert';
import { test } from 'node:test';

let removed;
const calls = [];
global.chrome = {
  tabs: {
    onRemoved: {
      addListener: (fn) => {
        removed = fn;
      },
    },
    onUpdated: { addListener() {}, removeListener() {} },
    async get(id) {
      return { id, status: 'complete', incognito: id === 3 };
    },
    async query() {
      return [1, 2, 3].map((id) => ({ id, incognito: id === 3 }));
    },
    async create(opts) {
      assert.equal(opts.active, false);
      return { id: 4 };
    },
    async remove(id) {
      removed(id);
    },
  },
  debugger: {
    async getTargets() {
      return ['https://example.org/a?q=1#test', 'chrome://settings', 'https://example.com/'].map(
        (url, i) => ({ url, type: 'page', tabId: i + 1, title: 'T' }),
      );
    },
    async attach() {
      calls.push('attach');
    },
    async detach() {
      calls.push('detach');
    },
    async sendCommand(_, method) {
      calls.push(method);
      return { frameTree: { frame: { url: 'chrome://settings' } } };
    },
  },
};
const { run } = await import('../extension/web.js');
const send = (action, tab) => run({ action, tab }, () => {});
test('only normal web tabs, without queries or fragments', async () => {
  assert.deepEqual(await send('list'), [{ tab: 1, title: 'T', url: 'https://example.org/a' }]);
  await assert.rejects(send('read', 3), /Private/);
  await assert.rejects(send('open'), /HTTP/);
  await assert.rejects(send('Runtime.evaluate', 1), /Unknown/);
  assert.deepEqual(calls, []);
});
test('access is rechecked and the debugger released on error', async () => {
  await assert.rejects(send('screenshot', 2), /HTTP/);
  assert.deepEqual(calls.splice(0), ['attach', 'Page.getFrameTree', 'detach']);
  let checks = 0;
  await assert.rejects(
    run({ action: 'click', tab: 1 }, () => {
      if (++checks > 1) throw Error('expired');
    }),
    /expired/,
  );
  assert.deepEqual(calls, ['attach', 'detach']);
});
test('only background tabs created here can be closed', async () => {
  await assert.rejects(send('close', 1), /Not a tab/);
  const { tab, ready } = await run({ action: 'open', url: 'https://example.org' }, () => {});
  assert.equal(ready, true);
  assert.equal(await send('close', tab), 'closed');
  await assert.rejects(send('close', tab), /Not a tab/);
});
