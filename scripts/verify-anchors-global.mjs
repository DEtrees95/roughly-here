// Global multi-vantage-point anchor verifier.
// Unlike check-anchors.mjs (single vantage point), checks CDN/anycast headers, IP geolocation
// mismatch, and Globalping multi-continent HTTPS timings to flag mislocated or anycast hosts.
// Usage: node scripts/verify-anchors-global.mjs [src/anchors/public.json] [--globalping id1,id2,...]
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const gpFlagIdx = args.indexOf('--globalping');
const gpExplicit = gpFlagIdx >= 0 ? (args[gpFlagIdx + 1] ?? '').split(',').filter(Boolean) : [];
const input = args.find((a, i) => !a.startsWith('--') && i !== gpFlagIdx + 1) ?? resolve(ROOT, 'src', 'anchors', 'public.json');

const R = 6371;
const DEG = Math.PI / 180;
const distKm = (a, b) => {
  const s =
    Math.sin(((b.lat - a.lat) * DEG) / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(((b.lon - a.lon) * DEG) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
};

const TIER1 = new Set([
  'aws',
  'azure',
  'oracle',
  'vultr',
  'linode',
  'digitalocean',
  'ovh',
  'scaleway',
  'hetzner',
  'exoscale',
  'binarylane',
]);

async function gpCheck(anchor) {
  const u = new URL(anchor.url);
  const locations = [{ continent: 'NA' }, { continent: 'EU' }, { continent: 'AS' }, { continent: 'OC' }];
  const r1 = await fetch('https://api.globalping.io/v1/measurements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'http',
      target: u.hostname,
      locations,
      measurementOptions: { protocol: 'HTTPS', request: { method: 'HEAD', path: u.pathname || '/' } },
    }),
  });
  const m = await r1.json();
  if (!m.id) return { id: anchor.id, error: JSON.stringify(m) };
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const r2 = await fetch(`https://api.globalping.io/v1/measurements/${m.id}`);
    const d = await r2.json();
    if (d.status !== 'in-progress') {
      const probes = (d.results ?? []).map((res) => ({
        city: `${res.probe?.city ?? '?'}, ${res.probe?.country ?? '?'}`,
        tcpMs: res.result?.timings?.tcp ?? null,
        firstByteMs: res.result?.timings?.firstByte ?? null,
        status: res.result?.statusCode ?? null,
        ip: res.result?.resolvedAddress ?? null,
      }));
      return { id: anchor.id, probes };
    }
  }
  return { id: anchor.id, error: 'timeout' };
}

const anchors = JSON.parse(readFileSync(input, 'utf8'));
console.log(`Auditing ${anchors.length} anchors from ${input}...`);

const rows = [];
for (let i = 0; i < anchors.length; i += 25) {
  const chunk = anchors.slice(i, i + 25);
  const out = await Promise.all(
    chunk.map(async (a) => {
      const host = new URL(a.url).hostname;
      let ip = null;
      let dnsErr = null;
      try {
        ip = (await lookup(host, { family: 4 })).address;
      } catch (e) {
        dnsErr = e.code || String(e);
      }
      let status = null;
      let cdn = '';
      let httpErr = null;
      try {
        const r = await fetch(a.url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
        status = r.status;
        const srv = r.headers.get('server') || '';
        const via = r.headers.get('via') || '';
        cdn = [
          r.headers.get('cf-ray') ? 'CF' : '',
          r.headers.get('x-served-by') || r.headers.get('x-fastly-request-id') ? 'FASTLY' : '',
          r.headers.get('x-amz-cf-id') ? 'CLOUDFRONT' : '',
          r.headers.get('x-akamai-transformed') || /akamai/i.test(srv) ? 'AKAMAI' : '',
          /cloudflare|fastly|cloudfront|bunnycdn|sucuri|edgecast/i.test(`${srv} ${via}`) ? `SRV:${srv}` : '',
        ]
          .filter(Boolean)
          .join(',');
      } catch (e) {
        httpErr = e.name || String(e);
      }
      let geo = null;
      if (ip && (!TIER1.has(a.provider) || gpExplicit.includes(a.id))) {
        try {
          const g = await fetch(`https://ipinfo.io/${ip}/json`, { signal: AbortSignal.timeout(5000) }).then((r) =>
            r.ok ? r.json() : null,
          );
          if (g?.loc) {
            const [lat, lon] = g.loc.split(',').map(Number);
            geo = { city: g.city, country: g.country, lat, lon, org: g.org, km: Math.round(distKm(a, { lat, lon })) };
          }
        } catch {
          // ignore ipinfo lookup error
        }
      }
      return { anchor: a, ip, dnsErr, status, httpErr, cdn, geo };
    }),
  );
  rows.push(...out);
}

const dnsFails = rows.filter((r) => r.dnsErr);
const httpFails = rows.filter((r) => !r.dnsErr && (r.httpErr || (typeof r.status === 'number' && r.status >= 500)));
const cdnHits = rows.filter((r) => r.cdn && r.anchor.provider !== 'linode');
const mismatches = rows.filter((r) => r.geo && r.geo.km > 250).sort((a, b) => b.geo.km - a.geo.km);

console.log(
  `Done: dnsFails=${dnsFails.length}, httpFails=${httpFails.length}, cdnHits=${cdnHits.length}, nonTier1GeoMismatches(>250km)=${mismatches.length}`,
);

if (dnsFails.length) {
  console.log('\nDNS failures:');
  for (const r of dnsFails) console.log(`  ${r.anchor.id} (${r.anchor.city}, ${r.anchor.country}): ${r.dnsErr}`);
}
if (httpFails.length) {
  console.log('\nHTTP failures (timeout / 5xx):');
  for (const r of httpFails)
    console.log(`  ${r.anchor.id} (${r.anchor.city}, ${r.anchor.country}): ${r.httpErr ?? r.status}`);
}
if (cdnHits.length) {
  console.log('\nCDN headers detected:');
  for (const r of cdnHits)
    console.log(`  ${r.anchor.id} (${r.anchor.city}, ${r.anchor.country}): ${r.cdn}`);
}
if (mismatches.length) {
  console.log('\nIP geolocation mismatches (>250 km):');
  for (const r of mismatches) {
    console.log(
      `  ${r.anchor.id.padEnd(26)} | ${r.anchor.city}, ${r.anchor.country} -> ${r.geo.city}, ${r.geo.country} (${r.geo.km} km) | ${r.geo.org}`,
    );
  }
}

const gpTargets = (
  gpExplicit.length > 0
    ? rows.filter((r) => gpExplicit.includes(r.anchor.id))
    : mismatches
).slice(0, 10);

if (gpTargets.length > 0) {
  console.log(`\nRunning Globalping multi-continent checks on ${gpTargets.length} anchor(s)...`);
  const gpOut = await Promise.all(gpTargets.map((r) => gpCheck(r.anchor)));
  for (const o of gpOut) {
    console.log(`\n  ${o.id}:`);
    if (o.error) {
      console.log(`    ERROR: ${o.error}`);
      continue;
    }
    for (const p of o.probes) {
      console.log(`    ${p.city.padEnd(24)} | tcp=${p.tcpMs}ms firstByte=${p.firstByteMs}ms status=${p.status} ip=${p.ip}`);
    }
  }
}
