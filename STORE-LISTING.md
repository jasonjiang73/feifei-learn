# Store listing copy

Everything here is meant to be pasted into the Chrome Web Store developer
dashboard. Keep it in sync with `manifest.json`.

---

## Name

```
FeiFei Learn — SVT Play Swedish & English Subtitles
```

51 characters. The store truncates listing rows at roughly 45, so browsing
users will see it cut after "Swedish & Eng…". The full name still shows on the
item's own page and is fully searchable either way.

## Short description (132 max)

Taken from `manifest.json`, which is what the store uses:

```
Swedish and English subtitles together on SVT Play. Hover a word to see what it means. Translated on your device, no account.
```

## Category

**Education**

The alternative is Productivity, but the purpose is language learning and the
audience searching Education is the right one.

## Language

English (the interface is English; the content is Swedish television)

---

## Detailed description

```
Watch SVT Play with Swedish and English subtitles at the same time.

FeiFei Learn adds a second subtitle line to SVT Play, so you can read the
original Swedish and the English translation together. It is built for people
learning Swedish who want real television rather than textbook sentences.

Everything is translated on your own device using Chrome's built-in Translator.
There is no account, no API key, no subscription, and no server: the subtitle
text never leaves your computer.


HOW IT WORKS

Open any programme on SVT Play. The extension fetches that programme's own
Swedish subtitle track and translates it in the background, starting from
wherever you are in the video. Subtitles appear in sync with playback, with no
per-line delay while you watch.

Hover a word in the Swedish line and the video pauses while a small card shows
what the word means. Move away and it resumes, unless you had paused it
yourself.


FEATURES

- Swedish and English shown together, English only, or off
- Hover any Swedish word to see what it means. Playback pauses while you read
  and picks up again when you move away, so a line does not disappear mid-word
- Translation starts from your current position, so jumping into the middle of
  a programme does not mean waiting for the beginning to translate
- Drag the subtitles anywhere in the player; double-click to reset
- Your choice of mode and position is remembered across programmes
- Works in fullscreen
- Sentences split across several subtitle cues are joined before translating,
  so you get whole sentences instead of fragments


REQUIREMENTS

- Chrome 138 or later, on desktop
- The first run downloads Chrome's Swedish-to-English language pack, which
  takes one click to approve
- Programmes must have a Swedish subtitle track; live broadcasts do not


PRIVACY

No data is collected. No analytics, no tracking, no advertising. The only thing
stored is which subtitle mode you picked and where you dragged the subtitles,
kept locally on your machine.

Not affiliated with SVT.
```

---

## Screenshots

At least one is required, 1280x800 or 640x400.

Worth capturing:

1. A programme playing with both subtitle lines visible — the core of it
2. The same scene in English-only mode
3. Fullscreen playback
4. The pill mid-translation, showing progress

Take these from a real playing programme; mockups are not worth the risk of a
rejection for misrepresenting the product.

## Promotional tile

440x280, optional, but without one the item cannot be featured. The icon
artwork on the Swedish flag background scales into this well.

---

## Privacy practices form

- **Does this item collect user data?** No
- **Permission justification, `storage`:** Stores the user's subtitle display
  mode and the position they dragged the subtitles to, locally on their own
  device.
- **Host permission justification:** none requested
- **Remote code:** No. All code is contained in the package; nothing is fetched
  and executed at runtime.
- **Certifications:** all three can be affirmed — data is not sold to third
  parties, is not used for purposes unrelated to the item's single purpose, and
  is not used to determine creditworthiness or for lending.
- **Single purpose:** Adding bilingual Swedish and English subtitles to videos
  on SVT Play.
- **Privacy policy URL:** the raw or rendered `PRIVACY.md` in the public repo

## Trader status

Non-trader: a free personal project, not published in the course of a trade or
business. Revisit if the extension is ever monetised.
