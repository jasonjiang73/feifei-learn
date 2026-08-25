#!/usr/bin/env node
// Resize a master icon into the sizes the manifest declares.
//
//     node tools/import-icon.js                        # uses the default master
//     node tools/import-icon.js path/to/master.png
//     node tools/import-icon.js --preview /tmp/zoom    # also write magnified checks
//
// Resizing goes through sips, which is the only rasteriser on a stock macOS.
// The preview mode decodes the results back and magnifies them with nearest
// neighbour, because a 16px icon cannot be judged at 16px and any smooth
// upscale would hide exactly the mush it is meant to reveal.

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ICONS = path.join(ROOT, 'icons');
const DEFAULT_MASTER = path.join(ICONS, 'cat-icon-sweden-512.png');
const SIZES = [16, 32, 48, 128];
const PREVIEW_TARGET = 192; // magnify each size to roughly this, for eyeballing

// ------------------------------------------------------------------- crc32
// PNG chunks carry a CRC32. Node only exposes zlib.crc32 from v20, so build the
// table once rather than requiring a newer runtime than the tests need.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ------------------------------------------------------------------- png io

// Minimal PNG reader: 8-bit RGB or RGBA, no interlacing.
function readPng(file) {
  const data = fs.readFileSync(file);
  if (data.subarray(0, 8).toString('binary') !== '\x89PNG\r\n\x1a\n') {
    throw new Error(`${file} is not a PNG`);
  }

  let pos = 8;
  let width, height, colourType;
  const idat = [];

  while (pos < data.length) {
    const length = data.readUInt32BE(pos);
    const tag = data.subarray(pos + 4, pos + 8).toString('ascii');
    const body = data.subarray(pos + 8, pos + 8 + length);

    if (tag === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      colourType = body[9];
      if (depth !== 8 || ![2, 6].includes(colourType)) {
        throw new Error(`unsupported PNG: depth=${depth} colourType=${colourType}`);
      }
    } else if (tag === 'IDAT') {
      idat.push(body);
    } else if (tag === 'IEND') {
      break;
    }
    pos += 12 + length;
  }

  const channels = colourType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;

  const rgba = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  let offset = 0;

  for (let y = 0; y < height; y++) {
    const filterType = raw[offset++];
    const line = Buffer.from(raw.subarray(offset, offset + stride));
    offset += stride;

    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? line[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;

      if (filterType === 1) line[x] = (line[x] + left) & 0xff;
      else if (filterType === 2) line[x] = (line[x] + up) & 0xff;
      else if (filterType === 3) line[x] = (line[x] + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) {
        const estimate = left + up - upLeft;
        const da = Math.abs(estimate - left);
        const db = Math.abs(estimate - up);
        const dc = Math.abs(estimate - upLeft);
        const nearest = da <= db && da <= dc ? left : db <= dc ? up : upLeft;
        line[x] = (line[x] + nearest) & 0xff;
      }
    }

    for (let x = 0; x < width; x++) {
      const src = x * channels;
      const dst = (y * width + x) * 4;
      line.copy(rgba, dst, src, src + 3);
      rgba[dst + 3] = channels === 4 ? line[src + 3] : 255;
    }

    previous = line;
  }

  return { width, height, rgba };
}

function writePng(file, width, height, rgba) {
  const chunk = (tag, body) => {
    const payload = Buffer.concat([Buffer.from(tag, 'ascii'), body]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, crc]);
  };

  const stride = width * 4;
  const rows = [];
  for (let y = 0; y < height; y++) {
    // Filter byte 0 (None) in front of every scanline.
    rows.push(Buffer.from([0]), rgba.subarray(y * stride, (y + 1) * stride));
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // colour type: RGBA

  fs.writeFileSync(file, Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'binary'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]));
}

function magnify(file, outPath) {
  const { width, rgba } = readPng(file);
  const factor = Math.max(1, Math.floor(PREVIEW_TARGET / width));
  const big = width * factor;

  const out = Buffer.alloc(big * big * 4);
  for (let y = 0; y < big; y++) {
    const row = Math.floor(y / factor) * width;
    for (let x = 0; x < big; x++) {
      const src = (row + Math.floor(x / factor)) * 4;
      rgba.copy(out, (y * big + x) * 4, src, src + 4);
    }
  }

  writePng(outPath, big, big, out);
  return big;
}

// ---------------------------------------------------------------------- run

function main() {
  const args = process.argv.slice(2);
  let previewDir = null;

  const flag = args.indexOf('--preview');
  if (flag !== -1) {
    previewDir = args[flag + 1];
    args.splice(flag, 2);
  }

  const master = args[0] || DEFAULT_MASTER;
  if (!fs.existsSync(master)) {
    console.error(`master not found: ${master}`);
    return 1;
  }

  const { width, height } = readPng(master);
  if (width !== height) {
    console.error(`warning: master is ${width}x${height}, not square; sips will distort it`);
  }

  fs.mkdirSync(ICONS, { recursive: true });

  for (const size of SIZES) {
    const outPath = path.join(ICONS, `icon${size}.png`);
    execFileSync('sips', ['-z', String(size), String(size), master, '--out', outPath], { stdio: 'ignore' });
    console.log(`  icon${size}.png  (${fs.statSync(outPath).size} bytes)`);

    if (previewDir) {
      fs.mkdirSync(previewDir, { recursive: true });
      const zoomPath = path.join(previewDir, `zoom${size}.png`);
      const shown = magnify(outPath, zoomPath);
      console.log(`    preview ${zoomPath} (${size}px at ${shown}px)`);
    }
  }

  return 0;
}

process.exit(main());
