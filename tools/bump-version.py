#!/usr/bin/env python3
"""Bump the version in manifest.json so a reloaded build is identifiable.

    ./tools/bump-version.py           # patch: 0.2.0 -> 0.2.1
    ./tools/bump-version.py minor     # 0.2.1 -> 0.3.0
    ./tools/bump-version.py major     # 0.3.0 -> 1.0.0
"""

import json
import pathlib
import re
import sys

MANIFEST = pathlib.Path(__file__).resolve().parent.parent / "manifest.json"


def main():
    part = sys.argv[1] if len(sys.argv) > 1 else "patch"
    if part not in ("major", "minor", "patch"):
        print(f"usage: {sys.argv[0]} [major|minor|patch]", file=sys.stderr)
        return 2

    raw = MANIFEST.read_text()
    current = json.loads(raw)["version"]
    major, minor, patch = (int(n) for n in current.split("."))

    if part == "major":
        major, minor, patch = major + 1, 0, 0
    elif part == "minor":
        minor, patch = minor + 1, 0
    else:
        patch += 1

    nxt = f"{major}.{minor}.{patch}"
    # Rewrite in place rather than re-dumping, to preserve formatting and any
    # literal characters the author put in name/description.
    updated = re.sub(r'("version"\s*:\s*")[^"]+(")', rf"\g<1>{nxt}\g<2>", raw, count=1)
    MANIFEST.write_text(updated)

    print(f"{current} -> {nxt}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
