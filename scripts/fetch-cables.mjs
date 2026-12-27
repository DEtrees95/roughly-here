// Downloads undersea communication cables from OpenStreetMap (via the public Overpass API) and
// writes a compact file to public/data/cables.json.
//
//   node scripts/fetch-cables.mjs [--from saved-overpass-reply.json]
//
// OpenStreetMap data is (c) OpenStreetMap contributors, under the Open Database Licence (ODbL):
// free to use for any purpose with credit. https://www.openstreetmap.org/copyright
//
// Output shape:
//   { source, licence, fetchedAt,
//     cables: [{ id, name, lines: number[][], km: number, operator?: string }] }
// Each line is a flat [lon, lat, lon, lat, ...] array in degrees (2 decimals).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'cables.json');
// Public Overpass servers are often busy, so several are tried in turn.
const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const QUERY = `[out:json][timeout:300];
(
  way["communication"="line"]["location"="underwater"];
  way["communication"="line"]["submarine"="yes"];
  way["telecom"="cable"]["submarine"="yes"];
  way["telecom"="cable"]["location"="underwater"];
  way["man_made"="submarine_cable"];
  way["seamark:type"="cable_submarine"];
  way["cable"="submarine"];
);
out tags geom;`;
const TOLERANCE_DEG = 0.03;
/** Cables shorter than this cannot be seen at globe scale. */
const MIN_CABLE_KM = 40;
const DEG = Math.PI / 180;

function km(a, b) {
  const s = Math.sin(((b[1] - a[1]) * DEG) / 2) ** 2 + Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(((b[0] - a[0]) * DEG) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, s))));
}

/** Iterative Douglas-Peucker in degree space, longitude scaled by cos(lat). */
function simplify(points, tol) {
  const n = points.length;
  if (n <= 2) return points;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const k = Math.cos(((points[a][1] + points[b][1]) / 2) * DEG);
    const ax = points[a][0] * k, ay = points[a][1];
    const dx = points[b][0] * k - ax, dy = points[b][1] - ay;
    const len2 = dx * dx + dy * dy;
    let worst = -1, worstD = 0;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] * k, py = points[i][1];
      const u = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
      if (d > worstD) { worstD = d; worst = i; }
    }
    if (worstD > tol) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Is this way a communication cable (not power, not disused)? */
function isCommsCable(tags) {
  const category = tags['seamark:cable_submarine:category'] ?? '';
  if (tags.power || /power|transmission|disused/.test(category)) return false;
  if (tags.pipeline || tags['seamark:type'] === 'pipeline_submarine' || tags['seamark:type'] === 'cable_area') return false;
  if (tags.disused === 'yes' || tags.abandoned === 'yes') return false;
  return tags.communication === 'line' || tags.telecom === 'cable' || /fib(re|er)|optic|telephone|communication/.test(category);
}

async function download() {
  let wait = 10;
  for (let round = 0; round < 6; round++) {
    for (const server of SERVERS) {
      try {
        console.log(`Asking ${new URL(server).host} ...`);
        const res = await fetch(server, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'cable-fetch-script' },
          body: 'data=' + encodeURIComponent(QUERY),
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) continue;
        const text = await res.text();
        if (text.trimStart().startsWith('{')) return text;
      } catch {
        // try the next server
      }
    }
    console.log(`All servers busy, waiting ${wait} s`);
    await new Promise((r) => setTimeout(r, wait * 1000));
    wait = Math.min(60, wait * 2);
  }
  throw new Error('no Overpass server answered');
}

const fromIndex = process.argv.indexOf('--from');
if (fromIndex > 0 && !process.argv[fromIndex + 1]) {
  console.error('Missing path after --from');
  process.exit(1);
}
const text = fromIndex > 0 ? await readFile(process.argv[fromIndex + 1], 'utf8') : await download();
const ways = JSON.parse(text).elements.filter((w) => w.type === 'way' && w.geometry?.length > 1 && isCommsCable(w.tags ?? {}));

// ways with the same name are stretches of one cable
const byKey = new Map();
const usedIds = new Set();
for (const way of ways) {
  const name = (way.tags.name ?? way.tags['seamark:name'] ?? '').trim();
  const key = name ? name.toLowerCase() : `way-${way.id}`;
  let cable = byKey.get(key);
  if (!cable) {
    let id = name ? key.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : `osm-${way.id}`;
    if (!id) id = `osm-${way.id}`;
    let uniqueId = id;
    let suffix = 2;
    while (usedIds.has(uniqueId)) uniqueId = `${id}-${suffix++}`;
    usedIds.add(uniqueId);
    cable = { id: uniqueId, name, lines: [], km: 0 };
    byKey.set(key, cable);
  }
  if (!cable.operator && way.tags.operator) cable.operator = way.tags.operator;
  const points = simplify(way.geometry.map((p) => [p.lon, p.lat]), TOLERANCE_DEG);
  const flat = [];
  for (let i = 0; i < points.length; i++) {
    const lon = Math.round(points[i][0] * 100) / 100;
    const lat = Math.round(points[i][1] * 100) / 100;
    if (flat.length && flat[flat.length - 2] === lon && flat[flat.length - 1] === lat) continue;
    if (i > 0) cable.km += km(points[i - 1], points[i]);
    flat.push(lon, lat);
  }
  if (flat.length >= 4) cable.lines.push(flat);
}
const cables = [...byKey.values()]
  .filter((c) => c.lines.length && c.km >= MIN_CABLE_KM)
  .map((c) => ({ ...c, km: Math.round(c.km) }))
  .sort((a, b) => b.km - a.km);

const json = JSON.stringify({
  source: 'OpenStreetMap, via the Overpass API',
  licence: 'ODbL 1.0, (c) OpenStreetMap contributors, https://www.openstreetmap.org/copyright',
  fetchedAt: new Date().toISOString(),
  cables,
});
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, json);
const total = cables.reduce((s, c) => s + c.km, 0);
console.log(`${ways.length} ways -> ${cables.length} cables (${cables.filter((c) => c.name).length} named), ${total.toLocaleString('en-US')} km`);
console.log(`Wrote ${OUT} (${(Buffer.byteLength(json) / 1024).toFixed(0)} KB)`);
