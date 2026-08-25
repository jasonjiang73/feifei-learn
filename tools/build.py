#!/usr/bin/env python3
"""Package the extension for the Chrome Web Store.

Ships only what the extension runs on. Tests, tooling, the icon master and the
README are all repo furniture: including them bloats the upload and invites
questions during review about files that have nothing to do with the product.

    ./tools/build.py            # writes dist/feifei-<version>.zip
"""

import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")

# Explicit allow-list rather than an ignore-list: a new stray file in the repo
# should not silently end up in a published package.
RUNTIME_FILES = [
    "manifest.json",
    "background.js",
    "content.js",
    "overlay.js",
    "overlay.css",
    "vtt.js",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png",
]


def check_manifest(manifest):
    """Things that get a submission rejected or a build embarrassed."""
    problems = []

    for size, path in manifest.get("icons", {}).items():
        if not os.path.exists(os.path.join(ROOT, path)):
            problems.append(f"icons[{size}] points at a missing file: {path}")

    referenced = set(manifest.get("icons", {}).values())
    for entry in manifest.get("content_scripts", []):
        referenced.update(entry.get("js", []))
        referenced.update(entry.get("css", []))
    worker = manifest.get("background", {}).get("service_worker")
    if worker:
        referenced.add(worker)

    for path in sorted(referenced):
        if path not in RUNTIME_FILES:
            problems.append(f"manifest references {path}, which the package does not include")

    if len(manifest.get("name", "")) > 75:
        problems.append("name exceeds the 75 character limit")
    if len(manifest.get("description", "")) > 132:
        problems.append("description exceeds the 132 character limit")
    if not manifest.get("description"):
        problems.append("description is required for a store listing")

    return problems


def main():
    manifest_path = os.path.join(ROOT, "manifest.json")
    manifest = json.load(open(manifest_path))

    problems = check_manifest(manifest)
    if problems:
        print("cannot package:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    missing = [f for f in RUNTIME_FILES if not os.path.exists(os.path.join(ROOT, f))]
    if missing:
        print("cannot package, missing files:", file=sys.stderr)
        for path in missing:
            print(f"  - {path}", file=sys.stderr)
        return 1

    os.makedirs(DIST, exist_ok=True)
    out_path = os.path.join(DIST, f"feifei-{manifest['version']}.zip")

    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in RUNTIME_FILES:
            archive.write(os.path.join(ROOT, path), path)

    total = os.path.getsize(out_path)
    print(f"{out_path}  ({total:,} bytes)")
    print()
    print(f"  name        {manifest['name']}")
    print(f"  version     {manifest['version']}")
    print(f"  permissions {manifest.get('permissions', [])}")
    print(f"  host perms  {manifest.get('host_permissions', []) or '(none)'}")
    print()
    for path in RUNTIME_FILES:
        print(f"  {os.path.getsize(os.path.join(ROOT, path)):>7,}  {path}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
