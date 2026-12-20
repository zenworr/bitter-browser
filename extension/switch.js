import { run } from './web.js';
let port, timer;
let revision = 0;
const badge = (text) => chrome.action.setBadgeText({ text });
// A native messaging port keeps the worker alive. Recheck the absolute
// deadline on every request and after startup, even if a timer was suspended.
let until = 0;
let status = 'off';
const valid = (t) => t === -1 || (Number.isSafeInteger(t) && t > Date.now());
const allowed = (p) => p === port && !!p && valid(until);
function stop(error = false) {
  revision++;
  clearTimeout(timer);
  const old = port;
  port = null;
  until = 0;
  old?.disconnect();
  status = error ? 'error' : 'off';
  badge(error ? 'ERR' : 'OFF');
  return chrome.storage.local.set({ webUntil: 0 });
}
function schedule() {
  clearTimeout(timer);
  if (!valid(until)) return stop();
  if (until !== -1) timer = setTimeout(schedule, Math.min(60000, until - Date.now()));
}
function connect(deadline) {
  if (!valid(deadline)) return stop();
  until = deadline;
  schedule();
  if (port) return;
  status = 'connecting';
  badge('…');
  const p = (port = chrome.runtime.connectNative('org.bitter_browser.host'));
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port === p) stop(true);
  });
  p.onMessage.addListener(async (m) => {
    if (p !== port) return;
    if (!allowed(p)) return stop();
    if (m.ready) {
      if (m.ready !== 2) return stop(true);
      status = 'on';
      return badge('ON');
    }
    const { id, request, deadline } = m;
    if (!request || !Number.isSafeInteger(deadline)) return stop(true);
    const check = () => {
      if (!allowed(p) || Date.now() >= deadline) throw Error('Browser request expired');
    };
    let reply;
    try {
      check();
      const value = await run(request, check, deadline);
      check();
      reply = request.action === 'screenshot' ? { image: value } : { data: value };
      if (reply.image?.length > 1900000) throw Error('Screenshot too large. Reduce the viewport.');
    } catch (e) {
      const timeout = 'Browser timed out. Check the tab before repeating the action.';
      reply = { error: Date.now() >= deadline ? timeout : String(e.message || e).slice(0, 512) };
    }
    if (allowed(p)) p.postMessage([id, reply]);
  });
}
const ready = chrome.storage.local.get('webUntil').then(({ webUntil }) => connect(webUntil));
chrome.runtime.onStartup.addListener(() => ready);
chrome.runtime.onInstalled.addListener(() => ready);
chrome.runtime.onMessage.addListener((m, s, respond) => {
  if (s.url !== chrome.runtime.getURL('popup.html')) return;
  ready
    .then(async () => {
      if (m.action === 'off') await stop();
      if (m.action === 'on') {
        const ms = m.ms;
        if (ms !== -1 && (!Number.isSafeInteger(ms) || ms < 1000 || ms > 315360000000))
          throw Error('Invalid duration');
        const deadline = ms === -1 ? -1 : Date.now() + ms;
        const current = ++revision;
        await chrome.storage.local.set({ webUntil: deadline });
        if (revision === current) connect(deadline);
      }
      if (port && !valid(until)) await stop();
      respond({ status, until });
    })
    .catch(() => {
      stop(true);
      respond({ status: 'error', until: 0 });
    });
  return true;
});
