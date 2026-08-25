#!/usr/bin/env node
// Tell whether an SVT Play programme is a usable test case for the extension,
// before blaming the extension for a programme that was never going to work.
//
//     node test/check-programme.js https://www.svtplay.se/video/ePBB59a/rapport/igar-19-30
//     node test/check-programme.js ePBB59a

'use strict';

const API = 'https://api.svt.se/video/';

function resolveId(raw) {
  const match = raw.match(/\/video\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : raw;
}

function expired(validTo) {
  if (!validTo) return false;
  const when = Date.parse(validTo);
  return Number.isFinite(when) && when < Date.now();
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error(`usage: ${process.argv[1]} <svtplay-url-or-id>`);
    return 2;
  }

  const svtId = resolveId(arg);

  let data;
  try {
    const response = await fetch(API + svtId, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch (err) {
    console.error(`could not reach the SVT API for id '${svtId}': ${err.message}`);
    return 1;
  }

  const rights = data.rights || {};
  const subtitles = (data.subtitleReferences || []).filter((s) => s.format === 'webvtt');
  const swedish = subtitles.filter((s) => s.language === 'sv');

  console.log(`  id          ${svtId}`);
  console.log(`  title       ${data.programTitle} - ${data.episodeTitle}`);
  console.log(`  live        ${data.live}`);
  console.log(`  subtitles   ${subtitles.length} webvtt track(s), swedish: ${swedish.length}`);
  for (const sub of subtitles) {
    console.log(`                ${sub.language} / ${sub.type} / ${sub.label}`);
  }
  console.log(`  geoblocked  ${rights.geoBlockedSweden}  (true = Sweden only)`);
  console.log(`  drm         ${rights.drmCopyProtection}`);
  console.log(`  valid       ${rights.validFrom} .. ${rights.validTo}`);

  const problems = [];
  if (data.live) problems.push('live: no complete subtitle file exists, the extension will not attach');
  if (!swedish.length) problems.push('no Swedish webvtt track: nothing to translate');
  if (rights.geoBlockedSweden) problems.push('Sweden-only: playback needs a Swedish IP');
  if (expired(rights.validTo)) problems.push(`expired on ${rights.validTo}`);

  console.log();
  if (problems.length) {
    console.log('  NOT A CLEAN TEST CASE:');
    for (const problem of problems) console.log(`    - ${problem}`);
    return 1;
  }

  console.log('  OK - good test case');
  return 0;
}

main().then((code) => process.exit(code));
