// Run only this fixed function in an isolated world. Never interpolate caller code.
function inspect({ action, selector, limit }) {
  if (!['http:', 'https:'].includes(location.protocol)) throw Error('Not a web page');
  if (action === 'read' && !selector) return (document.body?.innerText || '').slice(0, 12000);
  if (!selector) throw Error('A CSS selector is required');
  const nodes = document.querySelectorAll(selector);
  if (action === 'read') {
    const items = [];
    for (const e of nodes) {
      if (items.length >= limit) break;
      const text = (
        e.innerText ||
        e.getAttribute('aria-label') ||
        e.getAttribute('placeholder') ||
        ''
      ).trim();
      items.push({
        tag: e.localName,
        id: e.id || undefined,
        name: e.getAttribute('name') || undefined,
        text: text.slice(0, 1000),
        href: ['http:', 'https:'].includes(e.protocol) ? e.href : undefined,
      });
    }
    return { count: nodes.length, items };
  }
  if (nodes.length !== 1) throw Error(`Expected one match, got ${nodes.length}`);
  const e = nodes[0];
  if (e.matches(':disabled, input[type=file], input[type=password]')) throw Error('Unsupported input');
  e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const r = e.getBoundingClientRect(),
    x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  if (!e.contains(document.elementFromPoint(x, y))) throw Error('Target is covered or hidden');
  if (action === 'type') {
    if (!e.matches('input,textarea') && !e.isContentEditable) throw Error('Not editable');
    e.focus();
    if (document.activeElement !== e) throw Error('Could not focus input');
  }
  return { x, y };
}

const owned = new Set();
chrome.tabs.onRemoved.addListener((id) => owned.delete(id));
const web = (url) => /^https?:\/\//i.test(url);
export async function run(m, check) {
  const { action, tab: tabId, text, url, selector } = m;
  if (action === 'list') {
    const pages = (await chrome.debugger.getTargets()).filter(
      (t) => t.type === 'page' && t.tabId && web(t.url),
    );
    const tabs = await chrome.tabs.query({});
    const visible = new Set(tabs.filter((t) => !t.incognito).map((t) => t.id));
    return pages
      .filter((t) => visible.has(t.tabId))
      .map((t) => ({ tab: t.tabId, title: t.title, url: t.url.split(/[?#]/)[0] }));
  }
  if (action === 'open') {
    if (typeof url !== 'string' || !web(url)) throw Error('Supply an HTTP(S) URL');
    const tab = await chrome.tabs.create({ url, active: false });
    owned.add(tab.id);
    const ready = await new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(updated);
        resolve(value);
      };
      const updated = (id, change) => {
        if (id === tab.id && change.status === 'complete') finish(true);
      };
      const timer = setTimeout(() => finish(false), 5000);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.get(tab.id).then(
        (t) => updated(t.id, t),
        () => finish(false),
      );
    });
    return { tab: tab.id, ready };
  }
  if (action === 'test') return 'connected';
  if (!['read', 'click', 'type', 'close', 'screenshot'].includes(action)) throw Error('Unknown action');
  if (!Number.isInteger(tabId)) throw Error('Supply a tab ID from list or open');
  if ((await chrome.tabs.get(tabId)).incognito) throw Error('Private tab');
  check();
  if (action === 'close') {
    if (!owned.has(tabId)) throw Error('Not a tab opened by Bitter Browser');
    await chrome.tabs.remove(tabId);
    return 'closed';
  }
  if (action === 'type' && typeof text !== 'string') throw Error('Supply text');
  const target = { tabId };
  const send = (method, params = {}) => {
    check();
    return chrome.debugger.sendCommand(target, method, params);
  };
  await chrome.debugger.attach(target, '1.3');
  try {
    const {
      frameTree: { frame },
    } = await send('Page.getFrameTree');
    if (!web(frame.url)) throw Error('Only loaded HTTP(S) pages are supported');
    if (action === 'screenshot')
      return (await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 })).data;
    const { executionContextId: contextId } = await send('Page.createIsolatedWorld', { frameId: frame.id });
    const arg = { action, selector, limit: Math.min(200, Number(m.limit) || 20) };
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${inspect})(${JSON.stringify(arg)})`,
      contextId,
      returnByValue: true,
      timeout: 3000,
    });
    if (exceptionDetails) throw Error(result.description?.split('\n')[0] || 'Page changed');
    if (action === 'read') return result.value;
    if (action === 'type') await send('Input.insertText', { text });
    else
      for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { ...result.value, type, button: 'left', clickCount: 1 });
    return 'ok';
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}
