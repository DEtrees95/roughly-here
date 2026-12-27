// Pre-extracts interior country & US state borders plus label centroids into public/data/borders.json
// so the browser never has to download ~877 KB of raw TopoJSON + topojson-client at runtime.
//
//   node scripts/build-borders.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { feature, mesh } from 'topojson-client';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'public', 'data', 'borders.json');
const DEG = Math.PI / 180;

const SHORT_NAMES = {
  'United States of America': 'United States',
  'Dem. Rep. Congo': 'DR Congo',
  'Central African Rep.': 'Central African Republic',
  'Dominican Rep.': 'Dominican Republic',
  'Bosnia and Herz.': 'Bosnia and Herzegovina',
  Czechia: 'Czech Republic',
  'Eq. Guinea': 'Equatorial Guinea',
  'S. Sudan': 'South Sudan',
  'W. Sahara': 'Western Sahara',
};

const round2 = (v) => Math.round(v * 50) / 50; // 0.02° precision

function flattenLines(multiLine) {
  const out = [];
  for (const line of multiLine.coordinates) {
    if (line.length < 2) continue;
    const flat = [];
    for (let i = 0; i < line.length; i++) {
      const lon = round2(line[i][0]);
      const lat = round2(line[i][1]);
      if (flat.length >= 2 && flat[flat.length - 2] === lon && flat[flat.length - 1] === lat) continue;
      flat.push(lon, lat);
    }
    if (flat.length >= 4) out.push(flat);
  }
  return out;
}

function anchorOf(g) {
  if (!g) return null;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  let best = null;
  for (const poly of polys) {
    const ring = poly[0];
    let a = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      a += f;
      cx += (ring[j][0] + ring[i][0]) * f;
      cy += (ring[j][1] + ring[i][1]) * f;
    }
    if (Math.abs(a) < 1e-9) continue;
    const lon = cx / (3 * a);
    const lat = cy / (3 * a);
    const area = Math.abs(a / 2) * Math.cos(lat * DEG);
    if (!best || area > best.area) best = { lat, lon, area };
  }
  return best;
}

const countriesTopo = require('world-atlas/countries-50m.json');
const statesTopo = require('us-atlas/states-10m.json');

const countryLines = flattenLines(mesh(countriesTopo, countriesTopo.objects.countries, (a, b) => a !== b));
const stateLines = flattenLines(mesh(statesTopo, statesTopo.objects.states, (a, b) => a !== b));

const countries = [];
for (const f of feature(countriesTopo, countriesTopo.objects.countries).features) {
  const rawName = String(f.properties?.name ?? '');
  const at = anchorOf(f.geometry);
  if (!rawName || !at || rawName === 'Antarctica' || at.area < 0.5) continue;
  countries.push({
    name: SHORT_NAMES[rawName] ?? rawName,
    lat: round2(at.lat),
    lon: round2(at.lon),
    area: Math.round(at.area * 10) / 10,
  });
}

const states = [];
for (const f of feature(statesTopo, statesTopo.objects.states).features) {
  const name = String(f.properties?.name ?? '');
  const at = anchorOf(f.geometry);
  if (!name || !at) continue;
  states.push({
    name,
    lat: round2(at.lat),
    lon: round2(at.lon),
    area: Math.round(at.area * 10) / 10,
  });
}

const payload = JSON.stringify({ countryLines, stateLines, countries, states });
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, payload);
console.log(
  `Wrote ${OUT} (${(Buffer.byteLength(payload) / 1024).toFixed(1)} KB): ` +
    `${countryLines.length} country arcs, ${stateLines.length} state arcs, ${countries.length} countries, ${states.length} states`,
);
