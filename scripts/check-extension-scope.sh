#!/bin/sh

set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)

python3 - "$ROOT_DIR" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])

expected_host_permissions = [
    "https://bandcamp.com/*",
    "https://*.bandcamp.com/*",
]

expected_permissions = [
    "storage",
]

expected_optional_host_permissions = [
    "https://*/*",
]

expected_matches = [
    "https://bandcamp.com/*",
    "https://*.bandcamp.com/*",
]

ext_dir = root / "extension"
manifests = [
    ext_dir / "manifest.chrome.json",
    ext_dir / "manifest.firefox.json",
]

for manifest_path in manifests:
    data = json.loads(manifest_path.read_text())
    host_permissions = data.get("host_permissions", [])
    if host_permissions != expected_host_permissions:
        raise SystemExit(
            f"{manifest_path.name}: unexpected host_permissions: {host_permissions!r}"
        )

    permissions = data.get("permissions", [])
    if permissions != expected_permissions:
        raise SystemExit(
            f"{manifest_path.name}: unexpected permissions: {permissions!r}"
        )

    optional_host_permissions = data.get("optional_host_permissions", [])
    if optional_host_permissions != expected_optional_host_permissions:
        raise SystemExit(
            f"{manifest_path.name}: unexpected optional_host_permissions: "
            f"{optional_host_permissions!r}"
        )

    content_scripts = data.get("content_scripts", [])
    if len(content_scripts) != 1:
        raise SystemExit(
            f"{manifest_path.name}: expected exactly one content_scripts entry"
        )

    matches = content_scripts[0].get("matches", [])
    if matches != expected_matches:
        raise SystemExit(
            f"{manifest_path.name}: unexpected content script matches: {matches!r}"
        )

    if content_scripts[0].get("all_frames") is not True:
        raise SystemExit(f"{manifest_path.name}: expected all_frames=true")

    expected_js = [
        "extension.shared.js",
        "extension.host-errors.js",
        "extension.content.js",
        "bcamplifier.user.js",
    ]
    scripts = content_scripts[0].get("js", [])
    if scripts != expected_js:
        raise SystemExit(
            f"{manifest_path.name}: unexpected content script scripts: {scripts!r}"
        )

    for file_name in scripts:
        candidate = (
            root / file_name
            if file_name == "bcamplifier.user.js"
            else ext_dir / file_name
        )
        if not candidate.is_file():
            raise SystemExit(
                f"{manifest_path.name}: content script {file_name} is not in the repo"
            )

    print(f"{manifest_path.name}: scope_ok")
PY
