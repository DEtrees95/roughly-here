// Subtle synthesized Web Audio cues for ring lock-ins and measurement completion.
import { MAX_SURFACE_KM } from './geo';

const KEY = 'sol-sound';
const MASTER_GAIN = 0.22;
const MIN_GAIN = 0.0001;
const WHOLE_GLOBE_KM = MAX_SURFACE_KM - 115;
const MIN_PING_GAP_MS = 85;
const TIGHTEST_GAP_MS = 40;
/** Warm D-major pentatonic pitches: tighter rings sit subtly higher. */
const SCALE = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99, 880.0];

function initial(): boolean {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'off') return false;
    if (saved === 'on') return true;
  } catch {
    // storage blocked: default to enabled
  }
  return true;
}

let enabled: boolean = typeof window === 'undefined' ? true : initial();
const listeners = new Set<() => void>();

let ctx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let lastPingAt = -Infinity;

function getContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function ensureContext(): { ctx: AudioContext; master: GainNode } | null {
  if (ctx && masterGain) return { ctx, master: masterGain };
  const Ctor = getContextCtor();
  if (!Ctor) return null;
  try {
    const nextCtx = new Ctor();
    const master = nextCtx.createGain();
    const filter = nextCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 2600;
    filter.Q.value = 0.7;
    master.gain.setValueAtTime(enabled ? MASTER_GAIN : MIN_GAIN, nextCtx.currentTime);
    master.connect(filter);
    filter.connect(nextCtx.destination);
    ctx = nextCtx;
    masterGain = master;
    return { ctx: nextCtx, master };
  } catch {
    return null;
  }
}

function scheduleTone(
  audioCtx: AudioContext,
  dest: AudioNode,
  freq: number,
  startAt: number,
  attackSec: number,
  decaySec: number,
  peak: number,
): void {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, startAt);

  gain.gain.setValueAtTime(MIN_GAIN, startAt);
  gain.gain.linearRampToValueAtTime(Math.max(MIN_GAIN, peak), startAt + attackSec);
  gain.gain.exponentialRampToValueAtTime(MIN_GAIN, startAt + attackSec + decaySec);

  osc.connect(gain);
  gain.connect(dest);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(startAt);
  osc.stop(startAt + attackSec + decaySec + 0.02);
}

/** Whether synthesized sound effects are currently enabled. */
export const soundEnabled = (): boolean => enabled;

export function setSoundEnabled(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    // not remembered, still applies for this visit
  }
  if (ctx && masterGain) {
    try {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(MIN_GAIN, masterGain.gain.value), now);
      masterGain.gain.exponentialRampToValueAtTime(on ? MASTER_GAIN : MIN_GAIN, now + (on ? 0.02 : 0.03));
    } catch {
      // ignore if audio context is unavailable or closed
    }
  }
  for (const fn of listeners) fn();
}

/** Calls `fn` whenever the visitor toggles sound on or off. Returns an unsubscribe callback. */
export function onSound(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Lazily creates and resumes the AudioContext inside a user gesture. */
export function unlockSound(): void {
  if (!enabled) return;
  const ready = ensureContext();
  if (!ready) return;
  if (ready.ctx.state !== 'running' && ready.ctx.state !== 'closed') {
    ready.ctx.resume().catch(() => {});
  }
}

/** Resets burst throttling at the start of a new measurement run. */
export function resetSoundState(): void {
  lastPingAt = -Infinity;
}

/** Soft crystalline blip when a ring locks in; tighter rings play subtly higher. */
export function playRingLock(maxKm: number, opts?: { tightest?: boolean; subtle?: boolean }): void {
  if (!enabled || !Number.isFinite(maxKm) || maxKm >= WHOLE_GLOBE_KM) return;
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const minGap = opts?.tightest ? TIGHTEST_GAP_MS : MIN_PING_GAP_MS;
  if (nowMs - lastPingAt < minGap) return;

  const ready = ensureContext();
  if (!ready || ready.ctx.state !== 'running') return;
  lastPingAt = nowMs;

  const tight = Math.max(0, Math.min(1, 1 - maxKm / MAX_SURFACE_KM));
  const freq = SCALE[Math.round(tight * (SCALE.length - 1))];
  const peak = opts?.subtle ? 0.18 : opts?.tightest ? 0.36 : 0.24;
  const decay = opts?.tightest ? 0.26 : 0.16;

  try {
    const t0 = ready.ctx.currentTime;
    scheduleTone(ready.ctx, ready.master, freq, t0, 0.006, decay, peak);
    scheduleTone(ready.ctx, ready.master, freq * 2, t0, 0.004, 0.09, peak * 0.16);
  } catch {
    // ignore audio scheduling failures
  }
}

/** Soft three-note resolving D-major chime when measurement completes. */
export function playFinish(): void {
  if (!enabled) return;
  const ready = ensureContext();
  if (!ready || ready.ctx.state !== 'running') return;
  try {
    const t0 = ready.ctx.currentTime;
    scheduleTone(ready.ctx, ready.master, 293.66, t0, 0.012, 0.68, 0.28);
    scheduleTone(ready.ctx, ready.master, 440.0, t0 + 0.055, 0.012, 0.68, 0.24);
    scheduleTone(ready.ctx, ready.master, 739.99, t0 + 0.115, 0.012, 0.68, 0.2);
  } catch {
    // ignore audio scheduling failures
  }
}

/** Quiet confirmation tone played immediately when unmuting sound. */
export function playToggleCue(): void {
  if (!enabled) return;
  const ready = ensureContext();
  if (!ready) return;
  if (ready.ctx.state !== 'running' && ready.ctx.state !== 'closed') {
    ready.ctx.resume().catch(() => {});
  }
  try {
    const t0 = ready.ctx.currentTime;
    scheduleTone(ready.ctx, ready.master, 587.33, t0, 0.005, 0.11, 0.2);
  } catch {
    // ignore audio scheduling failures
  }
}
