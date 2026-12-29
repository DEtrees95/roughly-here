import { it, expect } from 'vitest';
import { LIVE_ANCHORS } from '../anchors';
import { haversineKm } from '../geo';
import { estimate, mulberry32, simulateRtt, toPingResult, setNetwork, setPeople, decodePeople } from '../estimator';
import { createNetwork, type NetworkFile } from '../network';
import network from '../../public/data/network.json';
import people from '../../public/data/people.json';
import { pickSpread, pickNear, SCOUTS, NEAR_ROUNDS } from './plan';
import { dachScouts } from './dach';
import type { Anchor } from '../types';

const pool = LIVE_ANCHORS.filter(a => a.kind === 'public');
it('covers the seven regional sites within budget, without inventing a Lemgo endpoint', () => {
  const batch = dachScouts(pool, mulberry32(42));
  expect(new Set(batch.map(a => a.id)).size).toBe(SCOUTS);
  expect(batch.length).toBe(SCOUTS);
  expect(batch.slice(0,7).map(a => a.city).sort()).toEqual(
    ['Falkenstein','Frankfurt','Geneva','Munich','Nuremberg','Vienna','Zurich']);
  expect(dachScouts([])).toEqual([]);
  expect(dachScouts(pool.slice(0,2))).toHaveLength(2);
});

it('compares paired synthetic routing scenarios using the unchanged estimator', () => {
  setNetwork(createNetwork(network as unknown as NetworkFile));
  setPeople(decodePeople(people));
  try {
    const cities = [[52.03,8.90],[53.55,9.99],[48.14,11.58],[52.52,13.4],
      [48.21,16.37],[47.27,11.4],[47.38,8.54],[46.2,6.14]];
    for (const scenario of ['normal','Frankfurt+12','Exoscale+9','east+6']) {
      const errors: number[][] = [[],[]];
      for (const [lat,lon] of cities) for (let seed=6;seed<=15;seed++) {
        const pos = {lat,lon};
        const rng = mulberry32(seed);
        const delay = (a: Anchor) =>
          scenario === 'Frankfurt+12' && a.city === 'Frankfurt' ? 12 :
          scenario === 'Exoscale+9' && a.provider === 'exoscale' ? 9 :
          scenario === 'east+6' && a.lon > lon ? 6 : 0;
        const times = new Map(pool.map(a => [a.id,simulateRtt(a,pos,rng)+delay(a)]));
        for (const mode of [0,1]) {
          const random = mulberry32(seed+100);
          const asked: Anchor[] = [];
          function ask(batch: Anchor[]) {
            asked.push(...batch);
            return estimate(asked.map(a => toPingResult(a,times.get(a.id)!)));
          }
          let est = ask(mode ? dachScouts(pool,random) : pickSpread(pool,SCOUTS,random));
          for (const n of NEAR_ROUNDS)
            est = ask(pickNear(pool.filter(a => !asked.includes(a)),asked,est.center,n));
          const km = haversineKm(pos,est.center);
          expect(Number.isFinite(km)).toBe(true);
          errors[mode].push(km);
        }
      }
      const summary = errors.map(row => {
        row.sort((a,b)=>a-b);
        return [Math.round((row[39]+row[40])/2),Math.round(row[75])];
      });
      console.log('DACH-Benchmark',scenario,'global vs regional [median,p95] km',JSON.stringify(summary));
    }
  } finally { setNetwork(null); setPeople(null); }
}, 240000);

it('preserves the round-trip bound, endpoint uncertainty and surface cap', () => {
  const anchor = { ...pool[0], uncertaintyKm: 30 };
  // RTT = 4 ms -> 2 ms each way as a one-way time budget, v_max = 205.2 km/ms.
  expect(toPingResult(anchor, 4).maxKm).toBeCloseTo(440.4, 8);
  expect(toPingResult(anchor, 4).maxKm - toPingResult({...anchor,uncertaintyKm:0},4).maxKm).toBeCloseTo(30,8);
  expect(toPingResult(anchor, 500).maxKm).toBeCloseTo(Math.PI * 6371, 7);
  for (const distance of [10,100,500,1200]) {
    const direct = 2 * distance / 200;
    for (const extra of [0,2,12,25]) {
      const result = toPingResult(anchor,direct+extra);
      expect(result.maxKm).toBeGreaterThanOrEqual(distance + 30);
      expect(result.likelyKm).toBeLessThanOrEqual(result.maxKm);
    }
  }
});
