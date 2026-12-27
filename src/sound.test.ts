import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_SURFACE_KM } from './geo';

interface MockOsc {
  type: string;
  freq: number;
  startAt: number;
  stopAt: number;
}

function makeAudioHarness(state: AudioContextState = 'running') {
  const oscillators: MockOsc[] = [];
  const masterRamps: { value: number; time: number }[] = [];
  let created = 0;

  class MockAudioContext {
    state: AudioContextState = state;
    currentTime = 1.0;
    destination = {};
    constructor() {
      created++;
    }
    createGain() {
      const isMaster = masterRamps.length === 0 && oscillators.length === 0;
      const param = {
        value: 0.22,
        setValueAtTime: vi.fn((v: number) => {
          param.value = v;
        }),
        linearRampToValueAtTime: vi.fn((v: number) => {
          param.value = v;
        }),
        exponentialRampToValueAtTime: vi.fn((v: number, t: number) => {
          if (v <= 0) throw new RangeError('exponentialRampToValueAtTime target must be > 0');
          param.value = v;
          if (isMaster) masterRamps.push({ value: v, time: t });
        }),
        cancelScheduledValues: vi.fn(),
      };
      return { gain: param, connect: vi.fn() };
    }
    createBiquadFilter() {
      return { type: '', frequency: { value: 0 }, Q: { value: 0 }, connect: vi.fn() };
    }
    createOscillator() {
      const rec: MockOsc = { type: '', freq: 0, startAt: 0, stopAt: 0 };
      oscillators.push(rec);
      return {
        set type(v: string) {
          rec.type = v;
        },
        frequency: {
          setValueAtTime: vi.fn((f: number) => {
            rec.freq = f;
          }),
        },
        connect: vi.fn(),
        start: vi.fn((t: number) => {
          rec.startAt = t;
        }),
        stop: vi.fn((t: number) => {
          rec.stopAt = t;
        }),
      };
    }
    resume = vi.fn(async () => {
      this.state = 'running';
    });
  }

  const storage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: vi.fn((k: string) => storage.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => {
      storage.set(k, v);
    }),
  };

  vi.stubGlobal('window', { AudioContext: MockAudioContext });
  vi.stubGlobal('localStorage', mockLocalStorage);
  return { oscillators, masterRamps, storage, mockLocalStorage, getCreated: () => created };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sound', () => {
  it('persists mute state and notifies listeners', async () => {
    const h = makeAudioHarness();
    const sound = await import('./sound');
    const listener = vi.fn();
    sound.onSound(listener);

    expect(sound.soundEnabled()).toBe(true);
    sound.setSoundEnabled(false);
    expect(sound.soundEnabled()).toBe(false);
    expect(h.storage.get('sol-sound')).toBe('off');
    expect(listener).toHaveBeenCalledTimes(1);

    sound.setSoundEnabled(true);
    expect(sound.soundEnabled()).toBe(true);
    expect(h.storage.get('sol-sound')).toBe('on');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('skips whole-globe rings and maps tighter rings to higher pitch', async () => {
    const h = makeAudioHarness();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const sound = await import('./sound');

    sound.playRingLock(MAX_SURFACE_KM - 50);
    expect(h.oscillators.length).toBe(0);

    sound.playRingLock(15000);
    expect(h.oscillators.length).toBe(2); // fundamental + quiet harmonic overtone
    const farFreq = h.oscillators[0].freq;

    // Within 85 ms burst window: throttled.
    now += 30;
    sound.playRingLock(4000);
    expect(h.oscillators.length).toBe(2);

    // Past 85 ms window with tighter ring: higher pitch.
    now += 100;
    sound.playRingLock(500);
    expect(h.oscillators.length).toBe(4);
    const nearFreq = h.oscillators[2].freq;
    expect(nearFreq).toBeGreaterThan(farFreq);
    expect(h.oscillators.every((o) => o.stopAt > o.startAt)).toBe(true);
  });

  it('suppresses ring and finish sounds when muted and plays 3-note chime when enabled', async () => {
    const h = makeAudioHarness();
    const sound = await import('./sound');

    sound.setSoundEnabled(false);
    sound.playRingLock(1000);
    sound.playFinish();
    expect(h.oscillators.length).toBe(0);

    sound.setSoundEnabled(true);
    sound.playFinish();
    expect(h.oscillators.length).toBe(3);
    expect(h.oscillators.map((o) => o.freq)).toEqual([293.66, 440.0, 739.99]);
    expect(h.oscillators[1].startAt).toBeGreaterThan(h.oscillators[0].startAt);
    expect(h.oscillators[2].startAt).toBeGreaterThan(h.oscillators[1].startAt);
  });
});
