import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

const event = () => ({
  addListener(fn) {
    this.fire = fn;
  },
});
let generation = 0;

// Run the worker and debugger bridge together, mocking only browser APIs.
async function worker(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  t.after(() => delete global.chrome);
  const stored = { until: -1, webUntil: -1 };
  const ports = [];
  const attached = [],
    detached = [];
  const runtime = {
    id: 'fixture',
    getURL: (path) => `chrome-extension://fixture/${path}`,
    onStartup: event(),
    onInstalled: event(),
    onMessage: event(),
    connectNative() {
      const port = {
        onMessage: event(),
        onDisconnect: event(),
        replies: [],
        postMessage(msg) {
          this.replies.push(msg);
        },
        disconnect() {
          this.closed = true;
        },
        request(request, deadline = Date.now() + 12000, id = 1) {
          return this.onMessage.fire({ id, deadline, request });
        },
      };
      ports.push(port);
      return port;
    },
  };
  const local = {
    get: async () => ({ ...stored }),
    set: async (obj) => Object.assign(stored, obj),
    remove: async (key) => delete stored[key],
  };
  global.chrome = {
    runtime,
    storage: { local },
    action: { setBadgeText() {} },
    tabs: { create: async ({ url }) => ({ id: 7, url }) },
    debugger: {
      onEvent: event(),
      onDetach: event(),
      getTargets: async () => [{ tabId: 7, url: 'https://example.org/' }],
      attach: async (target) => attached.push(target),
      detach: async (target) => detached.push(target),
    },
  };
  const popup = { id: runtime.id, url: runtime.getURL('popup.html') };
  const send = (action, ms) => new Promise((resolve) => runtime.onMessage.fire({ action, ms }, popup, resolve));
  const start = () => import(`../extension/switch.js?worker=${++generation}`);
  await start();
  await runtime.onInstalled.fire({ reason: 'update' });
  return { stored, ports, runtime, local, attached, detached, popup, send, start };
}

const off = { status: 'off', until: 0 };
const create = { method: 'tabs.create', params: [{ url: 'https://example.org/' }] };

test('upgrade discards unlimited web access once; deadlines survive restarts and sleep', async (t) => {
  const { stored, ports, runtime, send, start } = await worker(t);
  assert.deepEqual(await send('get'), off);
  assert.equal(ports.length, 0);
  assert.equal(Object.hasOwn(stored, 'webUntil'), false);
  assert.equal(stored.debugUntil, 0);
  assert.deepEqual(await send('on', 5000), { status: 'connecting', until: 15000 });
  await ports[0].onMessage.fire({ ready: 3 });
  assert.deepEqual(await send('get'), { status: 'on', until: 15000 });
  await ports[0].request(create, Date.now());
  assert.deepEqual(ports[0].replies, [[1, { error: 'Browser request timed out' }]]);

  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 14000 });
  await start();
  await runtime.onStartup.fire();
  await runtime.onInstalled.fire({ reason: 'update' });
  assert.equal(ports.length, 2);
  assert.equal((await send('get')).until, 15000);
  await ports[1].onMessage.fire({ ready: 3 });
  t.mock.timers.setTime(16000);
  await ports[1].request(create);
  assert.deepEqual(ports[1].replies, []);
  assert.equal(ports[1].closed, true);
  assert.equal(stored.debugUntil, 0);
  await send('on', 1000);
  t.mock.timers.tick(1000);
  assert.equal(ports[2].closed, true);
  assert.deepEqual(await send('get'), off);
  await send('on', -1);
  await ports[3].onMessage.fire({ ready: 3 });
  t.mock.timers.tick(86400000);
  assert.deepEqual(await send('get'), { status: 'on', until: -1 });
  await send('off');
  await start();
  assert.deepEqual(await send('get'), off);
  assert.equal(ports.length, 4);
});

test('only the toolbar popup can grant access, not a tab or a socket request', async (t) => {
  const { runtime, popup, send, ports, stored } = await worker(t);
  const grant = { action: 'on', ms: -1 };
  const denied = (sender) => assert.equal(runtime.onMessage.fire(grant, sender, assert.fail), undefined);
  denied({ ...popup, url: 'https://example.org/' });
  denied({ ...popup, id: 'other' });
  await send('on', 5000);
  const [port] = ports;
  await port.onMessage.fire({ ready: 3 });
  await port.request({ method: 'tabs.create', params: [{ url: popup.url }] });
  const tab = port.replies[0][1].data;
  assert.deepEqual(tab, { id: 7, url: popup.url });
  denied({ ...popup, tab });
  await port.request({ method: 'on', ...grant }, undefined, 2);
  assert.ok(port.replies[1][1].error);
  assert.equal(stored.debugUntil, 15000);
  assert.equal((await send('get')).until, 15000);
  await send('off');
  denied({ ...popup, tab });
  await port.request({ method: 'on', ...grant }, undefined, 2);
  assert.equal(port.replies.length, 2);
  assert.deepEqual(await send('get'), off);
  assert.equal(ports.length, 1);
});

for (const reason of ['Off', 'native disconnect']) {
  test(`${reason} detaches the debugger and drops pending replies across regrant`, async (t) => {
    const { send, ports, stored, attached, detached } = await worker(t);
    await send('on', -1);
    const [port] = ports;
    await port.onMessage.fire({ ready: 3 });
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    chrome.debugger.sendCommand = (target, method) => {
      started.resolve({ target, method });
      return pending.promise;
    };
    const command = port.request({ tabId: 7, method: 'Runtime.enable' });
    assert.deepEqual(await started.promise, { target: { tabId: 7 }, method: 'Runtime.enable' });
    assert.deepEqual(attached, [{ tabId: 7 }]);
    assert.deepEqual(detached, []);
    const tab = Promise.withResolvers();
    chrome.tabs.create = () => tab.promise;
    const opening = port.request(create, undefined, 2);
    if (reason === 'Off') {
      assert.deepEqual(await send('off'), off);
      assert.equal(port.closed, true);
    } else {
      port.onDisconnect.fire();
      assert.deepEqual(await send('get'), { status: 'error', until: 0 });
    }
    await setImmediate();
    assert.deepEqual(detached, attached);
    assert.equal(stored.debugUntil, 0);
    await send('on', 5000);
    await ports[1].onMessage.fire({ ready: 3 });
    port.onDisconnect.fire();
    tab.reject(Error('Cancelled'));
    pending.resolve({});
    await Promise.all([command, opening]);
    assert.deepEqual(port.replies, []);
    assert.deepEqual(ports[1].replies, []);
    assert.deepEqual(await send('get'), { status: 'on', until: 15000 });
    await send('off');
  });
}

test('a delayed grant cannot undo Off; old native handshakes fail closed', async (t) => {
  const { send, ports, stored, local } = await worker(t);
  const saved = Promise.withResolvers();
  local.set = (obj) => {
    Object.assign(stored, obj);
    if (obj.debugUntil) return saved.promise;
  };
  const delayed = send('on', -1);
  await send('off');
  saved.resolve();
  assert.deepEqual(await delayed, off);
  assert.equal(ports.length, 0);
  assert.equal(stored.debugUntil, 0);
  for (const ready of [2, true, undefined]) {
    await send('on', -1);
    const port = ports.at(-1);
    if (ready) await port.onMessage.fire({ ready });
    else await port.request(create);
    assert.equal(port.closed, true);
    assert.deepEqual(await send('get'), { status: 'error', until: 0 });
    assert.equal(stored.debugUntil, 0);
  }
});
