import { strict as assert } from 'node:assert';
import { test } from 'node:test';

const tab = { tabId: 7 };
const targets = [{ ...tab, id: 'page', url: 'https://example.org/' }];

async function fixture(t) {
  const attached = [];
  const detached = [];
  const api = {
    onEvent: { addListener: (fn) => (api.event = fn) },
    onDetach: { addListener: (fn) => (api.disconnect = fn) },
    getTargets: async () => targets,
    attach: async (target) => attached.push(target),
    detach: async (target) => detached.push(target),
    sendCommand: async (...args) => args,
  };
  global.chrome = {
    runtime: { getURL: (path) => `chrome-extension://fixture/${path}` },
    tabs: { move: async (...args) => args },
    debugger: api,
  };
  const { run, detachAll } = await import(`../extension/debugger.js?${encodeURIComponent(t.name)}`);
  const send = (request) => run(request, () => {}, Date.now() + 1000);
  return { send, detachAll, api, attached, detached };
}

test('arbitrary debugger commands preserve child sessions and nested parameters', async (t) => {
  const { send, attached } = await fixture(t);
  const target = { targetId: 'page', sessionId: 'child' };
  const method = 'Fixture.newCommand';
  const params = { args: [{ value: { method: 'inner', params: [false, 0, null] } }] };
  assert.deepEqual(await send({ ...target, method, params }), [target, method, params]);
  assert.deepEqual(attached, [{ targetId: 'page' }]);
});

test('a tab and its target ID address the same debugger', async (t) => {
  const { send, attached, detached } = await fixture(t);
  const use = (target) => send({ ...target, method: 'Runtime.enable' });
  const [a, b] = await Promise.all([use(tab), use({ targetId: 'page' })]);
  assert.deepEqual(a, b);
  assert.equal(attached.length, 1);
  await send({ targetId: 'page', method: 'debugger.detach' });
  assert.deepEqual(detached, attached);
  await use(tab);
  assert.equal(attached.length, 2);
});

test('target discovery and positional tabs calls need no attachment', async (t) => {
  const { send, attached } = await fixture(t);
  assert.deepEqual(await send({ method: 'debugger.getTargets' }), targets);
  const params = [[7, 8], { index: -1 }];
  assert.deepEqual(await send({ method: 'tabs.move', params }), params);
  await assert.rejects(send({ method: 'tabs.move', params: {} }), /array/);
  assert.deepEqual(attached, []);
});

test('concurrent commands share an attachment without blocking resume', async (t) => {
  const { send, api, attached, detached } = await fixture(t);
  const paused = Promise.withResolvers();
  api.sendCommand = async (_, method) => {
    if (method === 'Runtime.evaluate') return paused.promise;
    if (method === 'Debugger.resume') paused.resolve(42);
  };
  const result = send({ ...tab, method: 'Runtime.evaluate' });
  await send({ ...tab, method: 'Debugger.resume' });
  assert.equal(await result, 42);
  await send({ ...tab, method: 'Runtime.enable' });
  assert.deepEqual(attached, [tab]);
  assert.deepEqual(detached, []);
});

test('event cursors are independent and report lost events on overflow', async (t) => {
  const { send, api } = await fixture(t);
  const read = (after) => send({ ...tab, method: 'debugger.events', params: { after } });
  await send({ ...tab, method: 'Runtime.enable' });
  const emit = (i) => api.event({ ...tab, sessionId: 'child' }, 'Fixture.tick', { i });
  emit(0);
  const first = await read();
  assert.deepEqual(first.events, [{ method: 'Fixture.tick', params: { i: 0 }, sessionId: 'child' }]);
  assert.deepEqual(await read(), first);
  assert.deepEqual(await read(first.next), { events: [], next: first.next, dropped: 0 });
  for (let i = 1; i < 1100; i++) emit(i);
  const { events, next, dropped } = await read(first.next);
  assert.equal(next.offset, 1100);
  assert.ok(dropped > 0);
  assert.equal(events.length + dropped, next.offset - first.next.offset);
  assert.equal(events[0].params.i, first.next.offset + dropped);
  assert.equal(events.at(-1).params.i, next.offset - 1);
});

test('polling never reattaches or reuses a stale cursor', async (t) => {
  const { send, api, attached } = await fixture(t);
  const request = { ...tab, method: 'debugger.events' };
  await send({ ...tab, method: 'Runtime.enable' });
  api.event(tab, 'Debugger.paused', {});
  const { next } = await send(request);
  api.disconnect(tab, 'canceled_by_user');
  await assert.rejects(send(request), /not attached/);
  assert.deepEqual(attached, [tab]);
  await send({ ...tab, method: 'Runtime.enable' });
  api.event(tab, 'Debugger.paused', {});
  await assert.rejects(send({ ...request, params: { after: next } }), /expired/);
  assert.deepEqual(attached, [tab, tab]);
});

test('detach during discovery cancels pending dispatch through either ID', async (t) => {
  const { send, api, detached } = await fixture(t);
  const discovery = Promise.withResolvers();
  api.getTargets = () => discovery.promise;
  api.sendCommand = t.mock.fn();
  const pending = send({ ...tab, method: 'Runtime.enable' });
  const closing = send({ targetId: 'page', method: 'debugger.detach' });
  discovery.resolve(targets);
  await assert.rejects(pending, /detach/i);
  await closing;
  assert.equal(api.sendCommand.mock.callCount(), 0);
  assert.deepEqual(detached, [tab]);
});

test('switching off during attach releases the late attachment without sending', async (t) => {
  const { send, api, detachAll, detached } = await fixture(t);
  const attaching = Promise.withResolvers();
  const finish = Promise.withResolvers();
  api.attach = () => {
    attaching.resolve();
    return finish.promise;
  };
  api.sendCommand = t.mock.fn();
  const pending = send({ ...tab, method: 'Runtime.enable' });
  await attaching.promise;
  detachAll();
  finish.resolve();
  await assert.rejects(pending, /detach/i);
  assert.equal(api.sendCommand.mock.callCount(), 0);
  assert.deepEqual(detached, [tab]);
});

test('a command deadline detaches the debugger to interrupt pending work', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { send, api, detached } = await fixture(t);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  api.sendCommand = () => {
    started.resolve();
    return reply.promise;
  };
  api.detach = async (target) => {
    detached.push(target);
    reply.reject(Error('Debugger detached'));
  };
  const pending = send({ ...tab, method: 'Runtime.evaluate' });
  await started.promise;
  assert.deepEqual(detached, []);
  t.mock.timers.tick(1000);
  await assert.rejects(pending, /detached/);
  assert.deepEqual(detached, [tab]);
});
