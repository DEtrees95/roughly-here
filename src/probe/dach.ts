import type { Anchor } from '../types';
import { haversineKm } from '../geo';
import { pickSpread, SAME_PLACE_KM, SCOUTS, SCOUT_PROVIDERS } from './plan';

const countries = new Set(['Germany', 'Austria', 'Switzerland']);

// Spend at most seven of the existing scout slots on distinct DACH sites.
// No user coordinates, country prior or modification to the estimator.
export function dachScouts(anchors: Anchor[], random: () => number = Math.random): Anchor[] {
  const local = anchors.filter(a => countries.has(a.country) && a.provider &&
    SCOUT_PROVIDERS.has(a.provider) && (a.uncertaintyKm ?? Infinity) <= 100);
  const chosen: Anchor[] = [];
  const providers = new Set<string>();
  while (chosen.length < 7) {
    const candidates = local.filter(a => chosen.every(b => haversineKm(a,b) >= SAME_PLACE_KM));
    if (!candidates.length) break;
    // Prefer a narrow footprint first, then an operator not yet represented.
    candidates.sort((a,b) => a.uncertaintyKm! - b.uncertaintyKm! ||
      Number(providers.has(a.provider!)) - Number(providers.has(b.provider!)) ||
      a.id.localeCompare(b.id));
    chosen.push(candidates[0]);
    providers.add(candidates[0].provider!);
  }
  const rest = anchors.filter(a => !chosen.includes(a));
  const remote = rest.filter(a => chosen.every(b => haversineKm(a,b) >= SAME_PLACE_KM));
  const needed = SCOUTS - chosen.length;
  return [...chosen, ...pickSpread(remote.length >= needed ? remote : rest, needed, random)];
}
