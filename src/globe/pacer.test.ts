import { describe, expect, it } from 'vitest';
import { decideRenderCadence, IDLE_SLEEP_MS } from './pacer';

describe('decideRenderCadence', () => {
  it('pauses immediately when the tab is hidden', () => {
    const d = decideRenderCadence({
      hidden: true,
      busy: true,
      reducedMotion: false,
      idleMs: 0,
      emaRenderMs: 4,
    });
    expect(d.pause).toBe(true);
    expect(d.minIntervalMs).toBe(0);
    expect(d.maxPixelRatio).toBe(2);
  });

  it('allows full refresh rate on active interaction/flight with DPR 2 on fast GPUs', () => {
    const d = decideRenderCadence({
      hidden: false,
      busy: true,
      reducedMotion: false,
      idleMs: 0,
      emaRenderMs: 5,
    });
    expect(d).toEqual({ pause: false, minIntervalMs: 0, maxPixelRatio: 2 });
  });

  it('paces settled ambient state down to ~24 fps, pauses under reduced motion, and sleeps after idle timeout', () => {
    expect(
      decideRenderCadence({
        hidden: false,
        busy: false,
        reducedMotion: false,
        idleMs: 1000,
        emaRenderMs: 5,
      }),
    ).toEqual({ pause: false, minIntervalMs: 42, maxPixelRatio: 2 });

    expect(
      decideRenderCadence({
        hidden: false,
        busy: false,
        reducedMotion: true,
        idleMs: 0,
        emaRenderMs: 5,
      }).pause,
    ).toBe(true);

    expect(
      decideRenderCadence({
        hidden: false,
        busy: false,
        reducedMotion: false,
        idleMs: IDLE_SLEEP_MS,
        emaRenderMs: 5,
      }).pause,
    ).toBe(true);
  });

  it('steps down DPR and adds compositor breathing room on slow/software GPUs', () => {
    const d = decideRenderCadence({
      hidden: false,
      busy: true,
      reducedMotion: false,
      idleMs: 0,
      emaRenderMs: 45,
    });
    expect(d.pause).toBe(false);
    expect(d.maxPixelRatio).toBe(1);
    expect(d.minIntervalMs).toBeGreaterThanOrEqual(112);
  });

  it('applies hysteresis before stepping DPR back up from 1 to 2', () => {
    expect(
      decideRenderCadence({
        hidden: false,
        busy: true,
        reducedMotion: false,
        idleMs: 0,
        emaRenderMs: 20,
        currentPixelRatio: 1,
      }).maxPixelRatio,
    ).toBe(1);

    expect(
      decideRenderCadence({
        hidden: false,
        busy: true,
        reducedMotion: false,
        idleMs: 0,
        emaRenderMs: 10,
        currentPixelRatio: 1,
      }).maxPixelRatio,
    ).toBe(1);

    expect(
      decideRenderCadence({
        hidden: false,
        busy: true,
        reducedMotion: false,
        idleMs: 0,
        emaRenderMs: 6,
        currentPixelRatio: 1,
      }).maxPixelRatio,
    ).toBe(2);
  });
});
