import { strict as assert } from 'node:assert';
import { test } from 'node:test';

// Exercise the real service worker across a restart without launching a browser.
test('only the popup can grant access; deadlines survive restarts and sleep', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  let listener,
    connected = false,
    onMessage;
  const stored = { until: -1 };
  const event = { addListener() {} };
  global.chrome = {
    tabs: { onRemoved: event },
    storage: { local: { get: async () => stored, set: async (obj) => Object.assign(stored, obj) } },
    action: { setBadgeText() {} },
    runtime: {
      onStartup: event,
      onInstalled: event,
      getURL: (path) => `chrome-extension://fixture/${path}`,
      onMessage: {
        addListener: (fn) => {
          listener = fn;
        },
      },
      connectNative() {
        connected = true;
        return {
          onMessage: {
            addListener: (fn) => {
              onMessage = fn;
            },
          },
          onDisconnect: event,
          disconnect() {
            connected = false;
          },
        };
      },
    },
  };
  const send = (action, ms) =>
    new Promise((resolve) => listener({ action, ms }, { url: chrome.runtime.getURL('popup.html') }, resolve));
  await import('../extension/switch.js');
  assert.equal((await send('get')).until, 0);
  assert.equal(listener({ action: 'on', ms: -1 }, { url: 'https://example.org' }, assert.fail), undefined);
  assert.equal(connected, false);
  assert.equal((await send('on', 5000)).until, 15000);
  assert.equal(connected, true);
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 14000 });
  connected = false;
  await import('../extension/switch.js?restart');
  assert.equal((await send('get')).until, 15000);
  assert.equal(connected, true);
  t.mock.timers.setTime(16000);
  await onMessage({ action: 'list' });
  assert.equal(connected, false);
  assert.equal(stored.webUntil, 0);
  await send('on', 1000);
  t.mock.timers.tick(1000);
  assert.equal(connected, false);
  await send('on', -1);
  t.mock.timers.tick(86400000);
  assert.equal(connected, true);
  await send('off');
  assert.equal(connected, false);
});
