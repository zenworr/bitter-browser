"""Register the native host for this unpacked extension on Linux."""

import argparse
import hashlib
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "user_data_dir", type=Path, help="Browser data root, not the Default subdirectory"
)
args = parser.parse_args()
base = Path(__file__).resolve().parent
folder = args.user_data_dir.expanduser().resolve() / "NativeMessagingHosts"
folder.mkdir(exist_ok=True)
# Chromium derives the ID of an unsigned unpacked extension from its path.
digest = hashlib.sha256(bytes(base / "extension")).hexdigest()[:32]
extension_id = digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
name = "org.bitter_browser.host"
manifest = {
    "name": name,
    "description": "Bitter Browser",
    "path": str(base / "bitter-browser"),
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{extension_id}/"],
}
target = folder / f"{name}.json"
with target.open("x") as out:
    json.dump(manifest, out, indent=2)
    out.write("\n")
print(f"Registered {target} for {extension_id}")
