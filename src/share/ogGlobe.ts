// Pure-TS perspective globe raycaster matching Three.js globe + heat shaders.
// Zero DOM, zero Three.js, zero Node-only APIs (used by the 2D canvas fallback & tests).
import { latLonUnit } from '../sphere';

export interface ShareDisc {
  lat: number;
  lon: number;
  maxKm: number;
  likelyKm: number;
  sigmaKm: number;
}

const DEG = Math.PI / 180;
const EARTH_KM = 6371;
const FOV_DEG = 38;
const HALF_TAN = Math.tan((FOV_DEG * DEG) / 2);
const MAX_PORTRAIT_HALF_TAN = Math.tan((75 * DEG) / 2);

// Colors from src/globe/params.ts & src/heat/params.ts converted to linear RGB.
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function linearToSrgbByte(c: number): number {
  const x = c <= 0 ? 0 : c >= 1 ? 1 : c;
  const s = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}
function hexLinear(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [
    srgbToLinear(((v >> 16) & 255) / 255),
    srgbToLinear(((v >> 8) & 255) / 255),
    srgbToLinear((v & 255) / 255),
  ];
}

// Lookup table for fast linear [0,1] -> sRGB byte conversion.
const LUT_SIZE = 4096;
const LIN_TO_SRGB = new Uint8Array(LUT_SIZE + 1);
for (let i = 0; i <= LUT_SIZE; i++) LIN_TO_SRGB[i] = linearToSrgbByte(i / LUT_SIZE);
function linByte(c: number): number {
  const idx = c <= 0 ? 0 : c >= 1 ? LUT_SIZE : (c * LUT_SIZE + 0.5) | 0;
  return LIN_TO_SRGB[idx];
}

// Lookup tables replacing per-pixel Math.pow calls for Fresnel rim and city lights.
const POW_LUT_SIZE = 1024;
const FRES_POW_LUT = new Float32Array(POW_LUT_SIZE + 1);
const LIGHT_POW_LUT = new Float32Array(POW_LUT_SIZE + 1);
for (let i = 0; i <= POW_LUT_SIZE; i++) {
  const x = i / POW_LUT_SIZE;
  FRES_POW_LUT[i] = Math.pow(x, 3.2);
  LIGHT_POW_LUT[i] = Math.pow(x, 0.75);
}

// Module-level scratch buffers reused across calls to avoid per-frame allocations.
let sBaseR = new Float32Array(0);
let sBaseG = new Float32Array(0);
let sBaseB = new Float32Array(0);
let sSd = new Float32Array(0);
let sConf = new Float32Array(0);
let sHit = new Uint8Array(0);
let sRings: Float32Array[] = [
  new Float32Array(0),
  new Float32Array(0),
  new Float32Array(0),
  new Float32Array(0),
  new Float32Array(0),
];
let sDiscDots = new Float64Array(0);

const BG_LIN = hexLinear('#111418');
const OCEAN_LIN = hexLinear('#161b22');
const LAND_LIN = hexLinear('#2f343c');
const COAST_LIN = hexLinear('#738091');
const COAST_OPACITY = 0.7;
const OCEAN_SHADE = 0.35;
const RIM_INTENSITY = 0.12;
const LIGHTS_LIN = hexLinear('#cfe0ff');
// Slightly below Three.js's 0.8 to compensate for 2x2 max-sampling in og-globe.bin.
const LIGHTS_STRENGTH = 0.58;
const LIGHTS_BY_DAY = 0.3;
const DAY_BOOST = 0.2;
const ATMO_LIN = hexLinear('#8abbff');
const ATMO_INTENSITY = 0.18;
const ATMO_FALLOFF = 5;
const ATMO_SIZE = 1.08;

const RAMP_COLD = hexLinear('#6e2a1c');
const RAMP_MID = hexLinear('#c9502a');
const RAMP_HOT = hexLinear('#f0a23c');
const RAMP_PEAK = hexLinear('#fff3cf');
const RAMP_GAMMA = 0.7;
const HEAT_OPACITY = 0.8;
const HEAT_WASH = 0.14;
const RULED_OUT_OPACITY = 0.22;
const EDGE_LIN = hexLinear('#f3ecdd');
const EDGE_WIDTH = 1.4;
const RING_LIN = hexLinear('#aab4c0');
const RING_OPACITY = 0.2;
const RING_WIDTH = 1.0;
const RING_COUNT = 5;
const CONTOUR_COUNT = 4;
const CONTOUR_OPACITY = 0.18;

