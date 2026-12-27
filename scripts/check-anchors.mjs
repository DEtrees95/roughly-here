// Pings every anchor from this machine and reports which respond and which look wrong.
// Usage: node scripts/check-anchors.mjs <input.json> [--write <output.json>]
// An anchor "looks wrong" if its reply is too fast for the location we have on file, given where
// the other anchors agree this machine is. That usually means a nearby cache answered instead.
import { readFileSync, writeFileSync } from 'node:fs';

const [input, flag, output] = process.argv.slice(2);
if (!input) {
  console.error('Usage: node scripts/check-anchors.mjs <input.json> [--write <output.json>]');
  process.exit(1);
}
if (flag === '--write' && !output) {
  console.error('Missing <output.json> path after --write');
  process.exit(1);
}
const anchors = JSON.parse(readFileSync(input, 'utf8'));
const KM_PER_MS = 200, R = 6371, DEG = Math.PI / 180;
const dist = (a, b) => { const s = Math.sin((b.lat - a.lat) * DEG / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin((b.lon - a.lon) * DEG / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(s))); };

async function time(url) {
  const t0 = performance.now();
  const res = await fetch(url, { method: 'HEAD', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(8000) });
  await res.arrayBuffer().catch(() => {});
  if (res.status >= 300 && res.status < 400) throw new Error(`HTTP_REDIRECT_${res.status}`);
  if (res.status >= 500) throw new Error(`HTTP_${res.status}`);
  return { ms: performance.now() - t0, status: res.status };
}
async function probe(a) {
  try {
    await time(a.url); // warm-up: DNS, TCP and TLS
    let best = Infinity, status = 0;
    for (let i = 0; i < 5; i++) { const r = await time(a.url + (a.url.includes('?') ? '&' : '?') + 'r=' + Math.random().toString(36).slice(2)); best = Math.min(best, r.ms); status = r.status; }
    return { ...a, rttMs: best, status };
  } catch (e) { return { ...a, error: String(e.cause?.code ?? e.name ?? e) }; }
}
const results = [];
const queue = [...anchors];
await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) results.push(await probe(queue.shift())); }));

const ok = results.filter((r) => !r.error);
if (ok.length === 0) {
  console.error(`0/${results.length} anchors responded; aborting without modifying output.`);
  process.exit(1);
}
for (const r of ok) r.maxKm = Math.min(20015, (r.rttMs / 2) * KM_PER_MS + (r.uncertaintyKm ?? 0));
// where do most anchors agree we are? pick the grid point inside the most discs
let bestPt = null, bestCount = -1;
for (let lat = -88; lat <= 88; lat += 2) for (let lon = -180; lon < 180; lon += 2) {
  const p = { lat, lon }; let c = 0;
  for (const r of ok) if (dist(p, r) <= r.maxKm) c++;
  if (c > bestCount) { bestCount = c; bestPt = p; }
}
const suspects = ok.filter((r) => dist(bestPt, r) > r.maxKm + 300);
ok.sort((a, b) => a.rttMs - b.rttMs);
console.log(`responded: ${ok.length}/${results.length}; consensus near ${bestPt.lat},${bestPt.lon} (inside ${bestCount} discs)`);
console.log('\nfastest 12:'); for (const r of ok.slice(0, 12)) console.log(`  ${r.rttMs.toFixed(1).padStart(7)} ms  ${r.id.padEnd(26)} ${r.city} [${r.status}]`);
console.log('\nfailed:'); for (const r of results.filter((r) => r.error)) console.log(`  ${r.id.padEnd(26)} ${r.error}`);
console.log('\nsuspect (too fast for their stated location):'); for (const r of suspects) console.log(`  ${r.id.padEnd(26)} ${r.rttMs.toFixed(1)} ms, limit ${Math.round(r.maxKm)} km, but ${Math.round(dist(bestPt, r))} km from consensus`);
const byProvider = {}; for (const r of results) { const p = (byProvider[r.provider] ??= { ok: 0, fail: 0 }); r.error ? p.fail++ : p.ok++; }
console.log('\nby provider:', JSON.stringify(byProvider));
if (flag === '--write') {
  const bad = new Set([...suspects.map((r) => r.id), ...results.filter((r) => r.error).map((r) => r.id)]);
  const keep = anchors.filter((a) => !bad.has(a.id));
  writeFileSync(output, JSON.stringify(keep, null, 2) + '\n');
  console.log(`\nwrote ${keep.length} anchors to ${output}`);
}
