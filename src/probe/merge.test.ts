import { describe, expect, it } from 'vitest';
import type { Anchor, PingResult } from '../types';
import { mergePingResults } from './merge';

function ping(id: string, rttMs: number): PingResult {
  const anchor: Anchor = { id, city: id, country: 'Test', lat: 0, lon: 0, kind: 'public' };
  return { anchor, rttMs, maxKm: rttMs * 100, likelyKm: rttMs * 60, sigmaKm: 150 };
}

describe('mergePingResults', () => {
  it('keeps the strictly smaller RTT for overlapping anchors and appends new ones', () => {
    const prev = [ping('a', 20), ping('b', 10)];
    const next = [ping('a', 12), ping('b', 18), ping('c', 30)];

    const merged = mergePingResults(prev, next);

    expect(merged.map((r) => [r.anchor.id, r.rttMs])).toEqual([
      ['a', 12],
      ['b', 10],
      ['c', 30],
    ]);
  });

  it('does not mutate inputs and preserves prev order', () => {
    const prev = [ping('z', 15), ping('a', 25)];
    const next = [ping('a', 10), ping('m', 40)];

    const merged = mergePingResults(prev, next);

    expect(merged).not.toBe(prev);
    expect(merged).not.toBe(next);
    expect(prev.map((r) => [r.anchor.id, r.rttMs])).toEqual([
      ['z', 15],
      ['a', 25],
    ]);
    expect(next.map((r) => [r.anchor.id, r.rttMs])).toEqual([
      ['a', 10],
      ['m', 40],
    ]);
    expect(merged.map((r) => r.anchor.id)).toEqual(['z', 'a', 'm']);
  });

  it('handles empty inputs', () => {
    const items = [ping('a', 10)];
    expect(mergePingResults([], items)).toEqual(items);
    expect(mergePingResults(items, [])).toEqual(items);
    expect(mergePingResults([], [])).toEqual([]);
  });

  it('ignores non-finite or non-positive RTTs and recovers from corrupt previous values', () => {
    const prev = [ping('a', 12), ping('b', NaN), ping('c', 0)];
    const next = [ping('a', 0), ping('a', NaN), ping('b', 18), ping('c', 22), ping('d', -5)];
    const merged = mergePingResults(prev, next);
    expect(merged.map((r) => [r.anchor.id, r.rttMs])).toEqual([
      ['a', 12],
      ['b', 18],
      ['c', 22],
    ]);
  });
});
