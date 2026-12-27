// Number formatting and the small "ticking number" tween used across the HUD.
import { inUnits } from '../units';
import { prefersReducedMotion } from '../motion';

const INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatInt(n: number): string {
  return INT.format(Math.round(n));
}

/** Round a distance for display: nearest 10 below 1000, nearest 50 above. */
export function roundKm(km: number): number {
  if (!Number.isFinite(km)) return 0;
  if (km < 1000) return Math.max(10, Math.round(km / 10) * 10);
  return Math.round(km / 50) * 50;
}

/** A distance given in km, rounded for display in the visitor's unit (km or miles). */
export function formatKm(km: number): string {
  return formatInt(roundKm(inUnits(km)));
}

/** A distance given in km, to the whole unit, in the visitor's unit. */
export function formatDist(km: number): string {
  return formatInt(inUnits(km));
}

export function formatLat(lat: number): string {
  return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}`;
}

export function formatLon(lon: number): string {
  return `${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`;
}

export interface Ticker {
  /** Animate towards a value. The first value after clear() is shown immediately. */
  set(value: number): void;
  clear(placeholder: string): void;
}

/** Tweens the number shown in an element so changes "tick" rather than jump. */
export function createTicker(el: HTMLElement, format: (v: number) => string, durationMs = 520): Ticker {
  let current: number | null = null;
  let raf = 0;

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  return {
    set(value) {
      stop();
      if (current === null || prefersReducedMotion() || !Number.isFinite(value)) {
        current = value;
        el.textContent = format(value);
        return;
      }
      const from = current;
      if (from === value) return;
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.max(0, Math.min(1, (now - t0) / durationMs));
        const eased = 1 - Math.pow(1 - p, 3);
        current = from + (value - from) * eased;
        el.textContent = format(current);
        raf = p < 1 ? requestAnimationFrame(step) : 0;
        if (p >= 1) current = value;
      };
      raf = requestAnimationFrame(step);
    },
    clear(placeholder) {
      stop();
      current = null;
      el.textContent = placeholder;
    },
  };
}
