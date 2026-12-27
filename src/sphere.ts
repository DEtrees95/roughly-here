// Pure spherical coordinate & subsolar math shared by WebGL, 2D fallback, and edge OG rendering.
const DEG = Math.PI / 180;

/** Converts lat/lon (degrees) to [x, y, z] matching THREE.SphereGeometry / src/geo.ts. */
export function latLonUnit(latDeg: number, lonDeg: number, r = 1): [number, number, number] {
  const phi = (90 - latDeg) * DEG;
  const theta = (lonDeg + 180) * DEG;
  const sp = Math.sin(phi);
  return [-r * sp * Math.cos(theta), r * Math.cos(phi), r * sp * Math.sin(theta)];
}

/** Computes the real-time subsolar latitude and longitude (degrees). */
export function subsolarLatLon(date: Date = new Date()): { lat: number; lon: number } {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = (date.getTime() - start) / 86400000;
  const g = ((2 * Math.PI) / 365.24) * (day - 81);
  const lat = 23.44 * Math.sin(g);
  // the sun runs a few minutes fast or slow through the year (the "equation of time")
  const eot = 9.87 * Math.sin(2 * g) - 7.53 * Math.cos(g) - 1.5 * Math.sin(g);
  const hours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const rawLon = -15 * (hours - 12 + eot / 60);
  const lon = ((((rawLon + 180) % 360) + 360) % 360) - 180;
  return { lat, lon };
}
