// Kilometres or miles. Everything is computed in kilometres; this only decides how distances are shown.
export type Units = 'km' | 'mi';

const KM_PER_MILE = 1.609344;
const KEY = 'sol-units';
/** Countries where people read road distances in miles. */
const MILE_REGIONS = new Set(['US', 'GB', 'LR', 'MM']);

function initial(): Units {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'km' || saved === 'mi') return saved;
  } catch {
    // storage blocked: fall through to the guess
  }
  try {
    // the browser's language setting usually names a country ("en-US"); maximize() fills it in when it does not
    const region = new Intl.Locale(navigator.language).maximize().region;
    return region && MILE_REGIONS.has(region) ? 'mi' : 'km';
  } catch {
    return 'km';
  }
}

let current: Units = typeof navigator === 'undefined' ? 'km' : initial();
const listeners = new Set<() => void>();

/** The unit in use, which is also its label: "km" or "mi". */
export const units = (): Units => current;

/** A distance in kilometres, as a number in the visitor's unit. */
export const inUnits = (km: number): number => (current === 'mi' ? km / KM_PER_MILE : km);

export function setUnits(next: Units): void {
  if (next === current) return;
  current = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // not remembered, but it still applies for this visit
  }
  for (const fn of listeners) fn();
}

/** Calls `fn` whenever the visitor switches unit. Returns an unsubscribe callback. */
export function onUnits(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
