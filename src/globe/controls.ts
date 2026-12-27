import { GLOBE_RADIUS } from '../geo';

/**
 * Scales OrbitControls rotateSpeed and zoomSpeed with camera altitude and vertical FOV
 * so dragging tracks the globe surface near 1:1 at every zoom level instead of flying
 * across continents when zoomed in.
 */
export function computeControlSpeeds(
  distance: number,
  fovDeg: number,
  coarsePointer: boolean,
): { rotateSpeed: number; zoomSpeed: number } {
  const altitude = Math.max(0.15, distance - GLOBE_RADIUS);
  const halfTan = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  // In OrbitControls, a full-height drag rotates by 2*pi*rotateSpeed radians.
  // Exact 1:1 surface tracking at the viewport center satisfies 2*pi*r = 2*altitude*halfTan.
  const gain = coarsePointer ? 1.0 : 1.15;
  const rotateSpeed = Math.max(0.035, Math.min(0.55, (altitude * halfTan * gain) / Math.PI));
  const zoomSpeed = Math.max(0.35, Math.min(0.7, 0.28 + 0.25 * altitude));
  return { rotateSpeed, zoomSpeed };
}
