// Turns the night-lights image into a small grid saying how built-up each half-degree cell is.
// The estimator uses it as a gentle hint: between two equally likely spots, people are more
// often where the lights are.
// Usage: node scripts/build-people.mjs   (reads public/data/lights.jpg, writes public/data/people.json)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIGHTS_PATH = resolve(ROOT, 'public', 'data', 'lights.jpg');
const OUT_PATH = resolve(ROOT, 'public', 'data', 'people.json');

const W = 720, H = 360; // half a degree per cell; row 0 is the north edge, column 0 is 180° W
const img = jpeg.decode(readFileSync(LIGHTS_PATH), { maxMemoryUsageInMB: 1024 });
const sx = img.width / W, sy = img.height / H;

// mean brightness of each cell
let grid = new Float64Array(W * H);
for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
  let sum = 0, n = 0;
  for (let y = Math.floor(r * sy); y < Math.floor((r + 1) * sy); y++)
    for (let x = Math.floor(c * sx); x < Math.floor((c + 1) * sx); x++) { sum += img.data[(y * img.width + x) * 4]; n++; }
  grid[r * W + c] = sum / n / 255;
}
// spread a little (about one cell each way) so a town also lifts its surroundings
const blur = (src) => {
  const out = new Float64Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    let sum = 0, wt = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr; if (rr < 0 || rr >= H) continue;
      const w = dr === 0 && dc === 0 ? 4 : dr === 0 || dc === 0 ? 2 : 1;
      sum += w * src[rr * W + ((c + dc + W) % W)]; wt += w;
    }
    out[r * W + c] = sum / wt;
  }
  return out;
};
grid = blur(grid);
// compress the range: a suburb should count for a good share of a city centre
const sorted = Float64Array.from(grid).sort();
const top = sorted[Math.floor(sorted.length * 0.999)] || 1;
const bytes = new Uint8Array(W * H);
let lit = 0;
for (let i = 0; i < grid.length; i++) {
  const v = Math.min(1, grid[i] / top);
  bytes[i] = Math.round(255 * Math.sqrt(v));
  if (bytes[i] > 25) lit++;
}
// RLE-encode runs of zero bytes (0, count 1..255); most of the planet is dark.
const encoded = [];
for (let i = 0; i < bytes.length; ) {
  if (bytes[i] === 0) {
    let run = 0;
    while (i + run < bytes.length && bytes[i + run] === 0 && run < 255) run++;
    encoded.push(0, run);
    i += run;
  } else {
    encoded.push(bytes[i++]);
  }
}
const json = JSON.stringify({ w: W, h: H, encoding: 'rle0', data: Buffer.from(encoded).toString('base64') });
mkdirSync(dirname(OUT_PATH), { recursive: true });
writeFileSync(OUT_PATH, json);
console.log(`people.json: ${W}x${H}, ${(100 * lit / bytes.length).toFixed(1)}% of cells noticeably lit, ${(Buffer.byteLength(json) / 1024).toFixed(1)} KB`);
