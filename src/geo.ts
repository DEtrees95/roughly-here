// Shared geography helpers. EVERY module must use these so that positions agree.
import * as THREE from 'three';
import type { LatLon } from './types';

/** Radius of the globe sphere in scene units. */
export const GLOBE_RADIUS = 1;
export const EARTH_RADIUS_KM = 6371;
/** Furthest two points on Earth can be apart: half the circumference, km. */
export const MAX_SURFACE_KM = Math.PI * EARTH_RADIUS_KM;
/** Nominal speed of light in optical fibre, km per millisecond (about 2/3 c). */
export const FIBRE_KM_PER_MS = 200;
/** Conservative physical upper bound: ITU-T G.652 SMF-28 (~204.19 km/ms) plus 0.5% WGS-84 ellipsoid margin. */
export const MAX_FIBRE_KM_PER_MS = 205.2;

const DEG = Math.PI / 180;

/**
 * Latitude/longitude in degrees to a point on a sphere of radius r.
 * Matches three.js SphereGeometry UVs with an equirectangular texture
 * (u = (lon + 180) / 360, v = (lat + 90) / 180), so textures and vectors agree.
 */
export function latLonToVec3(lat: number, lon: number, r: number = GLOBE_RADIUS, out = new THREE.Vector3()): THREE.Vector3 {
  const phi = (90 - lat) * DEG;
  const theta = (lon + 180) * DEG;
  return out.set(-r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta));
}

export function vec3ToLatLon(v: THREE.Vector3): LatLon {
  const r = v.length();
  if (r === 0) return { lat: 0, lon: 0 };
  const lat = 90 - Math.acos(THREE.MathUtils.clamp(v.y / r, -1, 1)) / DEG;
  let lon = Math.atan2(v.z, -v.x) / DEG - 180;
  if (lon < -180) lon += 360;
  if (lon > 180) lon -= 360;
  return { lat, lon };
}

/** Great-circle distance in km. */
export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(Math.max(0, s))));
}

/** Kilometres on the surface to an angle in radians at the Earth's centre. */
export function kmToRad(km: number): number {
  return km / EARTH_RADIUS_KM;
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** 8-point compass direction from `from` towards `to` (e.g. 'SW'). */
export function compassDirection(from: LatLon, to: LatLon): string {
  const lat1 = from.lat * DEG;
  const lat2 = to.lat * DEG;
  const dLon = (to.lon - from.lon) * DEG;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const deg = (Math.atan2(y, x) / DEG + 360) % 360;
  return COMPASS_8[Math.round(deg / 45) % 8];
}

/** Decodes a base64 string into bytes. */
export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** A closed circle on a sphere of the given radius around a unit direction vector. */
export function circleLoop(
  center: THREE.Vector3,
  angle: number,
  radius: number,
  segments: number,
  material: THREE.Material,
): THREE.LineLoop {
  const east = new THREE.Vector3(0, 1, 0).cross(center);
  if (east.lengthSq() < 1e-8) east.set(1, 0, 0);
  east.normalize();
  const north = new THREE.Vector3().crossVectors(center, east).normalize();
  const pos = new Float32Array(segments * 3);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const ct = sin * Math.cos(t);
    const st = sin * Math.sin(t);
    pos[i * 3] = (center.x * cos + east.x * ct + north.x * st) * radius;
    pos[i * 3 + 1] = (center.y * cos + east.y * ct + north.y * st) * radius;
    pos[i * 3 + 2] = (center.z * cos + east.z * ct + north.z * st) * radius;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return new THREE.LineLoop(geo, material);
}
