import { describe, expect, it } from 'vitest';
import { compassDirection, decodeBase64, EARTH_RADIUS_KM, haversineKm, kmToRad, latLonToVec3, MAX_SURFACE_KM, vec3ToLatLon } from './geo';

describe('geo helpers', () => {
  it('round-trips lat/lon through unit sphere vectors', () => {
    const cases = [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 90 },
      { lat: 0, lon: -90 },
      { lat: 41.88, lon: -87.63 },
      { lat: -33.87, lon: 151.21 },
      { lat: 51.51, lon: -0.13 },
      { lat: 35.68, lon: 139.69 },
      { lat: -18.14, lon: 179.9 },
      { lat: 18.14, lon: -179.9 },
    ];
    for (const p of cases) {
      const v = latLonToVec3(p.lat, p.lon);
      expect(v.length()).toBeCloseTo(1, 6);
      const back = vec3ToLatLon(v);
      expect(back.lat).toBeCloseTo(p.lat, 4);
      expect(back.lon).toBeCloseTo(p.lon, 4);
    }
    expect(vec3ToLatLon(latLonToVec3(90, 0)).lat).toBeCloseTo(90, 4);
    expect(vec3ToLatLon(latLonToVec3(-90, 0)).lat).toBeCloseTo(-90, 4);
  });

  it('computes haversine distance and radians', () => {
    expect(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 0 })).toBe(0);
    expect(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 180 })).toBeCloseTo(MAX_SURFACE_KM, 3);
    expect(haversineKm({ lat: 0, lon: 0 }, { lat: 90, lon: 0 })).toBeCloseTo((Math.PI / 2) * EARTH_RADIUS_KM, 3);
    expect(kmToRad(EARTH_RADIUS_KM)).toBeCloseTo(1, 6);
  });

  it('computes 8-point compass directions accurately', () => {
    expect(compassDirection({ lat: 0, lon: 0 }, { lat: 10, lon: 0 })).toBe('N');
    expect(compassDirection({ lat: 0, lon: 0 }, { lat: 0, lon: 10 })).toBe('E');
    expect(compassDirection({ lat: 0, lon: 0 }, { lat: -10, lon: 0 })).toBe('S');
    expect(compassDirection({ lat: 0, lon: 0 }, { lat: 0, lon: -10 })).toBe('W');
    expect(compassDirection({ lat: 41.88, lon: -87.63 }, { lat: 32.78, lon: -96.8 })).toBe('SW');
    expect(compassDirection({ lat: 39.74, lon: -104.99 }, { lat: 39.1, lon: -94.58 })).toBe('E');
    expect(compassDirection({ lat: 34.05, lon: -118.24 }, { lat: 37.77, lon: -122.42 })).toBe('NW');
    expect(compassDirection({ lat: 0, lon: 179 }, { lat: 0, lon: -179 })).toBe('E');
  });

  it('decodes base64 strings into raw bytes', () => {
    const bytes = decodeBase64(btoa('hello'));
    expect(Array.from(bytes)).toEqual([104, 101, 108, 108, 111]);
    expect(decodeBase64('').length).toBe(0);
  });
});
