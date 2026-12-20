# Bitter Browser

Bitter Browser connects local programs to the browser you already use. A toolbar switch turns debugging on for a set time or until you switch it off. The extension speaks the [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) over a private Unix socket. It includes a client for [Pi](https://pi.dev).

**While on, any program running as your user can debug your signed-in browser.** This includes running JavaScript in pages, reading private data and acting on your behalf. Forwarding the socket extends that trust to the other machine. There’s no network listener or per-tab approval.

## Install on Linux

Use Python 3.9+ and a Chromium-based browser with native messaging and [`chrome.debugger`](https://developer.chrome.com/docs/extensions/reference/api/debugger). Keep the checkout in a stable location. Chromium derives the unpacked extension’s ID from its directory path.

```sh
git clone https://github.com/zenworr/bitter-browser.git
cd bitter-browser
./bitter-browser register ~/.config/chromium
```

Substitute your browser’s existing user data directory, not the `Default` subdirectory. Registration won’t overwrite an existing manifest.

Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose `extension/`. Pin **Bitter Browser**, choose a duration and switch it on. `./bitter-browser test` checks the connection without reading any tabs.

Closing the popup or restarting the browser doesn’t reset the deadline. Switching off disconnects clients and detaches the debuggers. It can’t undo commands already sent or stop page code that’s already running.

## Pi

Requires Pi 1.10 or later.

```sh
pi install git:github.com/zenworr/bitter-browser@main
```

Run `/reload` in existing sessions. With Code Mode active, `await api('browser')` describes `tools.browser()`. Without it, Pi exposes `browser` as a direct tool. Pi connects on the first browser command and shares one connection for the run. Set `BITTER_BROWSER_SOCKET` to use a different socket.

`method: "schema"` works offline, even with access off. It returns paths to the [CDP definitions](https://github.com/ChromeDevTools/devtools-protocol) (`browser` and `javascript`), [Chrome extension types](https://github.com/GoogleChrome/chrome-types) (`extensions`) and the Unix socket (`socket`). The references are snapshots, not a list of what your browser permits.

### Results

Code Mode receives native results for processing in JavaScript. `Page.captureScreenshot` returns an image block for `image()`.

- `file: true` returns `{path}` instead, pointing to the original JSON result, including for screenshots. Large direct JSON replies automatically use this form.
- `debugger.events` subscribes to a target and returns its identifier and a `path` to a live JSONL file. Subscribed targets share one file per run. It starts empty; there’s no replay.

Event files can grow while domains are enabled. `debugger.onDisconnect` marks an interrupted connection. Subscriptions don’t resume automatically. Pi removes temporary files when the run settles. Pi waits up to 30 seconds for a reply by default. Set `timeoutMs` to change this or use `0` to wait indefinitely. Timing out doesn’t cancel the command or detach other clients.

## Commands

`method` names a [CDP command](https://chromedevtools.github.io/devtools-protocol/). Use `tabId` or `targetId`, optional `sessionId` for a child session and an object for `params`. The first command attaches the debugger. Clients share the attachment, including enabled domains and object handles. Commands can run concurrently, even on the same tab.

Chromium determines which [domains and targets](https://developer.chrome.com/docs/extensions/reference/api/debugger#restricted_domains) are available. Bitter Browser also accepts:

| Method | Effect |
| --- | --- |
| `debugger.getTargets` | List targets. Each `id` is a `targetId`. Tabs also have a `tabId`. |
| `debugger.events` | Subscribe this connection to events from a target and its child sessions. Attaches if necessary. |
| `debugger.detach` | Release the attachment for all clients and end its subscriptions. |
| `tabs.*` | Call a [Chrome tabs method](https://developer.chrome.com/docs/extensions/reference/api/tabs) with a positional array in `params`. |

## Unix socket

Connect to `$XDG_RUNTIME_DIR/bitter-browser/control.sock`. Send and receive one JSON object per line. Include a unique JavaScript-safe integer `id` with each request. Responses arrive as `{id, result}` or `{id, error: {message}}`, possibly out of order. JavaScript exceptions reported in a successful CDP result remain part of that result.

Events have `method`, `params` and a target identifier instead of a request ID. Detachment sends `debugger.onDetach`. Closing a connection ends its subscriptions. Bitter Browser releases the debugger when the last connection using that target closes. Disconnecting doesn’t undo commands, and the bridge never replays them.

This is a CDP-style message stream, not a WebSocket debugging server. The bridge accepts native messages up to 1 MiB toward the browser and 64 MiB back, including metadata. A stalled reader can be disconnected.

## Updating and removing

Update the checkout and Pi package together, then reload the unpacked extension and Pi. Version 0.8 replaces the single-request socket and event cursors with the stream above. Grants from the web-only versions before 0.7 don’t authorize debugging.

To uninstall, remove both extensions and delete `NativeMessagingHosts/org.bitter_browser.host.json` under the browser data root.

[MIT license](LICENSE)
