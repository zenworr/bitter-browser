# Bitter Browser

Bitter Browser connects local programs to the browser you already use. A toolbar switch turns debugging on for a set time or until you switch it off. The extension speaks the [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) over a private Unix socket. It includes a client for [Pi](https://pi.dev).

**While on, any program running as your user can debug your signed-in browser.** This includes running JavaScript in pages, reading private data and acting on your behalf. Forwarding the socket extends that trust to the other machine. There’s no network listener or per-tab approval.

## Install on Linux

Use Python 3.9+ and a Chromium-based browser with native messaging and [`chrome.debugger`](https://developer.chrome.com/docs/extensions/reference/api/debugger). Keep the checkout in a stable location. Chromium derives the unpacked extension’s ID from its directory path.

```sh
git clone https://github.com/zenworr/bitter-browser.git
cd bitter-browser
python3 register.py ~/.config/chromium
```

Substitute your browser’s existing user data directory, not the `Default` subdirectory. Registration won’t overwrite an existing manifest.

Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose `extension/`. Pin **Bitter Browser**, choose a duration and switch it on. `./bitter-browser test` checks the connection without reading any tabs.

Closing the popup or restarting the browser doesn’t reset the deadline. Switching off disconnects clients and detaches the debuggers. It can’t undo commands already sent or stop page code that’s already running.

## Pi

Requires Pi 1.10 or later.

```sh
pi install git:github.com/zenworr/bitter-browser@main
```

Run `/reload` in an existing session. With Code Mode active, `await api('browser')` shows the interface. `tools.browser()` returns structured results that scripts can process before sending anything to the model. `Page.captureScreenshot` returns an image block for `image()`.

Without Code Mode, Pi exposes `browser` as a direct tool. JSON results above Pi’s output limit go to a private temporary file until the run ends.

Pi connects only when called. Set `BITTER_BROWSER_SOCKET` to use a different socket.

## Interface

The Pi tool and socket accept the same request object. `method` names a CDP command. `params` is its parameter object. Identify the target by `tabId` or `targetId`, with an optional `sessionId` for a child session. The browser determines which targets and commands are available.

Bitter Browser also exposes these methods:

| Method | Result |
| --- | --- |
| `debugger.getTargets` | Chromium’s target list. Each `id` is a `targetId`. Pages also have a `tabId`. |
| `debugger.events` | Events for the attachment, including child sessions. Returns `{events, next, dropped}`. Pass `next` as `params.after` to continue. |
| `debugger.detach` | Release the attachment and discard its events. |
| `tabs.*` | Call a [Chrome tabs method](https://developer.chrome.com/docs/extensions/reference/api/tabs) with a positional array in `params`. |

The first CDP command attaches the debugger. Clients share the attachment, including enabled domains, object handles and events. Commands can run concurrently, even on the same tab. `timeoutMs` defaults to 30,000. A timed-out debugger command detaches that target, which can interrupt other commands on it.

Event reads require an existing attachment and don’t consume events. The buffer holds the latest 1,024 events or about 4 million JSON characters per attachment, whichever fills first. `dropped` counts events lost since the requested cursor. Detaching invalidates the cursor.

### Unix socket

Send one newline-terminated JSON request per connection to `$XDG_RUNTIME_DIR/bitter-browser/control.sock`. Keep the connection open for the reply. The response contains the native result in `data` or a message in `error`. CDP exceptions, including exceptions thrown by page JavaScript, remain part of the native result when the command itself succeeds.

The bridge accepts native messages up to 1 MiB toward the browser and 64 MiB back, including request and response metadata.

## Updating and removing

Pull the checkout, reload the unpacked extension and update the Pi package together. Upgrading from the old web controls to debugging starts with access off.

To uninstall, remove both extensions and delete `NativeMessagingHosts/org.bitter_browser.host.json` under the browser data root.

[MIT license](LICENSE)
