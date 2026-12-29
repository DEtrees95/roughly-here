import { it, expect } from 'vitest';
import { LIVE_ANCHORS } from '../anchors';
import { haversineKm } from '../geo';
import { estimate, estimateWithoutCityBonus, mulberry32, simulateRtt, toPingResult, setNetwork, setPeople, decodePeople, tuning } from '../estimator';
import { createNetwork, type NetworkFile } from '../network';
import network from '../../public/data/network.json';
import people from '../../public/data/people.json';
import { pickNear, NEAR_ROUNDS } from './plan';
import { dachScouts } from './dach';
import type { Anchor } from '../types';

const pool = LIVE_ANCHORS.filter(a => a.kind === 'public');

// Forty reference areas, deliberately not weighted by population. No personal data.
// 8 north, 8 west, 8 east/central, 8 south, then 4 each in AT and CH.
const locations = [
  [54.32,10.14],[53.55,9.99],[53.08,8.80],[52.38,9.73],[53.87,10.69],[53.14,8.21],[53.63,11.41],[54.09,12.13],
  [52.03,8.53],[51.96,7.63],[51.51,7.47],[50.94,6.96],[50.78,6.08],[49.75,6.64],[49.24,6.99],[50.11,8.68],
  [52.52,13.4],[52.4,13.06],[51.34,12.37],[51.05,13.74],[52.13,11.63],[50.98,11.03],[51.31,9.49],[51.76,14.33],
  [48.14,11.58],[49.45,11.08],[48.78,9.18],[48.0,7.85],[49.01,12.10],[48.4,9.99],[49.79,9.94],[47.68,9.17],
  [48.21,16.37],[47.8,13.04],[47.27,11.40],[47.07,15.44],
  [47.38,8.54],[46.95,7.45],[46.20,6.14],[47.05,8.31]
];
const profiles = ['base','metro','provider','west','mobile'];
const groups = ['DE-N','DE-W','DE-O','DE-S','AT','CH'];
type Sample = { region: string; profile: string; data: ReturnType<typeof toPingResult>[]; pos: {lat:number;lon:number} };
const full = process.env.DACH_FULL === '1';
it('compares the population prior on matched DACH connections', () => {
  const peopleGrid = decodePeople(people);
  const old = tuning.peopleBonus;
  setNetwork(createNetwork(network as unknown as NetworkFile));
  setPeople(peopleGrid);
  try {
    const cases: Sample[] = [];
    for (const [i,[lat,lon]] of locations.entries()) {
      for (let j=0;j<(full ? 50 : 1);j++) {
        const key = 81703+i*500+j;
        const random = mulberry32(key);
        const profile = profiles[(i+j)%profiles.length];
        // Small spatial jitter around the reference point. Coordinates are synthetic.
        const pos = {lat:lat+(random()-.5)*.24,lon:lon+(random()-.5)*.36};
        const access = profile === 'mobile' ? 23+random()*15 : random()*9;
        const times = new Map(pool.map(a => {
          const extra = profile==='metro' && a.city==='Frankfurt' ? 12 :
            profile==='provider' && a.provider==='vultr' ? 9 :
            profile==='west' && a.lon<pos.lon ? 6 : profile==='mobile' ? random()*7 : 0;
          return [a.id,simulateRtt(a,pos,random)+access+extra];
        }));
        const asked: Anchor[] = dachScouts(pool,mulberry32(key+100000));
        const measure = () => asked.map(a=>toPingResult(a,times.get(a.id)!));
        for (const n of NEAR_ROUNDS) {
          const center = estimate(measure()).center;
          asked.push(...pickNear(pool.filter(a=>!asked.includes(a)),asked,center,n));
        }
        cases.push({region:groups[i<32 ? Math.floor(i/8) : i<36 ? 4 : 5],profile,data:measure(),pos});
      }
    }
    const check = cases[0].data;
    const baseline = estimate(check);
    const trial = estimateWithoutCityBonus(check);
    expect(tuning.peopleBonus).toBe(old);
    expect(estimate(check).center).toEqual(baseline.center);
    for (const bonus of [old,0]) {
      tuning.peopleBonus=bonus;
      setPeople(peopleGrid);
      if (bonus === 0) expect(estimate(check).center).toEqual(trial.center);
      const rows = cases.map(({pos,data,region,profile})=>{
        const est=estimate(data);
        const km=haversineKm(pos,est.center);
        expect(Number.isFinite(km)).toBe(true);
        return {region,profile,km,hit:km<=est.radiusKm};
      });
      if (full) for (const group of ['DE',...groups,...profiles]) {
        const subset = rows.filter(r=>r.region.startsWith(group) || (r.region.startsWith('DE') && r.profile===group));
        const x=subset.map(r=>r.km).sort((a,b)=>a-b);
        const n=x.length;
        console.log('DE-Study',bonus,group,n,JSON.stringify([
          (x[n/2-1]+x[n/2])/2,x[Math.ceil(.95*n)-1],100*subset.filter(r=>r.hit).length/n
        ].map(v=>Math.round(v*10)/10)));
      }
    }
  } finally {tuning.peopleBonus=old;setPeople(null);setNetwork(null);}
},900000);
