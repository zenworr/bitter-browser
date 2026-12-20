# Bitter Browser

Give local programs time-limited access to a browser from a toolbar switch. No TCP listener, cloud service or background daemon. The browser starts a Python native messaging host when you turn access on.

This Linux prototype only supports a connection check in a temporary blank tab.

## Install

You need Python 3 and a Chromium-based browser with native messaging and the `chrome.debugger` extension API. Keep the checkout in a stable location: Chromium uses the unpacked extension’s directory to determine its ID.

```sh
git clone https://github.com/zenworr/bitter-browser.git
cd bitter-browser
python3 register.py ~/.config/chromium
```

For other Chromium-based browsers, substitute their user data directory. The directory must already exist. Registration refuses to overwrite an existing manifest.

Open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select `extension/`. Review the permissions. You don’t need to enable the browser’s remote debugging port.

## Use

Open **Bitter Browser** in the toolbar. Choose 5 minutes, 15 minutes (default), 1 hour, 4 hours, 16 hours, custom hours or indefinitely. Turn on the switch. Closing the popup doesn’t end access. Restarting the browser doesn’t reset the deadline.

Run `./bitter-browser test` to check the connection. The tab closes automatically.

## Access boundary

The debugger permission is powerful. Review the code before installing. While enabled, **any process running as your Linux user** can request the connection check. The private Unix socket at `$XDG_RUNTIME_DIR/bitter-browser/control.sock` accepts one command per connection, followed by a newline, and returns one line of JSON. It does not expose a general debugging endpoint.

Switch off to disconnect immediately. To uninstall, remove the extension and delete `NativeMessagingHosts/org.bitter_browser.host.json` under the browser data root before deleting the checkout.

[MIT license](LICENSE)
