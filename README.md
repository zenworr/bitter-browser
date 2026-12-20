# Bitter Browser

Bitter Browser lets Pi and other local programs use your signed-in tabs. A toolbar switch controls how long access lasts. It works with Chromium-based browsers on Linux and doesn’t open a network port.

## Install on Linux

Use Python 3.9+ and a Chromium-based browser with native messaging and `chrome.debugger`. Keep the checkout in a stable location. Chromium derives the unpacked extension’s ID from the directory path.

```sh
git clone https://github.com/zenworr/bitter-browser.git
cd bitter-browser
python3 register.py ~/.config/chromium
```

Substitute your browser’s existing user data directory, not the `Default` subdirectory. Registration won’t overwrite an existing manifest.

Open `chrome://extensions`, enable Developer mode, select **Load unpacked** and choose `extension/`. Review the permissions and pin **Bitter Browser**. Choose a duration and switch it on. `./bitter-browser test` checks the connection without reading any tabs.

## Pi

Requires Pi 1.10 or later.

```sh
pi install git:github.com/zenworr/bitter-browser@main
```

Run `/reload` in an existing session. With Code Mode active, Pi lists `browser` by name. `await api('browser')` shows its signature. `tools.browser()` returns structured data, so a script can work with a whole page without sending it all to the model. `image()` displays a screenshot. Without Code Mode, Pi exposes `browser` as a direct tool.

Pi connects only when the tool runs. Requests on different tabs can run in parallel. Requests on the same tab run in order.

| Action | Input | Result |
| --- | --- | --- |
| `list` | Optional `limit` | Tab IDs, titles and URLs without queries or fragments |
| `open` | `url` | New `tab` and `ready` (load completed within five seconds) |
| `read` | `tab` | Page text, up to 12,000 characters at a time |
| `read` | `tab`, CSS `selector`, optional `limit` | Match count and items |
| `click` | `tab`, unique `selector` | Click at the center of the element |
| `type` | `tab`, unique `selector`, `text` | Insert at the caret without submitting |
| `screenshot` | `tab` | JPEG of the viewport |
| `close` | `tab` | Close a tab opened by this extension worker |

Page text comes back as `{text, length, next}`. Tab lists and CSS matches return `{count, items, next}` with up to 20 items by default, or up to 200 with `limit`. Pass `next` as `offset` for another page. It’s omitted at the end. Each CSS match includes up to 1,000 characters of text and marks shortened text with `truncated: true`.

Selectors operate in the main document, not iframes or shadow roots. Pages can change between calls, even after loading finishes. Check the result of a timed-out action before retrying it.

## Access

While enabled, **any process running as your user** can read and interact with signed-in web tabs without further prompts. A forwarded socket extends that trust to the other machine. Treat web content as untrusted and review what you send to a model. Private tabs and browser settings pages are excluded. The protocol does not accept arbitrary scripts or debugger commands.

The native host accepts one newline-terminated JSON request per connection at `$XDG_RUNTIME_DIR/bitter-browser/control.sock`. To use another socket from Pi, set `BITTER_BROWSER_SOCKET`. Requests use the same `action` and input fields as the Pi tool. Responses contain `data`, a base64 JPEG in `image`, or `error`.

The default duration is 15 minutes. Closing the popup or restarting the browser doesn’t reset the deadline. Switch off to disconnect. This doesn’t undo actions already sent to a page.

To update, pull the checkout, reload the browser extension, then update the Pi package. To uninstall, remove both extensions and delete `NativeMessagingHosts/org.bitter_browser.host.json` under the browser data root.

[MIT license](LICENSE)
