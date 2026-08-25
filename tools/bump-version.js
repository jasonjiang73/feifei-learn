#!/usr/bin/env node
// Bump the version in manifest.json so a reloaded build is identifiable.
//
//     node tools/bump-version.js           # patch: 0.2.0 -> 0.2.1
//     node tools/bump-version.js minor     # 0.2.1 -> 0.3.0
//     node tools/bump-version.js major     # 0.3.0 -> 1.0.0

'use strict';

const fs = require('fs');
const path = require('path');

const MANIFEST = path.join(__dirname, '..', 'manifest.json');

function main() {
  const part = process.argv[2] || 'patch';
  if (!['major', 'minor', 'patch'].includes(part)) {
    console.error(`usage: ${path.basename(process.argv[1])} [major|minor|patch]`);
    return 2;
  }

  const raw = fs.readFileSync(MANIFEST, 'utf8');
  const current = JSON.parse(raw).version;
  let [major, minor, patch] = current.split('.').map(Number);

  if (part === 'major') [major, minor, patch] = [major + 1, 0, 0];
  else if (part === 'minor') [minor, patch] = [minor + 1, 0];
  else patch += 1;

  const next = `${major}.${minor}.${patch}`;
  // Rewrite in place rather than re-serialising, to preserve formatting and any
  // literal characters the author put in name/description.
  fs.writeFileSync(MANIFEST, raw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`));

  console.log(`${current} -> ${next}`);
  return 0;
}

process.exit(main());