// Precomputed key light direction in view space (matches oceanFrag).
const KL_LEN = Math.hypot(-0.55, 0.6, 0.58);
const KLX = -0.55 / KL_LEN;
const KLY = 0.6 / KL_LEN;
const KLZ = 0.58 / KL_LEN;

export interface OgGlobeTexture {
  w: number;
  h: number;
  lc?: Uint8Array;
  land?: Uint8Array;
  coast?: Uint8Array;
  lights: Uint8Array;
  lightsStrength?: number;
}

export interface OgCamera {
  dist: number;
  halfTan: number;
  offsetY: number;
  cx: number;
  cy: number;
  cz: number;
  fx: number;
  fy: number;
  fz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
}

/** Decompresses public/data/og-globe.bin ("OGG1" + uint16BE W + uint16BE H + gzip). */
export async function decodeOgGlobeBin(bytes: Uint8Array): Promise<OgGlobeTexture> {
  if (bytes.byteLength < 10) throw new Error('og-globe.bin too short');
  if (bytes[0] !== 0x4f || bytes[1] !== 0x47 || bytes[2] !== 0x47 || bytes[3] !== 0x31) {
    throw new Error('og-globe.bin bad magic');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint16(4, false);
  const h = view.getUint16(6, false);
  const payload = bytes.subarray(8);
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([payload as unknown as BlobPart]).stream().pipeThrough(ds);
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const expected = w * h * 2;
  if (raw.byteLength !== expected) {
    throw new Error(`og-globe.bin unexpected size ${raw.byteLength} != ${expected}`);
  }
  return {
    w,
    h,
    lc: raw.subarray(0, w * h),
    lights: raw.subarray(w * h, expected),
  };
}

/** Computes the subsolar point (matching src/globe/index.ts). */
export { subsolarLatLon as sunLatLon } from '../sphere';

export function cameraAt(
  latDeg: number,
  lonDeg: number,
  dist: number,
  opts?: { aspect?: number; offsetY?: number },
): OgCamera {
  const lat = Math.max(-82, Math.min(82, latDeg));
  const aspect = opts?.aspect;
  const halfTan =
    aspect && aspect > 0 && aspect < 1 ? Math.min(MAX_PORTRAIT_HALF_TAN, HALF_TAN / aspect) : HALF_TAN;
  const offsetY = Math.max(-0.25, Math.min(0.25, Number.isFinite(opts?.offsetY) ? opts!.offsetY! : 0));
  const [cx, cy, cz] = latLonUnit(lat, lonDeg, dist);
  const fx = -cx / dist;
  const fy = -cy / dist;
  const fz = -cz / dist;
  // R = normalize(cross(F, (0, 1, 0))) = normalize((-fz, 0, fx))
  let rx = -fz;
  let ry = 0;
  let rz = fx;
  const rLen = Math.hypot(rx, rz);
  if (rLen < 1e-6) {
    rx = 1;
    ry = 0;
    rz = 0;
  } else {
    rx /= rLen;
    rz /= rLen;
  }
  // U = cross(R, F)
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;
  return { dist, halfTan, offsetY, cx, cy, cz, fx, fy, fz, rx, ry, rz, ux, uy, uz };
}

export function projectPointRect(
  cam: OgCamera,
  latDeg: number,
  lonDeg: number,
  radius: number,
  width: number,
  height: number,
): { x: number; y: number; visible: boolean } {
  const [px, py, pz] = latLonUnit(latDeg, lonDeg, radius);
  // Front-hemisphere horizon cull matching src/labels/index.ts (p · cam > 1 for unit sphere).
  const facing = (px * cam.cx + py * cam.cy + pz * cam.cz) / radius;
  if (facing <= 1.0) return { x: 0, y: 0, visible: false };
  const dx = px - cam.cx;
  const dy = py - cam.cy;
  const dz = pz - cam.cz;
  const z = dx * cam.fx + dy * cam.fy + dz * cam.fz;
  if (z <= 0.05) return { x: 0, y: 0, visible: false };
  const aspect = width / height;
  const ndcX = (dx * cam.rx + dy * cam.ry + dz * cam.rz) / (z * cam.halfTan * aspect);
  const ndcY = (dx * cam.ux + dy * cam.uy + dz * cam.uz) / (z * cam.halfTan);
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (-ndcY * 0.5 + 0.5 - cam.offsetY) * height,
    visible: true,
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lineMask(distPx: number, widthPx: number): number {
  const h = widthPx * 0.5;
  const e0 = h > 0.5 ? h - 0.5 : 0;
  return 1 - smoothstep(e0, h + 0.5, distPx);
}

function rampColor(t: number, out: [number, number, number]): void {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  const m1 = smoothstep(0, 0.4, x);
  const m2 = smoothstep(0.4, 0.75, x);
  const m3 = smoothstep(0.75, 1.0, x);
  for (let c = 0; c < 3; c++) {
    let v = RAMP_COLD[c] + (RAMP_MID[c] - RAMP_COLD[c]) * m1;
    v += (RAMP_HOT[c] - v) * m2;
    v += (RAMP_PEAK[c] - v) * m3;
    out[c] = v;
  }
}

const BAND_RAD = 0.09; // ~5.15° band where exact Math.acos is needed for boundary & ring AA

interface PreparedDisc {
  ax: number;
  ay: number;
  az: number;
  maxRad: number;
  cosMax: number;
  cosNearLo: number;
  cosNearHi: number;
  likelyRad: number;
  invSigma: number;
}

function prepareDiscList(source: ShareDisc[]): PreparedDisc[] {
  return source.map((d) => {
    const [ax, ay, az] = latLonUnit(d.lat, d.lon, 1);
    const maxRad = Math.min(Math.PI, Math.max(0, d.maxKm / EARTH_KM));
    const likelyRad = Math.max(0, d.likelyKm / EARTH_KM);
    const sigmaRad = Math.max(1e-5, d.sigmaKm / EARTH_KM);
    return {
      ax,
      ay,
      az,
      maxRad,
      cosMax: Math.cos(maxRad),
      cosNearLo: Math.cos(Math.min(Math.PI, maxRad + BAND_RAD)),
      cosNearHi: Math.cos(Math.max(0, maxRad - BAND_RAD)),
      likelyRad,
      invSigma: 1 / sigmaRad,
    };
  });
}

function logLAt(discs: PreparedDisc[], x: number, y: number, z: number): number {
  let sum = 0;
  for (let i = 0; i < discs.length; i++) {
    const d = discs[i];
    let dot = x * d.ax + y * d.ay + z * d.az;
    if (dot > 1) dot = 1;
    else if (dot < -1) dot = -1;
    const zScore = (Math.acos(dot) - d.likelyRad) * d.invSigma;
    sum += zScore * zScore;
  }
  return -0.5 * sum;
}

/** Local feasible peak over the disc subset so exp(logL - peakLogL) stays in [0, 1]. */
function isFeasibleUnit(discs: PreparedDisc[], vx: number, vy: number, vz: number): boolean {
  for (let i = 0; i < discs.length; i++) {
    const d = discs[i];
    if (vx * d.ax + vy * d.ay + vz * d.az < d.cosMax) return false;
  }
  return true;
}

function refinePeak(discs: PreparedDisc[], latDeg: number, lonDeg: number): number {
  const [ex, ey, ez] = latLonUnit(latDeg, lonDeg, 1);
  let best = isFeasibleUnit(discs, ex, ey, ez) ? logLAt(discs, ex, ey, ez) : -Infinity;
  // east = normalize(cross((0, 1, 0), e)) = normalize((ez, 0, -ex))
  let eastX = ez;
  let eastZ = -ex;
  const eLen = Math.hypot(eastX, eastZ);
  let eastY = 0;
  if (eLen < 1e-6) {
    eastX = 1;
    eastY = 0;
    eastZ = 0;
  } else {
    eastX /= eLen;
    eastZ /= eLen;
  }
  // north = cross(e, east)
  const nx = ey * eastZ - ez * eastY;
  const ny = ez * eastX - ex * eastZ;
  const nz = ex * eastY - ey * eastX;
  const step = 0.02;
  for (let a = -2; a <= 2; a++) {
    for (let b = -2; b <= 2; b++) {
      if (a === 0 && b === 0) continue;
      const vx = ex + eastX * (a * step) + nx * (b * step);
      const vy = ey + eastY * (a * step) + ny * (b * step);
      const vz = ez + eastZ * (a * step) + nz * (b * step);
      const inv = 1 / Math.hypot(vx, vy, vz);
      const ux = vx * inv;
      const uy = vy * inv;
      const uz = vz * inv;
      if (!isFeasibleUnit(discs, ux, uy, uz)) continue;
      const l = logLAt(discs, ux, uy, uz);
      if (l > best) best = l;
    }
  }
  return Number.isFinite(best) ? best : logLAt(discs, ex, ey, ez);
}

interface RenderBufferOptions {
  cam: OgCamera;
  tex: OgGlobeTexture | null;
  width: number;
  height: number;
  discs: PreparedDisc[];
  peakCenter: { lat: number; lon: number } | null;
  sun: { lat: number; lon: number } | null;
  strokeScale?: number;
  stride: 3 | 4;
  out: Uint8Array | Uint8ClampedArray;
}

function renderGlobeBuffer(opts: RenderBufferOptions): void {
  const { cam, tex, width, height, discs, peakCenter, sun, stride, out } = opts;
  const strokeScale = opts.strokeScale ?? 1;
  const edgeW = EDGE_WIDTH * strokeScale;
  const ringW = RING_WIDTH * strokeScale;
  const contourW = 1.0 * strokeScale;
  const nDiscs = discs.length;
  const hasHeat = nDiscs > 0;
  const ringLimit = Math.min(RING_COUNT, nDiscs);
  const peakLogL = hasHeat && peakCenter ? refinePeak(discs, peakCenter.lat, peakCenter.lon) : 0;
  const hasSun = Boolean(sun);
  const [sunX, sunY, sunZ] = hasSun ? latLonUnit(sun!.lat, sun!.lon, 1) : [0, 0, 0];
  const aspect = width / height;

  // Pre-fill solid #111418 background so empty sidebars skip raycasting & allocations.
  const bgRByte = linByte(BG_LIN[0]);
  const bgGByte = linByte(BG_LIN[1]);
  const bgBByte = linByte(BG_LIN[2]);
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * stride;
    out[o] = bgRByte;
    out[o + 1] = bgGByte;
    out[o + 2] = bgBByte;
    if (stride === 4) out[o + 3] = 255;
  }

  let x0 = 0;
  let x1 = width;
  let y0 = 0;
  let y1 = height;
  if (cam.dist > ATMO_SIZE + 0.02) {
    const tanLimb = ATMO_SIZE / Math.sqrt(cam.dist * cam.dist - ATMO_SIZE * ATMO_SIZE);
    const maxNdcY = tanLimb / cam.halfTan;
    const maxNdcX = tanLimb / (cam.halfTan * aspect);
    if (maxNdcX < 1) {
      const halfW = maxNdcX * width * 0.5;
      x0 = Math.max(0, Math.floor(width * 0.5 - halfW - 2));
      x1 = Math.min(width, Math.ceil(width * 0.5 + halfW + 2));
    }
    const halfH = maxNdcY * height * 0.5;
    const centerY = height * (0.5 - cam.offsetY);
    y0 = Math.max(0, Math.floor(centerY - halfH - 2));
    y1 = Math.min(height, Math.ceil(centerY + halfH + 2));
  }
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  const total = bw * bh;

  if (sBaseR.length < total) {
    sBaseR = new Float32Array(total);
    sBaseG = new Float32Array(total);
    sBaseB = new Float32Array(total);
  }
  const baseR = sBaseR;
  const baseG = sBaseG;
  const baseB = sBaseB;
  let sdBuf: Float32Array | null = null;
  let confBuf: Float32Array | null = null;
  let hitBuf: Uint8Array | null = null;
  let discDots: Float64Array | null = null;
  let ringBufs: Float32Array[] | null = null;
  if (hasHeat) {
    if (sSd.length < total) {
      sSd = new Float32Array(total);
      sConf = new Float32Array(total);
      sHit = new Uint8Array(total);
      sRings = [
        new Float32Array(total),
        new Float32Array(total),
        new Float32Array(total),
        new Float32Array(total),
        new Float32Array(total),
      ];
    }
    if (sDiscDots.length < nDiscs) sDiscDots = new Float64Array(nDiscs);
    sdBuf = sSd;
    confBuf = sConf;
    hitBuf = sHit;
    ringBufs = sRings;
    discDots = sDiscDots;
  }

  const tw = tex ? tex.w : 0;
  const th = tex ? tex.h : 0;
  const lc = tex?.lc ?? null;
  const landPlane = tex?.land ?? null;
  const coastPlane = tex?.coast ?? null;
  const lightsTex = tex ? tex.lights : null;
  const lightsStrength = tex?.lightsStrength ?? LIGHTS_STRENGTH;
  const hasTex = Boolean(lightsTex && ((landPlane && coastPlane) || lc));
  const cc = cam.dist * cam.dist - 1;
  const inv2Pi = 1 / (2 * Math.PI);
  const invPi = 1 / Math.PI;
  const maxRings = hasHeat ? new Float64Array(ringLimit) : null;
  if (maxRings) for (let i = 0; i < ringLimit; i++) maxRings[i] = discs[i].maxRad;

  // Pass 1: ray-sphere intersection, globe texture/lighting, signed feasible distance, confidence.
  for (let py = y0; py < y1; py++) {
    const ndcY = 1 - ((py + 0.5) / height + cam.offsetY) * 2;
    const dyBase = ndcY * cam.halfTan;
    const rowOff = (py - y0) * bw;
    for (let px = x0; px < x1; px++) {
      const idx = rowOff + (px - x0);
      const ndcX = ((px + 0.5) / width) * 2 - 1;
      const dxBase = ndcX * cam.halfTan * aspect;

      let rdx = cam.fx + cam.rx * dxBase + cam.ux * dyBase;
      let rdy = cam.fy + cam.ry * dxBase + cam.uy * dyBase;
      let rdz = cam.fz + cam.rz * dxBase + cam.uz * dyBase;
      const invLen = 1 / Math.hypot(rdx, rdy, rdz);
      rdx *= invLen;
      rdy *= invLen;
      rdz *= invLen;

      const b = cam.cx * rdx + cam.cy * rdy + cam.cz * rdz;
      const disc = b * b - cc;
      if (disc < 0) {
        // Atmosphere additive glow outside the limb (matches atmoFrag).
        const approach = Math.sqrt(Math.max(0, cam.dist * cam.dist - b * b));
        const h = (approach - 1) / (ATMO_SIZE - 1);
        if (h < 1) {
          const a = Math.pow(1 - (h < 0 ? 0 : h), ATMO_FALLOFF) * ATMO_INTENSITY;
          baseR[idx] = BG_LIN[0] + ATMO_LIN[0] * a;
          baseG[idx] = BG_LIN[1] + ATMO_LIN[1] * a;
          baseB[idx] = BG_LIN[2] + ATMO_LIN[2] * a;
        } else {
          baseR[idx] = BG_LIN[0];
          baseG[idx] = BG_LIN[1];
          baseB[idx] = BG_LIN[2];
        }
        if (hitBuf) hitBuf[idx] = 0;
        if (sdBuf) sdBuf[idx] = -BAND_RAD;
        continue;
      }

      if (hitBuf) hitBuf[idx] = 1;
      const t = -b - Math.sqrt(disc);
      const sx = cam.cx + t * rdx;
      const sy = cam.cy + t * rdy;
      const sz = cam.cz + t * rdz;

      const syClamped = sy > 1 ? 1 : sy < -1 ? -1 : sy;
      let br = OCEAN_LIN[0];
      let bg = OCEAN_LIN[1];
      let bb = OCEAN_LIN[2];
      let lightRaw = 0;

      if (hasTex && lightsTex) {
        // Equirectangular UV matching latLonToVec3 / SphereGeometry.
        let u = Math.atan2(sz, -sx) * inv2Pi + 1;
        if (u >= 1) u -= 1;
        const v = Math.acos(syClamped) * invPi;

        // Bilinear texture lookup on land/coast (or packed lc nibbles) + lights.
        const fx = u * tw - 0.5;
        const fy = Math.max(0, Math.min(th - 1, v * th - 0.5));
        const x0t = Math.floor(fx);
        const y0t = Math.floor(fy);
        const tx = fx - x0t;
        const ty = fy - y0t;
        const xa = ((x0t % tw) + tw) % tw;
        const xb = (xa + 1) % tw;
        const ya = y0t < 0 ? 0 : y0t >= th ? th - 1 : y0t;
        const yb = ya + 1 < th ? ya + 1 : th - 1;
        const rA = ya * tw;
        const rB = yb * tw;
        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;
        let landVal: number;
        let coastVal: number;
        if (landPlane && coastPlane) {
          landVal =
            (landPlane[rA + xa] * w00 +
              landPlane[rA + xb] * w10 +
              landPlane[rB + xa] * w01 +
              landPlane[rB + xb] * w11) /
            255;
          coastVal =
            (coastPlane[rA + xa] * w00 +
              coastPlane[rA + xb] * w10 +
              coastPlane[rB + xa] * w01 +
              coastPlane[rB + xb] * w11) /
            255;
        } else {
          const lc00 = lc![rA + xa];
          const lc10 = lc![rA + xb];
          const lc01 = lc![rB + xa];
          const lc11 = lc![rB + xb];
          landVal = ((lc00 >> 4) * w00 + (lc10 >> 4) * w10 + (lc01 >> 4) * w01 + (lc11 >> 4) * w11) / 15;
          coastVal = ((lc00 & 15) * w00 + (lc10 & 15) * w10 + (lc01 & 15) * w01 + (lc11 & 15) * w11) / 15;
        }
        lightRaw =
          (lightsTex[rA + xa] * w00 + lightsTex[rA + xb] * w10 + lightsTex[rB + xa] * w01 + lightsTex[rB + xb] * w11) /
          255;

        const land = smoothstep(0.35, 0.65, landVal);
        const coast = Math.min(1, coastVal * 1.4) * COAST_OPACITY;
        br = OCEAN_LIN[0] + (LAND_LIN[0] - OCEAN_LIN[0]) * land;
        bg = OCEAN_LIN[1] + (LAND_LIN[1] - OCEAN_LIN[1]) * land;
        bb = OCEAN_LIN[2] + (LAND_LIN[2] - OCEAN_LIN[2]) * land;
        br += (COAST_LIN[0] - br) * coast;
        bg += (COAST_LIN[1] - bg) * coast;
        bb += (COAST_LIN[2] - bb) * coast;
      } else {
        // Subtle procedural 15-degree graticule before og-globe.bin loads.
        const latDeg = 90 - Math.acos(syClamped) * (180 / Math.PI);
        const lonDeg = (Math.atan2(sz, -sx) / Math.PI) * 180;
        const dLat = Math.abs(latDeg - Math.round(latDeg / 15) * 15);
        const cosLat = Math.sqrt(Math.max(0.01, 1 - syClamped * syClamped));
        const dLon = Math.abs(lonDeg - Math.round(lonDeg / 15) * 15) * cosLat;
        if (Math.min(dLat, dLon) < 0.25) {
          const grid = 0.14;
          br += (COAST_LIN[0] - br) * grid;
          bg += (COAST_LIN[1] - bg) * grid;
          bb += (COAST_LIN[2] - bb) * grid;
        }
      }

      // View-space shading & rim lighting matching oceanFrag.
      const nvx = sx * cam.rx + sy * cam.ry + sz * cam.rz;
      const nvy = sx * cam.ux + sy * cam.uy + sz * cam.uz;
      const nvz = -(sx * cam.fx + sy * cam.fy + sz * cam.fz);
      const ndotv = -(nvx * (rdx * cam.rx + rdy * cam.ry + rdz * cam.rz) +
        nvy * (rdx * cam.ux + rdy * cam.uy + rdz * cam.uz) -
        nvz * (rdx * cam.fx + rdy * cam.fy + rdz * cam.fz));
      const key = (nvx * KLX + nvy * KLY + nvz * KLZ) * 0.5 + 0.5;
      const shade = 1 + (0.25 + 1.15 * key * key - 1) * OCEAN_SHADE;
      const fres = ndotv >= 1 ? 0 : ndotv <= 0 ? 1 : FRES_POW_LUT[((1 - ndotv) * POW_LUT_SIZE + 0.5) | 0];
      const night = hasSun ? smoothstep(0.12, -0.18, sx * sunX + sy * sunY + sz * sunZ) : 0.85;
      const dayMul = shade * (1 + DAY_BOOST * (1 - night));
      const lightGlow =
        lightRaw > 0.002
          ? LIGHT_POW_LUT[lightRaw >= 1 ? POW_LUT_SIZE : (lightRaw * POW_LUT_SIZE + 0.5) | 0] *
            lightsStrength *
            (LIGHTS_BY_DAY + (1 - LIGHTS_BY_DAY) * night)
          : 0;

      baseR[idx] = br * dayMul + ATMO_LIN[0] * fres * RIM_INTENSITY + LIGHTS_LIN[0] * lightGlow;
      baseG[idx] = bg * dayMul + ATMO_LIN[1] * fres * RIM_INTENSITY + LIGHTS_LIN[1] * lightGlow;
      baseB[idx] = bb * dayMul + ATMO_LIN[2] * fres * RIM_INTENSITY + LIGHTS_LIN[2] * lightGlow;

      if (hasHeat && sdBuf && confBuf && ringBufs && discDots) {
        // C0-continuous Math.acos fast-path with early exit past ringLimit.
        let feasible = true;
        let nearBoundary = true;
        for (let i = 0; i < ringLimit; i++) {
          const d = discs[i];
          let dot = sx * d.ax + sy * d.ay + sz * d.az;
          if (dot > 1) dot = 1;
          else if (dot < -1) dot = -1;
          discDots[i] = dot;
          if (dot < d.cosMax) feasible = false;
          if (dot < d.cosNearLo) nearBoundary = false;
        }
        if (nearBoundary) {
          for (let i = ringLimit; i < nDiscs; i++) {
            const d = discs[i];
            let dot = sx * d.ax + sy * d.ay + sz * d.az;
            if (dot > 1) dot = 1;
            else if (dot < -1) dot = -1;
            if (dot < d.cosNearLo) {
              nearBoundary = false;
              feasible = false;
              break;
            }
            discDots[i] = dot;
            if (dot < d.cosMax) feasible = false;
          }
        }

        if (feasible) {
          let minMargin = 1e5;
          let sum = 0;
          for (let i = 0; i < nDiscs; i++) {
            const d = discs[i];
            const ang = Math.acos(discDots[i]);
            const m = d.maxRad - ang;
            if (m < minMargin) minMargin = m;
            if (i < ringLimit) ringBufs[i][idx] = m;
            const z = (ang - d.likelyRad) * d.invSigma;
            sum += z * z;
          }
          sdBuf[idx] = minMargin;
          const c = Math.exp(-0.5 * sum - peakLogL);
          confBuf[idx] = c > 1 ? 1 : c < 0 ? 0 : c;
        } else if (nearBoundary) {
          let minMargin = 1e5;
          for (let i = 0; i < nDiscs; i++) {
            const d = discs[i];
            const dot = discDots[i];
            if (dot <= d.cosNearHi) {
              const m = d.maxRad - Math.acos(dot);
              if (m < minMargin) minMargin = m;
              if (i < ringLimit) ringBufs[i][idx] = m;
            } else if (i < ringLimit) {
              ringBufs[i][idx] = BAND_RAD;
            }
          }
          sdBuf[idx] = minMargin < -BAND_RAD ? -BAND_RAD : minMargin;
          confBuf[idx] = 0;
        } else {
          sdBuf[idx] = -BAND_RAD;
          confBuf[idx] = 0;
          for (let i = 0; i < ringLimit; i++) {
            const d = discs[i];
            const dot = discDots[i];
            ringBufs[i][idx] =
              dot >= d.cosNearLo && dot <= d.cosNearHi
                ? d.maxRad - Math.acos(dot)
                : dot < d.cosMax
                  ? -BAND_RAD
                  : BAND_RAD;
          }
        }
      }
    }
  }

  // Pass 2: finite-difference fwidth anti-aliased heat overlay, contours, rings, feasible edge.
  if (!hasHeat || !sdBuf || !confBuf || !hitBuf || !ringBufs || !maxRings) {
    for (let py = y0; py < y1; py++) {
      const lRow = (py - y0) * bw;
      const oRow = py * width;
      for (let px = x0; px < x1; px++) {
        const idx = lRow + (px - x0);
        const o = (oRow + px) * stride;
        out[o] = linByte(baseR[idx]);
        out[o + 1] = linByte(baseG[idx]);
        out[o + 2] = linByte(baseB[idx]);
        if (stride === 4) out[o + 3] = 255;
      }
    }
    return;
  }

  const heatCol: [number, number, number] = [0, 0, 0];
  const levels = CONTOUR_COUNT + 1;
  const bandGuard = BAND_RAD * 0.5;

  for (let py = y0; py < y1; py++) {
    const lRow = (py - y0) * bw;
    const oRow = py * width;
    const nyOff = py + 1 < y1 ? bw : 0;
    for (let px = x0; px < x1; px++) {
      const idx = lRow + (px - x0);
      const o = (oRow + px) * stride;
      if (!hitBuf[idx]) {
        out[o] = linByte(baseR[idx]);
        out[o + 1] = linByte(baseG[idx]);
        out[o + 2] = linByte(baseB[idx]);
        if (stride === 4) out[o + 3] = 255;
        continue;
      }

      const nxOff = px + 1 < x1 ? 1 : 0;
      const sd = sdBuf[idx];
      const sdFw = Math.max(
        (hitBuf[idx + nxOff] ? Math.abs(sdBuf[idx + nxOff] - sd) : 0) +
          (hitBuf[idx + nyOff] ? Math.abs(sdBuf[idx + nyOff] - sd) : 0),
        1e-6,
      );
      const feasible = sd >= 0;

      // Start with heat overlay or ruled-out tint (matching shellFragment non-premultiplied over).
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = RULED_OUT_OPACITY;

      if (feasible) {
        const conf = confBuf[idx];
        const t = Math.pow(conf > 1e-6 ? conf : 1e-6, RAMP_GAMMA);
        rampColor(t, heatCol);
        accR = heatCol[0];
        accG = heatCol[1];
        accB = heatCol[2];
        const w = HEAT_WASH + (1 - HEAT_WASH) * Math.pow(t, 0.7);
        accA = HEAT_OPACITY * (w > 1 ? 1 : w < 0 ? 0 : w);

        // Iso-confidence contours.
        const confFw = Math.max(
          (hitBuf[idx + nxOff] ? Math.abs(confBuf[idx + nxOff] - conf) : 0) +
            (hitBuf[idx + nyOff] ? Math.abs(confBuf[idx + nyOff] - conf) : 0),
          1e-6,
        );
        const f = conf * levels;
        if (f >= 0.5 && f <= CONTOUR_COUNT + 0.5) {
          const contour = lineMask(Math.abs(f - Math.floor(f + 0.5)) / (confFw * levels), contourW) * CONTOUR_OPACITY;
          if (contour > 0.001) {
            const cR = heatCol[0] + (1 - heatCol[0]) * 0.55;
            const cG = heatCol[1] + (1 - heatCol[1]) * 0.55;
            const cB = heatCol[2] + (1 - heatCol[2]) * 0.55;
            const outA = contour + accA * (1 - contour);
            const inv = 1 / Math.max(outA, 1e-5);
            accR = (cR * contour + accR * accA * (1 - contour)) * inv;
            accG = (cG * contour + accG * accA * (1 - contour)) * inv;
            accB = (cB * contour + accB * accA * (1 - contour)) * inv;
            accA = outA;
          }
        }
      }

      // Faint individual hard-limit circles (tightest 5 discs).
      let ring = 0;
      for (let i = 0; i < ringLimit; i++) {
        if (maxRings[i] >= Math.PI - 0.01) continue;
        const buf = ringBufs[i];
        const m = buf[idx];
        if (Math.abs(m) >= bandGuard) continue;
        const mFw = Math.max(
          (hitBuf[idx + nxOff] ? Math.abs(buf[idx + nxOff] - m) : 0) +
            (hitBuf[idx + nyOff] ? Math.abs(buf[idx + nyOff] - m) : 0),
          1e-6,
        );
        const mask = lineMask(Math.abs(m) / mFw, ringW);
        if (mask > ring) ring = mask;
      }
      if (ring > 0.001) {
        const ra = RING_OPACITY * ring;
        const outA = ra + accA * (1 - ra);
        const inv = 1 / Math.max(outA, 1e-5);
        accR = (RING_LIN[0] * ra + accR * accA * (1 - ra)) * inv;
        accG = (RING_LIN[1] * ra + accG * accA * (1 - ra)) * inv;
        accB = (RING_LIN[2] * ra + accB * accA * (1 - ra)) * inv;
        accA = outA;
      }

      // Crisp feasible-region boundary.
      const edgeA = sd > -bandGuard ? lineMask(Math.abs(sd) / sdFw, edgeW) : 0;
      if (edgeA > 0.001) {
        const outA = edgeA + accA * (1 - edgeA);
        const inv = 1 / Math.max(outA, 1e-5);
        accR = (EDGE_LIN[0] * edgeA + accR * accA * (1 - edgeA)) * inv;
        accG = (EDGE_LIN[1] * edgeA + accG * accA * (1 - edgeA)) * inv;
        accB = (EDGE_LIN[2] * edgeA + accB * accA * (1 - edgeA)) * inv;
        accA = outA;
      }

      const ia = 1 - accA;
      out[o] = linByte(baseR[idx] * ia + accR * accA);
      out[o + 1] = linByte(baseG[idx] * ia + accG * accA);
      out[o + 2] = linByte(baseB[idx] * ia + accB * accA);
      if (stride === 4) out[o + 3] = 255;
    }
  }
}

/** Renders a rectangular RGBA buffer for the 2D canvas WebGL fallback (zero DOM/Three.js). */
export function renderGlobeRgba(opts: {
  cam: OgCamera;
  tex: OgGlobeTexture | null;
  width: number;
  height: number;
  discs?: ShareDisc[];
  peakCenter?: { lat: number; lon: number } | null;
  sun?: { lat: number; lon: number } | null;
  strokeScale?: number;
}): Uint8ClampedArray {
  const w = Math.max(1, Math.round(opts.width));
  const h = Math.max(1, Math.round(opts.height));
  const source = opts.discs && opts.discs.length > 0
    ? [...opts.discs].sort((a, b) => a.maxKm - b.maxKm).slice(0, 32)
    : [];
  const discs = source.length > 0 ? prepareDiscList(source) : [];
  const peakCenter = discs.length > 0 ? (opts.peakCenter ?? { lat: source[0].lat, lon: source[0].lon }) : null;
  const rgba = new Uint8ClampedArray(w * h * 4);
  renderGlobeBuffer({
    cam: opts.cam,
    tex: opts.tex,
    width: w,
    height: h,
    discs,
    peakCenter,
    sun: opts.sun ?? null,
    strokeScale: opts.strokeScale,
    stride: 4,
    out: rgba,
  });
  return rgba;
}
