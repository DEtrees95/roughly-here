import { afterEach, describe, expect, it } from 'vitest';
import { setUnits } from '../units';
import { formatDist, formatInt, formatKm, formatLat, formatLon, roundKm } from './format';

afterEach(() => {
  setUnits('km');
});

describe('format helpers', () => {
  it('formats integers and rounded distances', () => {
    expect(formatInt(1234.6)).toBe('1,235');
    expect(roundKm(NaN)).toBe(0);
    expect(roundKm(Infinity)).toBe(0);
    expect(roundKm(3)).toBe(10);
    expect(roundKm(146)).toBe(150);
    expect(roundKm(994)).toBe(990);
    expect(roundKm(1024)).toBe(1000);
    expect(roundKm(1026)).toBe(1050);

    setUnits('km');
    expect(formatKm(146)).toBe('150');
    expect(formatDist(146.4)).toBe('146');

    setUnits('mi');
    expect(formatKm(160.9344)).toBe('100');
    expect(formatDist(160.9344)).toBe('100');
  });

  it('formats latitudes and longitudes with hemispheres', () => {
    expect(formatLat(41.88)).toBe('41.88° N');
    expect(formatLat(-33.87)).toBe('33.87° S');
    expect(formatLon(8.68)).toBe('8.68° E');
    expect(formatLon(-87.63)).toBe('87.63° W');
  });
});
