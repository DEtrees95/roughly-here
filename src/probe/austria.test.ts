import { it, expect } from 'vitest';
import { LIVE_ANCHORS } from '../anchors';
import { haversineKm } from '../geo';
import { estimate, mulberry32, simulateRtt, toPingResult, setNetwork, setPeople, decodePeople } from '../estimator';
import { createNetwork, type NetworkFile } from '../network';
import network from '../../public/data/network.json';
import people from '../../public/data/people.json';
import { pickNear, SCOUTS, NEAR_ROUNDS } from './plan';
import { dachScouts } from './dach';
import type { Anchor } from '../types';

const pool = LIVE_ANCHORS.filter(a => a.kind === 'public');

/** Synthetic sites only. No URLs, no connection to real providers or live catalog. */
const site = (city: string, lat: number, lon: number, n: number): Anchor => ({
  id: 'sim-at-'+n, city, country: 'Austria', lat, lon, uncertaintyKm: 50, provider: 'sim-'+n
});
const vienna = [1,2,3,4].map(n => site('Vienna',48.21,16.37,n));
const regional = [site('Innsbruck',47.27,11.40,1),site('Salzburg',47.80,13.04,2),
  site('Linz',48.31,14.29,3),site('Graz',47.07,15.44,4)];

it('compares four additional co-located vs distributed simulated AT observations', () => {
  setNetwork(createNetwork(network as unknown as NetworkFile));
  setPeople(decodePeople(people));
  try {
    // One reference point per Austrian state. No query point coincides with any new synthetic site.
    const positions = [[48.20,16.34],[48.20,15.63],[47.85,16.52],[48.16,14.03],
      [47.42,12.80],[47.48,12.06],[47.50,9.75],[46.62,14.31],[47.38,15.09]];
    const stats = (arr: number[]) => {
      const row = [...arr].sort((a,b)=>a-b);
      return [row[Math.floor(row.length/2)],row[Math.ceil(.95*row.length)-1]].map(Math.round);
    };
    for (const scenario of ['normal','Vienna+8','western+6']) {
      const errors: number[][] = [[],[],[]];
      for (const [i,[lat,lon]] of positions.entries()) for (let seed=1;seed<=5;seed++) {
        const pos = {lat,lon};
        const key = 31000+i*100+seed;
        const rng = mulberry32(key);
        const delay = (a: Anchor) =>
          scenario === 'Vienna+8' && a.city === 'Vienna' ? 8 :
          scenario === 'western+6' && a.lon < 14 ? 6 : 0;
        const times = new Map(pool.map(a => [a.id,simulateRtt(a,pos,rng)+delay(a)]));
        const asked = dachScouts(pool,mulberry32(key+10000));
        const measure = () => asked.map(a => toPingResult(a,times.get(a.id)!));
        for (const n of NEAR_ROUNDS) {
          const center = estimate(measure()).center;
          asked.push(...pickNear(pool.filter(a=>!asked.includes(a)),asked,center,n));
        }
        for (const [mode,extra] of [[],vienna,regional].entries()) {
          const noise = mulberry32(key+20000);
          const added = extra.map(a => toPingResult(a,simulateRtt(a,pos,noise)+delay(a)));
          const km = haversineKm(pos,estimate([...measure(),...added]).center);
          expect(Number.isFinite(km)).toBe(true);
          errors[mode].push(km);
        }
      }
      console.log('AT-Trial',scenario,'base, +Vienna, +regional [median,p95]',JSON.stringify(errors.map(stats)));
    }
  } finally {setNetwork(null);setPeople(null);}
},240000);
