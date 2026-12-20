# Bitter Browser

Control Chromium-based browsers from Pi or another local program. The toolbar switch sets how long access lasts. New tabs open in the background. There’s no browser debugging port, companion server or connection from an idle Pi session.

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

```sh
pi install git:github.com/zenworr/bitter-browser@main
```

Reload Pi. The `browser` tool works directly and in Code Mode. It connects only when called. Set `BITTER_BROWSER_SOCKET` if your socket is elsewhere.

| Action | Input | Result |
| --- | --- | --- |
| `list` | — | Tab IDs, titles and URLs without queries or fragments |
| `open` | `url` | New `tab` and `ready` (load completed within five seconds) |
| `read` | `tab` | Up to 12,000 characters of page text |
| `read` | `tab`, CSS `selector`, optional `limit` | Match count and items (default 20, maximum 200) |
| `click` | `tab`, unique `selector` | Click at the center of the element |
| `type` | `tab`, unique `selector`, `text` | Insert at the caret without submitting |
| `screenshot` | `tab` | JPEG of the viewport |
| `close` | `tab` | Close a tab opened by this extension worker |

Selectors operate in the main document. Pages can keep changing after load. Check the result of a timed-out action before retrying it.

## Access

While enabled, **any process running as your user** can read and interact with signed-in web tabs without further prompts. A forwarded socket extends that trust to the other machine. Treat web content as untrusted and review what you send to a model. Private tabs and browser settings pages are excluded. The protocol does not accept arbitrary scripts or debugger commands.

The native host accepts one newline-terminated JSON request per connection at `$XDG_RUNTIME_DIR/bitter-browser/control.sock`. Use the same `action` and input fields as the Pi tool. Responses contain `data`, a base64 JPEG in `image`, or `error`.

The default duration is 15 minutes. Closing the popup or restarting the browser doesn’t reset the deadline. Switch off to disconnect. This doesn’t undo actions already sent to a page.

To update, pull the checkout, reload the browser extension, then update the Pi package. To uninstall, remove both extensions and delete `NativeMessagingHosts/org.bitter_browser.host.json` under the browser data root.

[MIT license](LICENSE)
