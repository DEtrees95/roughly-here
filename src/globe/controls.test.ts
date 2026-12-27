import { describe, expect, it } from 'vitest';
import { computeControlSpeeds } from './controls';

describe('computeControlSpeeds', () => {
  it('drastically slows zoomed-in rotation on portrait mobile', () => {
    const zoomed = computeControlSpeeds(1.35, 75, true);
    expect(zoomed.rotateSpeed).toBeCloseTo(0.085, 2);
    expect(zoomed.rotateSpeed).toBeLessThan(0.1);
    expect(zoomed.zoomSpeed).toBeCloseTo(0.3675, 2);
  });

  it('tracks desktop zoom smoothly and scales monotonically with distance', () => {
    const d1 = computeControlSpeeds(1.35, 38, false);
    const d2 = computeControlSpeeds(1.8, 38, false);
    const d3 = computeControlSpeeds(2.45, 38, false);
    const d4 = computeControlSpeeds(3.3, 38, false);

    expect(d1.rotateSpeed).toBeCloseTo(0.044, 2);
    expect(d4.rotateSpeed).toBeCloseTo(0.29, 2);
    expect(d1.rotateSpeed).toBeLessThan(d2.rotateSpeed);
    expect(d2.rotateSpeed).toBeLessThan(d3.rotateSpeed);
    expect(d3.rotateSpeed).toBeLessThan(d4.rotateSpeed);
    expect(d1.zoomSpeed).toBeLessThan(d4.zoomSpeed);
  });

  it('clamps zoomed-out mobile rotateSpeed', () => {
    const out = computeControlSpeeds(3.3, 75, true);
    expect(out.rotateSpeed).toBe(0.55);
    expect(out.zoomSpeed).toBe(0.7);
  });
});
