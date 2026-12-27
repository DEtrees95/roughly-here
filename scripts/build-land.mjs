// Pre-bakes world-atlas/land-50m.json into a compact indexed PNG (public/data/land.png).
// Red channel = land fill (0..4 anti-aliased levels mapped to 0..255).
// Green channel = coastline stroke (anti-aliased distance field).
// Usage: node scripts/build-land.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { feature } from 'topojson-client';
import { unwrap } from './lib/unwrap.mjs';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'public', 'data', 'land.png');

const W = 4096;
const H = 2048;
const COAST_PX = 1.8;
const RAD = COAST_PX / 2;
const SW = W * 2;
const SH = H * 2;

const onBorder = (p) => Math.abs(p[0]) > 179.99 || p[1] < -89.9;
const toPx = (p) => [((p[0] + 180) / 360) * W, ((90 - p[1]) / 180) * H];

function collect(g, out) {
  if (!g) return;
  if (g.type === 'Polygon') out.push(g.coordinates);
  else if (g.type === 'MultiPolygon') for (const p of g.coordinates) out.push(p);
  else if (g.type === 'GeometryCollection') for (const c of g.geometries) collect(c, out);
}

// IEEE CRC32 for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodeIndexedPng(width, height, indices, palette) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed color
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // no interlace

  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter type None
    raw.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('PLTE', palette), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function pointToSegDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2)) : 0;
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

console.log('Rasterising land.png ...');
const topo = require('world-atlas/land-50m.json');
const geo = feature(topo, topo.objects.land);
const polygons = [];
if (geo.type === 'FeatureCollection') for (const f of geo.features) collect(f.geometry, polygons);
else collect(geo.geometry, polygons);

// 1. Land fill (2x2 subpixel even-odd)
const sub = new Uint8Array(SW * SH);
// 2. Coastline stroke (anti-aliased distance field)
const green = new Uint8Array(W * H);

for (const rings of polygons) {
  const flatRings = rings.map((r) => unwrap(r).map(toPx));

  let minY = H;
  let maxY = 0;
  for (const flat of flatRings) {
    for (const [, y] of flat) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const hy0 = Math.max(0, Math.floor(minY * 2));
  const hy1 = Math.min(SH - 1, Math.ceil(maxY * 2));
  for (let hy = hy0; hy <= hy1; hy++) {
    const sy = (hy + 0.5) / 2;
    const xs = [];
    for (const flat of flatRings) {
      for (let i = 0, j = flat.length - 1; i < flat.length; j = i++) {
        const a = flat[j];
        const b = flat[i];
        if ((a[1] > sy) !== (b[1] > sy)) {
          xs.push(a[0] + ((sy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      }
    }
    xs.sort((p, q) => p - q);
    const rowOff = hy * SW;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const hx0 = Math.ceil(xs[k] * 2 - 0.5);
      const hx1 = Math.min(Math.floor(xs[k + 1] * 2 - 0.5), hx0 + SW - 1);
      for (let hx = hx0; hx <= hx1; hx++) {
        sub[rowOff + (((hx % SW) + SW) % SW)] ^= 1;
      }
    }
  }

  for (let rIdx = 0; rIdx < rings.length; rIdx++) {
    const ring = rings[rIdx];
    const flat = flatRings[rIdx];
    for (let i = 1; i < ring.length; i++) {
      if (onBorder(ring[i - 1]) && onBorder(ring[i])) continue;
      const [x0, y0] = flat[i - 1];
      const [x1, y1] = flat[i];
      const ix0 = Math.floor(Math.min(x0, x1) - RAD - 1);
      const ix1 = Math.ceil(Math.max(x0, x1) + RAD + 1);
      const iy0 = Math.max(0, Math.floor(Math.min(y0, y1) - RAD - 1));
      const iy1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + RAD + 1));
      for (let iy = iy0; iy <= iy1; iy++) {
        const py = iy + 0.5;
        const rowOff = iy * W;
        for (let ix = ix0; ix <= ix1; ix++) {
          const d = pointToSegDist(ix + 0.5, py, x0, y0, x1, y1);
          const a = Math.max(0, Math.min(1, RAD + 0.5 - d));
          if (a <= 0) continue;
          const v = Math.round(a * 255);
          const px = ((ix % W) + W) % W;
          if (v > green[rowOff + px]) green[rowOff + px] = v;
        }
      }
    }
  }
}

// Collapse 2x2 subpixels into palette index (5 red levels x 51 green levels = 255 entries)
const indices = new Uint8Array(W * H);
let landPixels = 0;
let coastPixels = 0;
for (let y = 0; y < H; y++) {
  const s0 = y * 2 * SW;
  const s1 = s0 + SW;
  const rOff = y * W;
  for (let x = 0; x < W; x++) {
    const sx = x * 2;
    const rLevel = sub[s0 + sx] + sub[s0 + sx + 1] + sub[s1 + sx] + sub[s1 + sx + 1];
    const g = green[rOff + x];
    const gLevel = Math.round((g / 255) * 50);
    indices[rOff + x] = rLevel * 51 + gLevel;
    if (rLevel >= 2) landPixels++;
    if (g > 20) coastPixels++;
  }
}

const palette = Buffer.alloc(255 * 3);
for (let r = 0; r < 5; r++) {
  const rv = Math.round((r * 255) / 4);
  for (let g = 0; g < 51; g++) {
    const idx = (r * 51 + g) * 3;
    palette[idx] = rv;
    palette[idx + 1] = Math.round((g * 255) / 50);
    palette[idx + 2] = 0;
  }
}

const png = encodeIndexedPng(W, H, indices, palette);
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, png);
console.log(
  `Wrote ${OUT} (${(png.length / 1024).toFixed(1)} KB); land ${(100 * landPixels / (W * H)).toFixed(1)}%, coast ${(100 * coastPixels / (W * H)).toFixed(2)}%`,
);
