#!/usr/bin/env node
// Package the extension for the Chrome Web Store.
//
// Ships only what the extension runs on. Tests, tooling, the icon master and
// the README are all repo furniture: including them bloats the upload and
// invites questions during review about files that have nothing to do with the
// product.
//
//     node tools/build.js         # writes dist/feifei-<version>.zip

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

// Explicit allow-list rather than an ignore-list: a new stray file in the repo
// should not silently end up in a published package.
const RUNTIME_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'overlay.js',
  'overlay.css',
  'vtt.js',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

// Things that get a submission rejected, or a build embarrassed.
function checkManifest(manifest) {
  const problems = [];

  for (const [size, file] of Object.entries(manifest.icons || {})) {
    if (!fs.existsSync(path.join(ROOT, file))) {
      problems.push(`icons[${size}] points at a missing file: ${file}`);
    }
  }

  const referenced = new Set(Object.values(manifest.icons || {}));
  for (const entry of manifest.content_scripts || []) {
    for (const file of entry.js || []) referenced.add(file);
    for (const file of entry.css || []) referenced.add(file);
  }
  const worker = manifest.background && manifest.background.service_worker;
  if (worker) referenced.add(worker);

  for (const file of [...referenced].sort()) {
    if (!RUNTIME_FILES.includes(file)) {
      problems.push(`manifest references ${file}, which the package does not include`);
    }
  }

  if ((manifest.name || '').length > 75) problems.push('name exceeds the 75 character limit');
  if ((manifest.description || '').length > 132) problems.push('description exceeds the 132 character limit');
  if (!manifest.description) problems.push('description is required for a store listing');

  return problems;
}

function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

  const problems = checkManifest(manifest);
  if (problems.length) {
    console.error('cannot package:');
    for (const problem of problems) console.error(`  - ${problem}`);
    return 1;
  }

  const missing = RUNTIME_FILES.filter((file) => !fs.existsSync(path.join(ROOT, file)));
  if (missing.length) {
    console.error('cannot package, missing files:');
    for (const file of missing) console.error(`  - ${file}`);
    return 1;
  }

  fs.mkdirSync(DIST, { recursive: true });
  const outPath = path.join(DIST, `feifei-${manifest.version}.zip`);
  // zip appends to an existing archive, so a stale one must go first or files
  // removed from the allow-list would survive into the new package.
  fs.rmSync(outPath, { force: true });

  // Shelling out to zip rather than hand-rolling the container: it is a system
  // utility, not a second language runtime, and Chrome has to be able to read
  // the result. -X drops the extra file attributes that only add noise.
  execFileSync('zip', ['-q', '-X', outPath, ...RUNTIME_FILES], { cwd: ROOT });

  console.log(`${outPath}  (${fs.statSync(outPath).size.toLocaleString('en-US')} bytes)`);
  console.log();
  console.log(`  name        ${manifest.name}`);
  console.log(`  version     ${manifest.version}`);
  console.log(`  permissions ${JSON.stringify(manifest.permissions || [])}`);
  console.log(`  host perms  ${JSON.stringify(manifest.host_permissions || []) === '[]' ? '(none)' : JSON.stringify(manifest.host_permissions)}`);
  console.log();
  for (const file of RUNTIME_FILES) {
    const size = fs.statSync(path.join(ROOT, file)).size.toLocaleString('en-US');
    console.log(`  ${size.padStart(7)}  ${file}`);
  }

  return 0;
}

process.exit(main());
