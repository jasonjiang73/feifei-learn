# Privacy Policy

**FeiFei Learn — SVT Play Swedish & English Subtitles**

Last updated: 2026-12-21

## Short version

This extension collects nothing, sends nothing, and has no server.

## What the extension does

When you open a programme on `svtplay.se`, the extension:

1. Requests that programme's public subtitle file from SVT's own video endpoint
   (`api.svt.se`) and the CDN that serves it. These are the same public
   endpoints the SVT Play website itself uses, and the request carries no
   identifier of you beyond what your browser sends to any website.
2. Translates the Swedish subtitle text into English using **Chrome's built-in
   Translator API**, which runs on your own device. The subtitle text is not
   sent to the developer or to any third party for translation.
3. Draws the result over the video player in your browser.

## What is stored

Two display preferences are saved with `chrome.storage.local`, which keeps them
on your computer:

- which subtitle mode you chose (Swedish + English, English only, or off)
- where you dragged the subtitles to

Nothing else is stored. Removing the extension removes them.

## What is not done

- No analytics, telemetry, crash reporting, or usage tracking
- No advertising, and no advertising identifiers
- No accounts, sign-in, or personal information of any kind
- No selling or sharing of data, because none is collected
- No data is transmitted to the developer, who operates no server

## Permissions

The extension requests one permission, `storage`, used solely for the two
display preferences above. It runs only on `svtplay.se`.

## Changes

If this policy ever changes, the updated version will be published at this
same address, with the date above updated.

## Contact

Questions or problems: use the developer contact address listed on the
extension's Chrome Web Store page.
