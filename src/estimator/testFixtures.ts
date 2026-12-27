// Deterministic multi-region realistic test runs over the live commercial-cloud anchor list.
// Exercises fixed connection overhead, short-route wandering, random routing stretch, slow detour
// outliers, and browser-like jitter without shipping any personal home-connection recordings.
import { LIVE_ANCHORS } from '../anchors';
import { FIBRE_KM_PER_MS, haversineKm } from '../geo';
import type { Anchor, LatLon, PingResult } from '../types';
import { mulberry32, toPingResult } from './index';

export interface RealisticRun {
  name: string;
  truth: LatLon;
  results: PingResult[];
}

const MS_PER_KM = 2 / FIBRE_KM_PER_MS;

function generateRun(name: string, truth: LatLon, seed: number, anchors: Anchor[] = LIVE_ANCHORS): RealisticRun {
  const rng = mulberry32(seed);
  const overheadMs = 12;
  const results = anchors.map((a) => {
    const d = haversineKm(truth, a);
    const effectiveKm = d + 0.2 * Math.min(d, 3000);
    const inflation = 1.2 + rng() * 0.35;
    const roll = rng();
    const extra = rng();
    const outlierMs = d > 800 && roll < 0.08 ? 40 + extra * 200 : 0;
    // Minimum of 4 samples, matching the live prober's multi-sample refine timing.
    const jitterMs = Math.min(rng(), rng(), rng(), rng()) * 4;
    const rttMs = +(Math.max(1, overheadMs + effectiveKm * inflation * MS_PER_KM + outlierMs + jitterMs)).toFixed(1);
    return toPingResult(a, rttMs);
  });
  return { name, truth, results };
}

export const REALISTIC_RUNS: RealisticRun[] = [
  generateRun('Chicago', { lat: 41.88, lon: -87.63 }, 101),
  generateRun('Frankfurt', { lat: 50.11, lon: 8.68 }, 202),
  generateRun('Tokyo', { lat: 35.68, lon: 139.69 }, 303),
  generateRun('Sydney', { lat: -33.87, lon: 151.21 }, 404),
  generateRun('Sao Paulo', { lat: -23.55, lon: -46.63 }, 505),
];
