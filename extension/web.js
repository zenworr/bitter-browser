function page(rows, { offset, limit }, project) {
  const items = [];
  let budget = 39000;
  for (let i = offset; i < rows.length && items.length < limit; i++) {
    const item = project(rows[i]);
    budget -= JSON.stringify(item).length + 1;
    if (budget < 0) break;
    items.push(item);
  }
  const next = offset + items.length;
  return { count: rows.length, items, next: next < rows.length ? next : undefined };
}

// These two functions also run in an isolated world. Only JSON data comes from the caller.
function inspect(args, page) {
  const { action, selector, offset } = args;
  if (!['http:', 'https:'].includes(location.protocol)) throw Error('Not a web page');
  if (action === 'read' && !selector) {
    const body = document.body?.innerText || '';
    let text = body.slice(offset, offset + 12000);
    if (JSON.stringify(text).length > 39000) text = text.slice(0, 6400);
    if (/[\uD800-\uDBFF]$/.test(text) && offset + text.length < body.length) text = text.slice(0, -1);
    const next = offset + text.length;
    return { text, length: body.length, next: next < body.length ? next : undefined };
  }
  if (!selector) throw Error('A CSS selector is required');
  const nodes = document.querySelectorAll(selector);
  if (action === 'read')
    return page(nodes, args, (e) => {
      const name = e.getAttribute('name');
      const label = e.innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder');
      const text = label?.trim() || '';
      return {
        tag: e.localName.slice(0, 128),
        id: e.id && e.id.length <= 256 ? e.id : undefined,
        name: name && name.length <= 256 ? name : undefined,
        text: text.slice(0, 1000).replace(/[\uD800-\uDBFF]$/, ''),
        truncated: text.length > 1000 || undefined,
        href: ['http:', 'https:'].includes(e.protocol) && e.href.length <= 4096 ? e.href : undefined,
      };
    });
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
export async function run(m, check, deadline) {
  const { action, tab: tabId, text, url, selector } = m;
  const offset = Number.isSafeInteger(m.offset) && m.offset > 0 ? m.offset : 0;
  const limit = Number.isInteger(m.limit) && m.limit > 0 ? Math.min(200, m.limit) : 20;
  const arg = { action, selector, offset, limit };
  if (action === 'list') {
    const [pages, tabs] = await Promise.all([chrome.debugger.getTargets(), chrome.tabs.query({})]);
    const visible = new Set(tabs.filter((t) => !t.incognito).map((t) => t.id));
    const rows = pages.filter((t) => t.type === 'page' && visible.has(t.tabId) && web(t.url));
    rows.sort((a, b) => a.tabId - b.tabId);
    return page(rows, arg, (t) => ({
      tab: t.tabId,
      title: t.title.slice(0, 512),
      url: t.url.split(/[?#]/, 1)[0].slice(0, 2048),
    }));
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
  // Detaching interrupts stuck commands, including background screenshot captures.
  let closing;
  const detach = () => (closing ??= chrome.debugger.detach(target).catch(() => {}));
  const timer = setTimeout(detach, deadline - Date.now());
  try {
    const current = async () => (await send('Page.getFrameTree')).frameTree.frame;
    const frame = await current();
    if (!web(frame.url)) throw Error('Only loaded HTTP(S) pages are supported');
    const verify = async () => {
      if ((await current()).loaderId !== frame.loaderId) throw Error('Page navigated during operation');
    };
    if (action === 'screenshot') {
      const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
      await verify();
      return data;
    }
    // Without a name, Chromium retains a new JS context for every read.
    const world = { frameId: frame.id, worldName: 'bitter-browser' };
    const { executionContextId: contextId } = await send('Page.createIsolatedWorld', world);
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${inspect})(${JSON.stringify(arg)},${page})`,
      contextId,
      returnByValue: true,
      timeout: 3000,
    });
    if (exceptionDetails) throw Error(result.description?.split('\n')[0] || 'Page changed');
    if (action === 'read') return result.value;
    await verify();
    if (action === 'type') await send('Input.insertText', { text });
    else
      for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { ...result.value, type, button: 'left', clickCount: 1 });
    return 'ok';
  } finally {
    clearTimeout(timer);
    await detach();
  }
}
