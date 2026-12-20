let port, owned;
const badge = (text) => chrome.action.setBadgeText({ text });
async function read(command, connection) {
  if (command !== "test") throw Error("Unsupported request");
  if (owned) throw Error("Busy");
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  owned = tab.id;
  const target = { tabId: tab.id };
  const send = (method, params = {}) => {
    if (!allowed(connection)) throw Error("Disabled");
    return chrome.debugger.sendCommand(target, method, params);
  };
  try {
    if (!allowed(connection)) throw Error("Disabled");
    await chrome.debugger.attach(target, "1.3");
    const { result } = await send("Runtime.evaluate", { expression: "6*7" });
    return result.value;
  } finally {
    owned = undefined;
    await chrome.debugger.detach(target).catch(() => {});
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}
// A native messaging port keeps the worker alive. Recheck the absolute
// deadline on every request and after startup, even if a timer was suspended.
let until = 0,
  timer,
  status = "off";
const valid = (t) => t === -1 || (Number.isSafeInteger(t) && t > Date.now());
const allowed = (p) => p === port && !!p && valid(until);
function stop(error = false) {
  clearTimeout(timer);
  const old = port;
  port = null;
  until = 0;
  old?.disconnect();
  status = error ? "error" : "off";
  badge(error ? "ERR" : "OFF");
  return chrome.storage.local.set({ until: 0 });
}
function schedule() {
  clearTimeout(timer);
  if (!valid(until)) return stop();
  if (until !== -1)
    timer = setTimeout(schedule, Math.min(60000, until - Date.now()));
}
function connect(deadline) {
  if (!valid(deadline)) return stop();
  until = deadline;
  schedule();
  if (port) return;
  status = "connecting";
  badge("…");
  const p = (port = chrome.runtime.connectNative("org.bitter_browser.host"));
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port === p) stop(true);
  });
  p.onMessage.addListener(async (m) => {
    if (p !== port) return;
    if (!allowed(p)) return stop();
    if (m.ready) {
      status = "on";
      return badge("ON");
    }
    let reply;
    try {
      reply = { data: await read(m.command, p) };
    } catch (e) {
      reply = { error: e.message };
    }
    if (allowed(p)) p.postMessage(reply);
  });
}
// Do not turn a legacy boolean into an indefinite grant.
const ready = chrome.storage.local
  .get("until")
  .then(({ until }) => connect(until));
chrome.runtime.onStartup.addListener(() => ready);
chrome.runtime.onInstalled.addListener(() => ready);
chrome.runtime.onMessage.addListener((m, s, respond) => {
  if (s.url !== chrome.runtime.getURL("popup.html")) return;
  ready
    .then(async () => {
      if (m.action === "off") await stop();
      if (m.action === "on") {
        const ms = m.ms;
        if (
          ms !== -1 &&
          (!Number.isSafeInteger(ms) || ms < 1000 || ms > 315360000000)
        )
          throw Error("Invalid duration");
        const deadline = ms === -1 ? -1 : Date.now() + ms;
        await chrome.storage.local.set({ until: deadline });
        connect(deadline);
      }
      if (port && !valid(until)) await stop();
      respond({ status, until });
    })
    .catch(() => {
      stop(true);
      respond({ status: "error", until: 0 });
    });
  return true;
});
