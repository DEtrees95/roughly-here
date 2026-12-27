// Adaptive frame pacing for the WebGL globe: pauses hidden/idle tabs and throttles slow GPUs.

export const IDLE_SLEEP_MS = 30_000;
export const SLOW_GPU_MS = 32;
export const RECOVER_GPU_MS = 7;
const THROTTLE_START_MS = 20;
const ACTIVE_INTERVAL_MS = 0;
const AMBIENT_INTERVAL_MS = 42;
const MAX_INTERVAL_MS = 250;

export interface PacerInput {
  hidden: boolean;
  /** True while camera is moving/dragging/flying/auto-rotating, a run is active, or overlays are settling. */
  busy: boolean;
  reducedMotion: boolean;
  /** Milliseconds since the last user interaction or visual state change. */
  idleMs: number;
  /** Exponential moving average of WebGL frame render time, in milliseconds. */
  emaRenderMs: number;
  /** Current DPR cap (defaults to 2). Used for hysteresis so slow GPUs do not thrash DPR 2 <-> 1. */
  currentPixelRatio?: number;
}

export interface PacerDecision {
  /** When true, stop scheduling requestAnimationFrame until woken by an event. */
  pause: boolean;
  /** Minimum ms between renders (caps high-refresh monitors and gives slow GPUs headroom). */
  minIntervalMs: number;
  /** Renderer pixel ratio cap: 2 normally, stepped down to 1 on slow/software GPUs. */
  maxPixelRatio: number;
}

export function decideRenderCadence(input: PacerInput): PacerDecision {
  const prevPr = input.currentPixelRatio ?? 2;
  const maxPixelRatio =
    prevPr <= 1
      ? input.emaRenderMs > 0 && input.emaRenderMs < RECOVER_GPU_MS
        ? 2
        : 1
      : input.emaRenderMs > SLOW_GPU_MS
        ? 1
        : 2;
  if (input.hidden) {
    return { pause: true, minIntervalMs: 0, maxPixelRatio };
  }
  if (!input.busy && (input.reducedMotion || input.idleMs >= IDLE_SLEEP_MS)) {
    return { pause: true, minIntervalMs: 0, maxPixelRatio };
  }
  const base = input.busy ? ACTIVE_INTERVAL_MS : AMBIENT_INTERVAL_MS;
  const minIntervalMs =
    input.emaRenderMs > THROTTLE_START_MS
      ? Math.max(base, Math.min(MAX_INTERVAL_MS, Math.round(input.emaRenderMs * 2.5)))
      : base;
  return { pause: false, minIntervalMs, maxPixelRatio };
}
