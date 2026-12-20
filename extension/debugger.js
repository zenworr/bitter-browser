// A debugger attachment belongs to the current grant, not to one socket request.
const sessions = new Map();
const key = (target) => target.tabId ?? target.targetId;
function forget(s) {
  for (const id of s.ids) if (sessions.get(id) === s) sessions.delete(id);
}

function detach(s) {
  return (s.closing ??= s.ready
    .then(() => {
      if (sessions.get(key(s.target)) === s) return chrome.debugger.detach(s.target);
    })
    .catch(() => {})
    .finally(() => forget(s)));
}

export function detachAll() {
  for (const s of new Set(sessions.values())) detach(s);
}

chrome.debugger.onDetach.addListener((target) => {
  const s = sessions.get(key(target));
  if (s) forget(s);
});

// Cursors let independent callers read the same events without consuming them.
chrome.debugger.onEvent.addListener((source, method, params) => {
  const s = sessions.get(key(source));
  if (!s || s.closing) return;
  const event = { method, params, sessionId: source.sessionId };
  const size = JSON.stringify(event).length;
  s.events.push({ event, size });
  s.size += size;
  s.next++;
  while (s.size > 4 * 1024 * 1024 || s.events.length > 1024) s.size -= s.events.shift().size;
});

let discovery;
function attach(target, targets) {
  const info = targets.find((t) => (target.tabId != null ? t.tabId === target.tabId : t.id === target.targetId));
  if (!info || info.url.startsWith(chrome.runtime.getURL(''))) throw Error('Target unavailable');
  // Chrome exposes two IDs for a tab, but allows only one attachment.
  const ids = [info.id, info.tabId].filter((id) => id != null);
  const s = { target, ids, events: [], cursor: crypto.randomUUID(), next: 0, size: 0 };
  s.ready = chrome.debugger.attach(target, '1.3').catch((err) => {
    forget(s);
    throw err;
  });
  for (const id of ids) sessions.set(id, s);
  return s;
}

export async function run({ method, params, tabId, targetId, sessionId }, check, deadline) {
  check();
  if (method === 'debugger.getTargets') return chrome.debugger.getTargets();
  if (method.startsWith('tabs.')) {
    const name = method.slice(5);
    if (!Object.hasOwn(chrome.tabs, name) || typeof chrome.tabs[name] !== 'function')
      throw Error('Unknown tabs method');
    if (params !== undefined && !Array.isArray(params)) throw Error('tabs.* takes a positional params array');
    return chrome.tabs[name](...(params ?? []));
  }
  if (
    (tabId == null) === (targetId == null) ||
    (tabId != null ? !Number.isInteger(tabId) : typeof targetId !== 'string')
  )
    throw Error('Supply tabId or targetId');
  const target = tabId != null ? { tabId } : { targetId };
  const id = key(target);
  let s = sessions.get(id);
  if (!s && method === 'debugger.events') throw Error('Debugger not attached');
  if (!s) {
    // A detach racing the first command must see its pending attachment.
    if (!discovery && method === 'debugger.detach') return;
    discovery ??= chrome.debugger.getTargets().finally(() => (discovery = undefined));
    const targets = await discovery;
    check();
    s = sessions.get(id);
    if (!s && method !== 'debugger.detach') s = attach(target, targets);
  }
  if (method === 'debugger.detach') return s && detach(s);
  if (s.closing) throw Error('Debugger is detaching');
  // Don't serialize commands behind pending replies: a paused evaluation may need a resume.
  const timer = setTimeout(() => detach(s), deadline - Date.now());
  try {
    await s.ready;
    check();
    if (sessions.get(id) !== s || s.closing) throw Error('Debugger detached');
    if (method === 'debugger.events') {
      const { id, offset } = params?.after ?? { id: s.cursor, offset: 0 };
      if (id !== s.cursor || !Number.isSafeInteger(offset) || offset < 0 || offset > s.next)
        throw Error('Invalid or expired event cursor');
      const start = offset - (s.next - s.events.length);
      const events = s.events.slice(Math.max(start, 0)).map((item) => item.event);
      return { events, next: { id, offset: s.next }, dropped: Math.max(-start, 0) };
    }
    return await chrome.debugger.sendCommand(
      sessionId ? { ...s.target, sessionId } : s.target,
      method,
      params ?? {},
    );
  } finally {
    clearTimeout(timer);
  }
}
