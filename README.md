# FeiFei Learn— SVT Play Swedish & English Subtitles

Chrome extension that puts bilingual **Swedish + English** subtitles on SVT Play,
translated **entirely on-device** with Chrome's built-in Translator API.
No API key, no server, no subtitle data leaves the machine.

## How it works

SVT publishes each programme's subtitle track as a plain WebVTT file, listed by
its public video endpoint and served CORS-open from Akamai:

```
https://api.svt.se/video/<svtId>  →  subtitleReferences[0].url  →  …/text-auto.vtt
```

So the extension never touches the player's DOM. On a `/video/<svtId>` page it:

1. fetches the whole VTT track up front (~40 KB, ~300 cues for a 25-min show),
2. merges cues that continue the same sentence (see below),
3. translates every group with `Translator` (`sv` → `en`), in order and in
   batches of 8, so playback can start against a partly translated track,
4. renders its own overlay driven by `video.currentTime`.

Because the whole track is translated ahead of playback, there is no per-line
latency — the usual failure mode of scrape-the-DOM-and-translate extensions.

Translation order follows the playhead: the batch scheduler re-reads
`video.currentTime` before every batch and translates forward from there,
wrapping around to fill in anything left behind. Opening a programme and
seeking straight to the middle therefore translates the middle first.

## Sentence merging

Swedish subtitles wrap at ~35 characters, so a single sentence is routinely split
across two or three cues. Translating cue-by-cue yields fragments, so
`vtt.js` merges a cue into the previous group unless it starts a new sentence.
Merging stops at a time overlap (simultaneous speakers, positioned separately in
SDH tracks), a leading `-` (SDH speaker change), a gap over 2.5 s, 220
characters, or 14 seconds of span.

Measured on real `Rapport` tracks: 291 cues collapse to ~186 groups (1.56x), 83%
of them complete sentences, no line held longer than 14 s. The 14 s cap is
tuned — see the comment in `vtt.js` for the trade-off curve.

## Install

Requires **Chrome 138+** on desktop, and SVT Play content that plays where you
are: most of it is restricted to Sweden.

Until the extension is on the Chrome Web Store, install it by hand:

1. Download the repository: **Code → Download ZIP** on the GitHub page, then
   unzip it. Keep the folder somewhere permanent — Chrome loads the extension
   from wherever it sits, so deleting the folder uninstalls it.
2. Go to `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder, the one containing
   `manifest.json`.
4. Open any programme on svtplay.se and press play.

A pill appears in the bottom-right of the player. On the first run it reads
**"Click to enable EN"**: click it once to let Chrome download the Swedish to
English language pack. After that it is automatic.

Chrome shows a "Disable developer mode extensions" warning on startup while an
unpacked extension is loaded, and unpacked extensions do not update themselves.
Both go away once it is installed from the Chrome Web Store.


## Controls

Click the pill in the bottom-right of the player to cycle:

| Mode | Shows |
|---|---|
| `SV + EN` | Swedish above, English below (default) |
| `EN` | English only |
| `OFF` | overlay hidden |

The choice is remembered across programmes.

**Drag the subtitles** to move them anywhere in the player; double-click them to
snap back to the default. The position is stored as a percentage of the player
box, so it holds through resizing and fullscreen, and is remembered across
programmes.

The pill sits in the bottom-right, raised clear of the player's control bar,
which owns the actual corner.

Turn off SVT's own subtitles in the player, otherwise the Swedish line appears twice.

## Files

| File | Role |
|---|---|
| `vtt.js` | WebVTT parser + sentence grouping (pure, no DOM) |
| `content.js` | fetch → translate → overlay, SPA navigation handling |
| `background.js` | fallback translator host, if the API is not exposed to content scripts |
| `overlay.css` | overlay styling |

## Icons

`icons/cat-icon-sweden-512.png` is the master. To change the artwork, replace
it and re-run:

```
node tools/import-icon.js                      # writes icon{16,32,48,128}.png
node tools/import-icon.js --preview /tmp/zoom  # also magnify each size to check
```

Resizing goes through `sips`, the only rasteriser on a stock macOS. The preview
mode decodes the results back and magnifies them with nearest neighbour: a 16px
icon cannot be judged at 16px, and a smooth upscale would hide the mush it is
meant to reveal.

## Building a package

```
node tools/build.js            # writes dist/feifei-<version>.zip
```

Packages from an explicit allow-list, so a stray file cannot drift into a
release, and refuses to build if the manifest references anything the package
would not contain.

## Reloading a build

Chrome does not reload unpacked extensions on its own. Bump the version first
so the card in `chrome://extensions` shows which build is loaded, and so the
console prefix identifies it at runtime:

```
node tools/bump-version.js           # patch bump; also accepts minor / major
```

Then reload the extension from `chrome://extensions` and reload the page.
Every log line is prefixed `[learn-sv <version>]`.

## Tests

```
node test/content.test.js          # fetch/translate/attach lifecycle, headless
open test/harness.html             # overlay rendering, grouping, dragging
```

`test/content.test.js` runs `content.js` under node against a stubbed browser.
It covers the case that is easy to regress: translation must not wait for a
`<video>` element, because SVT Play does not create one until playback starts.

## Picking a test programme

Not every programme is a clean test case: live broadcasts have no complete
subtitle file, some titles carry no Swedish track, and rights windows expire.
Check before blaming the extension:

```
node test/check-programme.js https://www.svtplay.se/video/<id>/<slug>
```

It prints the subtitle tracks, geo and DRM flags, and the rights window, and
says whether the programme is usable.

## Known limitations

- Programmes without a Swedish subtitle track are skipped (the pill reports it).
- Most SVT content is geo-restricted to Sweden; that is unrelated to this extension.
- Translation quality is Chrome's on-device NMT model — good for news and
  documentary speech, weaker on slang and dialect.
- `background.js` exists because it is not guaranteed that the built-in AI globals
  are exposed to content scripts. `content.js` uses them directly when present and
  falls back to the service worker otherwise.
