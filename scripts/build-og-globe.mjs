// Pre-bakes a compact 2048x1024 equirectangular texture (public/data/og-globe.bin)
// for the stateless Cloudflare Pages OG card raycaster.
// Format: 8-byte header ("OGG1" + uint16BE W + uint16BE H) + gzip(2 * W * H bytes):
//   Plane 0: (land4 << 4) | coast4  (land fill + coastlines + country/state borders)
//   Plane 1: lights8                (city lights intensity, quantized for tight gzip)
// Usage: node scripts/build-og-globe.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { gzipSync, inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { mesh } from 'topojson-client';
import { unwrap } from './lib/unwrap.mjs';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LAND_PATH = resolve(ROOT, 'public', 'data', 'land.png');
const LIGHTS_PATH = resolve(ROOT, 'public', 'data', 'lights.jpg');
const OUT_PATH = resolve(ROOT, 'public', 'data', 'og-globe.bin');

const W = 2048;
const H = 1024;
const onBorder = (p) => Math.abs(p[0]) > 179.99 || p[1] < -89.9;
const toPx = (p) => [((p[0] + 180) / 360) * W, ((90 - p[1]) / 180) * H];

function decodeIndexedPng(buf) {
  let off = 8;
  let w = 0;
  let h = 0;
  let plte = null;
  const idats = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      if (bitDepth !== 8 || colorType !== 3) {
        throw new Error(`Expected 8-bit indexed land.png, got depth=${bitDepth} type=${colorType}`);
      }
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'IDAT') {
      idats.push(data);
    }
    off += 12 + len;
  }
  if (!plte || !w || !h) throw new Error('Invalid land.png');
  const raw = inflateSync(Buffer.concat(idats));
  return { w, h, plte, raw };
}

function pointToSegDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2)) : 0;
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function drawBorders(coast, lines, widthPx, maxLevel) {
  const rad = widthPx / 2;
  for (const line of lines.coordinates) {
    const unwrapped = unwrap(line);
    const flat = unwrapped.map(toPx);
    for (let i = 1; i < line.length; i++) {
      if (onBorder(line[i - 1]) && onBorder(line[i])) continue;
      const [x0, y0] = flat[i - 1];
      const [x1, y1] = flat[i];
      const ix0 = Math.floor(Math.min(x0, x1) - rad - 1);
      const ix1 = Math.ceil(Math.max(x0, x1) + rad + 1);
      const iy0 = Math.max(0, Math.floor(Math.min(y0, y1) - rad - 1));
      const iy1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + rad + 1));
      for (let iy = iy0; iy <= iy1; iy++) {
        const py = iy + 0.5;
        const rowOff = iy * W;
        for (let ix = ix0; ix <= ix1; ix++) {
          const d = pointToSegDist(ix + 0.5, py, x0, y0, x1, y1);
          const a = Math.max(0, Math.min(1, rad + 0.5 - d));
          if (a <= 0) continue;
          const level = Math.round(a * maxLevel);
          const px = ((ix % W) + W) % W;
          if (level > coast[rowOff + px]) coast[rowOff + px] = level;
        }
      }
    }
  }
}

console.log('Building og-globe.bin ...');
const landPng = decodeIndexedPng(readFileSync(LAND_PATH));
const lightsImg = jpeg.decode(readFileSync(LIGHTS_PATH), { maxMemoryUsageInMB: 1024 });

const landPlane = new Uint8Array(W * H);
const coastPlane = new Uint8Array(W * H);
const lightsPlane = new Uint8Array(W * H);

const lStride = landPng.w + 1;
for (let y = 0; y < H; y++) {
  const ly0 = Math.floor((y * landPng.h) / H);
  const ly1 = Math.min(landPng.h - 1, Math.floor(((y + 1) * landPng.h) / H) - 1);
  const jy0 = Math.floor((y * lightsImg.height) / H);
  const jy1 = Math.min(lightsImg.height - 1, Math.floor(((y + 1) * lightsImg.height) / H) - 1);
  const outRow = y * W;
  for (let x = 0; x < W; x++) {
    const lx0 = Math.floor((x * landPng.w) / W);
    const lx1 = Math.min(landPng.w - 1, Math.floor(((x + 1) * landPng.w) / W) - 1);
    let rSum = 0;
    let rCount = 0;
    let gMax = 0;
    for (let ly = ly0; ly <= ly1; ly++) {
      const filterType = landPng.raw[ly * lStride];
      if (filterType !== 0) {
        throw new Error(`Unsupported PNG filter type ${filterType} on row ${ly} of land.png (expected 0 / None)`);
      }
      const row = ly * lStride + 1;
      for (let lx = lx0; lx <= lx1; lx++) {
        const idx = landPng.raw[row + lx];
        rSum += landPng.plte[idx * 3];
        rCount++;
        const g = landPng.plte[idx * 3 + 1];
        if (g > gMax) gMax = g;
      }
    }
    landPlane[outRow + x] = Math.min(15, Math.round((rSum / rCount) / 17));
    coastPlane[outRow + x] = Math.min(15, Math.round(gMax / 17));

    // Take max over 2x2 block so small bright cities stay crisp.
    const jx0 = Math.floor((x * lightsImg.width) / W);
    const jx1 = Math.min(lightsImg.width - 1, Math.floor(((x + 1) * lightsImg.width) / W) - 1);
    let lMax = 0;
    for (let jy = jy0; jy <= jy1; jy++) {
      const row = jy * lightsImg.width;
      for (let jx = jx0; jx <= jx1; jx++) {
        const v = lightsImg.data[(row + jx) * 4];
        if (v > lMax) lMax = v;
      }
    }
    lightsPlane[outRow + x] = lMax < 8 ? 0 : (lMax & 0xf8);
  }
}

const countriesTopo = require('world-atlas/countries-50m.json');
const statesTopo = require('us-atlas/states-10m.json');
drawBorders(coastPlane, mesh(countriesTopo, countriesTopo.objects.countries, (a, b) => a !== b), 1.1, 6);
drawBorders(coastPlane, mesh(statesTopo, statesTopo.objects.states, (a, b) => a !== b), 1.0, 4);

const packed = new Uint8Array(W * H * 2);
for (let i = 0; i < W * H; i++) {
  packed[i] = (landPlane[i] << 4) | coastPlane[i];
}
packed.set(lightsPlane, W * H);

const compressed = gzipSync(packed, { level: 9 });
const header = Buffer.alloc(8);
header.write('OGG1', 0, 'ascii');
header.writeUInt16BE(W, 4);
header.writeUInt16BE(H, 6);
const out = Buffer.concat([header, compressed]);
mkdirSync(dirname(OUT_PATH), { recursive: true });
writeFileSync(OUT_PATH, out);
console.log(`Wrote ${OUT_PATH} (${(out.length / 1024).toFixed(1)} KB; raw ${(packed.length / 1024).toFixed(0)} KB)`);
