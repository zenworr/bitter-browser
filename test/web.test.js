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
      return ['https://example.org/a?q=1#test', 'chrome://settings', 'https://example.com/'].map((url, i) => ({
        url,
        type: 'page',
        tabId: i + 1,
        title: 'T',
      }));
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
const { run: dispatch } = await import('../extension/web.js');
const run = (m, check, deadline = Date.now() + 12000) => dispatch(m, check, deadline);
const send = (action, tab) => run({ action, tab }, () => {});
test('only normal web tabs, without queries or fragments', async () => {
  assert.deepEqual((await send('list')).items, [{ tab: 1, title: 'T', url: 'https://example.org/a' }]);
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

test('page text and large selections page without loss or oversized replies', async (t) => {
  const { runInNewContext } = await import('node:vm');
  const body = 'a'.repeat(11999) + '🍏' + '\u0001'.repeat(20000);
  const nodes = Array.from({ length: 200 }, (_, i) => ({
    id: String(i),
    localName: 'p',
    innerText: 'x'.repeat(1100),
    getAttribute: () => null,
  }));
  const document = { body: { innerText: body }, querySelectorAll: () => nodes };
  t.mock.method(chrome.debugger, 'sendCommand', async (_, method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { url: 'https://example.org/' } } };
    if (method === 'Page.createIsolatedWorld') {
      assert.equal(params.worldName, 'bitter-browser');
      return { executionContextId: 1 };
    }
    assert.equal(params.contextId, 1);
    return {
      result: { value: runInNewContext(params.expression, { document, location: { protocol: 'https:' } }) },
    };
  });
  const read = async (offset, selector) => {
    const data = await run({ action: 'read', tab: 1, offset, selector, limit: 200 }, () => {});
    assert.ok(JSON.stringify({ data }).length < 40000);
    return data;
  };
  let offset = 0,
    text = '';
  do {
    const page = await read(offset);
    assert.ok(page.text.isWellFormed());
    text += page.text;
    offset = page.next;
  } while (offset);
  assert.equal(text, body);
  const ids = [];
  do {
    const page = await read(offset, 'p');
    assert.equal(page.count, 200);
    assert.ok(page.items.every((item) => item.truncated && item.text.length === 1000));
    ids.push(...page.items.map((item) => item.id));
    offset = page.next;
  } while (offset);
  assert.deepEqual(
    ids,
    nodes.map((n) => n.id),
  );
});

test('tab pages are stable, bounded and omit private tabs', async (t) => {
  const tabs = Array.from({ length: 60 }, (_, id) => ({ id, incognito: id % 2 === 0 }));
  t.mock.method(chrome.tabs, 'query', async () => tabs);
  t.mock.method(chrome.debugger, 'getTargets', async () =>
    tabs.toReversed().map(({ id }) => ({
      type: 'page',
      tabId: id,
      title: 'tab',
      url: 'https://example.org/?private',
    })),
  );
  const first = await send('list');
  assert.equal(first.count, 30);
  assert.equal(first.next, 20);
  const rest = await run({ action: 'list', offset: first.next }, () => {});
  assert.equal(rest.next, undefined);
  assert.deepEqual(
    [...first.items, ...rest.items].map((t) => t.tab),
    Array.from({ length: 30 }, (_, i) => 2 * i + 1),
  );
});

test('navigation invalidates pending input and screenshots', async (t) => {
  let load = 0;
  t.mock.method(chrome.debugger, 'sendCommand', async (_, method) => {
    if (method === 'Page.getFrameTree')
      return { frameTree: { frame: { url: 'https://example.org/', loaderId: ++load } } };
    if (method === 'Page.captureScreenshot') return { data: 'image' };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'Runtime.evaluate') return { result: { value: { x: 1, y: 1 } } };
    assert.fail(method);
  });
  for (const action of ['click', 'type', 'screenshot']) {
    await assert.rejects(
      run({ action, tab: 1, selector: 'a', text: 'xyz' }, () => {}),
      /navigated/,
    );
    assert.equal(calls.at(-1), 'detach');
  }
});

test('a stuck capture is detached once at its deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  t.mock.method(chrome.debugger, 'sendCommand', async (_, method) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { url: 'https://example.org/' } } };
    started.resolve();
    return pending.promise;
  });
  const detach = t.mock.method(chrome.debugger, 'detach', async () => pending.reject(Error('detached')));
  const shot = run({ action: 'screenshot', tab: 1 }, () => {}, 400);
  await started.promise;
  t.mock.timers.tick(300);
  await assert.rejects(shot, /detached/);
  assert.equal(detach.mock.callCount(), 1);
});
