import { describe, expect, it } from 'vitest';
import networkFile from '../../public/data/network.json';
import { createNetwork, type NetworkFile } from './index';

const file = networkFile as unknown as NetworkFile;
const net = createNetwork(file);
const hasCables = file.edges.length > 0;

const chicago = { lat: 41.88, lon: -87.63 };
const newYork = { lat: 40.7, lon: -74 };
const london = { lat: 51.5, lon: -0.1 };
const tokyo = { lat: 35.7, lon: 139.7 };
const honolulu = { lat: 21.3, lon: -157.9 };
const midAtlantic = { lat: 35, lon: -40 };

describe('land and cable network', () => {
  it('knows land from sea, including small islands', () => {
    expect(net.isLand(chicago.lat, chicago.lon)).toBe(true);
    expect(net.isLand(honolulu.lat, honolulu.lon)).toBe(true);
    expect(net.isLand(midAtlantic.lat, midAtlantic.lon)).toBe(false);
  });

  it('goes straight over land', () => {
    const [route] = net.routesFrom(chicago, [newYork]);
    expect(route!.hops).toHaveLength(1);
    expect(route!.hops[0].kind).toBe('land');
    expect(route!.km).toBeCloseTo(route!.directKm, 0);
  });

  it('finds no route from open sea, so callers fall back to a straight line', () => {
    expect(net.routesFrom(midAtlantic, [newYork])[0]).toBeNull();
  });

  it.skipIf(hasCables)('without cable data, knows no way across an ocean', () => {
    expect(net.routesFrom(chicago, [london])[0]).toBeNull();
  });

  it.skipIf(!hasCables)('crosses oceans on cables, a little longer than a straight line', () => {
    const routes = net.routesFrom(chicago, [london, tokyo, honolulu]);
    for (const route of routes) {
      expect(route).not.toBeNull();
      expect(route!.hops.some((h) => h.kind === 'cable')).toBe(true);
      expect(route!.km / route!.directKm).toBeGreaterThanOrEqual(1);
      expect(route!.km / route!.directKm).toBeLessThanOrEqual(1.95);
      for (let i = 1; i < route!.hops.length; i++) expect(route!.hops[i].from).toEqual(route!.hops[i - 1].to);
    }
  });

  it.skipIf(!hasCables)('never emits superluminal cable edges shorter than great-circle distance', () => {
    const toRad = Math.PI / 180;
    const gc = (aLat: number, aLon: number, bLat: number, bLon: number) => {
      const s =
        Math.sin(((bLat - aLat) * toRad) / 2) ** 2 +
        Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(((bLon - aLon) * toRad) / 2) ** 2;
      return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, s))));
    };
    for (let e = 0; e < file.edges.length; e += 5) {
      const a = file.edges[e];
      const b = file.edges[e + 1];
      const km = file.edges[e + 2];
      expect(km, `edge ${e / 5}`).toBeGreaterThanOrEqual(gc(file.nodeLat[a], file.nodeLon[a], file.nodeLat[b], file.nodeLon[b]) - 1);
    }
  });

  it.skipIf(!hasCables)('returns null for near-shore sea origins and routes cross-sea hubs over cables', () => {
    // ~50 km off the New Jersey coast (inside coastal wide grid, outside unwidened routeLand)
    expect(net.routesFrom({ lat: 39.8, lon: -73.4 }, [newYork])[0]).toBeNull();
    const pairs: [{ lat: number; lon: number }, { lat: number; lon: number }, string][] = [
      [london, { lat: 6.45, lon: 3.4 }, 'London->Lagos'],
      [london, { lat: -33.92, lon: 18.42 }, 'London->CapeTown'],
      [{ lat: 25.76, lon: -80.19 }, { lat: -23.55, lon: -46.63 }, 'Miami->SaoPaulo'],
      [{ lat: 22.32, lon: 114.17 }, { lat: 25.03, lon: 121.56 }, 'HK->Taipei'],
      [{ lat: 35.18, lon: 129.08 }, tokyo, 'Busan->Tokyo'],
      [london, tokyo, 'London->Tokyo'],
      [honolulu, tokyo, 'Honolulu->Tokyo'],
    ];
    for (const [orig, dest, label] of pairs) {
      const [route] = net.routesFrom(orig, [dest]);
      expect(route, label).not.toBeNull();
      expect(route!.hops.some((h) => h.kind === 'cable'), `${label} uses cable`).toBe(true);
      expect(route!.km / route!.directKm, `${label} detour`).toBeGreaterThanOrEqual(1);
      expect(route!.km / route!.directKm, `${label} detour`).toBeLessThanOrEqual(1.95);
      for (let i = 1; i < route!.hops.length; i++) {
        expect(route!.hops[i].from, `${label} hop ${i}`).toEqual(route!.hops[i - 1].to);
      }
    }
  });
});
