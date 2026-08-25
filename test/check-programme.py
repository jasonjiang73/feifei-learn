#!/usr/bin/env python3
"""Tell whether an SVT Play programme is a usable test case for the extension,
before blaming the extension for a programme that was never going to work.

    ./test/check-programme.py https://www.svtplay.se/video/ePBB59a/rapport/igar-19-30
    ./test/check-programme.py ePBB59a
"""

import datetime
import json
import re
import sys
import urllib.error
import urllib.request

API = "https://api.svt.se/video/"


def resolve_id(raw):
    match = re.search(r"/video/([A-Za-z0-9_-]+)", raw)
    return match.group(1) if match else raw


def fetch(svt_id):
    with urllib.request.urlopen(API + svt_id, timeout=15) as response:
        return json.load(response)


def expired(valid_to):
    if not valid_to:
        return False
    try:
        return datetime.datetime.fromisoformat(valid_to) < datetime.datetime.now(
            datetime.timezone.utc
        ).astimezone()
    except ValueError:
        return False


def main():
    if len(sys.argv) < 2:
        print(f"usage: {sys.argv[0]} <svtplay-url-or-id>", file=sys.stderr)
        return 2

    svt_id = resolve_id(sys.argv[1])
    try:
        data = fetch(svt_id)
    except (urllib.error.URLError, json.JSONDecodeError) as err:
        print(f"could not reach the SVT API for id {svt_id!r}: {err}", file=sys.stderr)
        return 1

    rights = data.get("rights") or {}
    subtitles = [s for s in (data.get("subtitleReferences") or []) if s.get("format") == "webvtt"]
    swedish = [s for s in subtitles if s.get("language") == "sv"]

    print(f"  id          {svt_id}")
    print(f"  title       {data.get('programTitle')} - {data.get('episodeTitle')}")
    print(f"  live        {data.get('live')}")
    print(f"  subtitles   {len(subtitles)} webvtt track(s), swedish: {len(swedish)}")
    for sub in subtitles:
        print(f"                {sub.get('language')} / {sub.get('type')} / {sub.get('label')}")
    print(f"  geoblocked  {rights.get('geoBlockedSweden')}  (true = Sweden only)")
    print(f"  drm         {rights.get('drmCopyProtection')}")
    print(f"  valid       {rights.get('validFrom')} .. {rights.get('validTo')}")

    problems = []
    if data.get("live"):
        problems.append("live: no complete subtitle file exists, the extension will not attach")
    if not swedish:
        problems.append("no Swedish webvtt track: nothing to translate")
    if rights.get("geoBlockedSweden"):
        problems.append("Sweden-only: playback needs a Swedish IP")
    if expired(rights.get("validTo")):
        problems.append(f"expired on {rights.get('validTo')}")

    print()
    if problems:
        print("  NOT A CLEAN TEST CASE:")
        for problem in problems:
            print(f"    - {problem}")
        return 1

    print("  OK - good test case")
    return 0


if __name__ == "__main__":
    sys.exit(main())
