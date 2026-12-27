// Heat overlay: per-pixel likelihood shell, disc rings, anchor dots, estimate marker and VPN pin.
import * as THREE from 'three';
import type { Estimate, HeatHandle, PingResult, VpnVerdict } from '../types';
import { GLOBE_RADIUS, kmToRad, latLonToVec3 } from '../geo';
import { heatParams } from './params';
import { prefersReducedMotion } from '../motion';

const MAX_ANCHORS = 64;
const SHELL_RADIUS = GLOBE_RADIUS * 1.006;
const ANCHOR_RADIUS = GLOBE_RADIUS * 1.012;
const ESTIMATE_RADIUS = GLOBE_RADIUS * 1.016;
const VPN_RADIUS = GLOBE_RADIUS * 1.019;
const ARC_SEGMENTS = 64;
/** Effective radius used for a disc that covers the whole globe: never produces an edge or ring. */
const WHOLE_GLOBE = 10;
const RING_FADE_S = 0.6;
const ANCHOR_PULSE_S = 1.2;

// ---------------------------------------------------------------- shaders

const shellVertex = /* glsl */ `
varying vec3 vPos;
void main() {
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const shellFragment = /* glsl */ `
uniform vec4 uA[64]; // xyz = anchor direction, w = effective (animated) max radius, radians
uniform vec4 uB[64]; // x = likely radius, y = sigma, z = ring intensity, w = likelihood weight 0..1
uniform int uCount;
uniform float uPeakLogL;
uniform float uTime;
uniform float uFade;
uniform vec4 uEst; // xyz = estimate direction, w = 1 when present

uniform vec3 uCold;
uniform vec3 uMid;
uniform vec3 uHot;
uniform vec3 uPeak;
uniform float uGamma;
uniform float uOpacity;
uniform float uWash;
uniform vec3 uTint;
uniform float uTintOpacity;
uniform vec3 uEdgeColor;
uniform float uEdgeWidth;
uniform float uEdgeBright;
uniform float uEdgeGlow;
uniform vec3 uRingColor;
uniform float uRingOpacity;
uniform float uRingWidth;
uniform float uContours;
uniform float uContourCount;
uniform float uContourOpacity;
uniform float uShimmer;
uniform float uPixelRatio;

varying vec3 vPos;

vec3 ramp(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(uCold, uMid, smoothstep(0.0, 0.4, t));
  c = mix(c, uHot, smoothstep(0.4, 0.75, t));
  c = mix(c, uPeak, smoothstep(0.75, 1.0, t));
  return c;
}

// 1 on a line of the given pixel width, anti-aliased. distPx = distance from the line centre in pixels.
float lineMask(float distPx, float widthPx) {
  float h = widthPx * 0.5;
  return 1.0 - smoothstep(max(h - 0.5, 0.0), h + 0.5, distPx);
}

// Non-premultiplied "over" compositing.
vec4 over(vec4 dst, vec3 c, float a) {
  a = clamp(a, 0.0, 1.0);
  float outA = a + dst.a * (1.0 - a);
  vec3 outC = (c * a + dst.rgb * dst.a * (1.0 - a)) / max(outA, 1e-5);
  return vec4(outC, outA);
}

void main() {
  if (uCount < 1 || uFade <= 0.0) discard;

  vec3 n = normalize(vPos);
  // Screen-space derivatives taken once, outside the loop; per-anchor gradients are derived analytically.
  vec3 dnx = dFdx(n);
  vec3 dny = dFdy(n);

  float sd = 1.0e5;   // signed angular distance to the feasible boundary (positive inside)
  vec3 sdDir = vec3(0.0, 1.0, 0.0);
  float sdC = 1.0;
  float sum = 0.0;
  float ring = 0.0;

  for (int i = 0; i < 64; i++) {
    if (i >= uCount) break;
    vec4 a = uA[i];
    vec4 b = uB[i];
    if (sd < -0.18 && b.z <= 0.001) continue;
    if (a.w > 3.15 && sd < 0.0 && b.z <= 0.001) continue;
    float c = clamp(dot(n, a.xyz), -1.0, 1.0);
    float d = acos(c);
    float m = a.w - d;
    if (m < sd) {
      sd = m;
      sdDir = a.xyz;
      sdC = c;
    }
    if (sd >= 0.0 && b.w > 0.0) {
      float z = (d - b.x) / max(b.y, 1.0e-5);
      sum += b.w * z * z;
    }
    if (b.z > 0.001 && abs(m) < 0.12) {
      float s = sqrt(max(1.0 - c * c, 1.0e-6));
      float fw = max(length(vec2(dot(dnx, a.xyz), dot(dny, a.xyz))) / s, 1.0e-7);
      ring = max(ring, b.z * lineMask(abs(m) / fw, uRingWidth * uPixelRatio));
    }
  }

  float feasible = step(0.0, sd);
  float rawConf = clamp(exp(clamp(-0.5 * sum - uPeakLogL, -80.0, 0.0)), 0.0, 1.0);
  float conf = feasible * rawConf;
  float confFw = max(fwidth(rawConf), 1.0e-6);

  // Slow pulses travelling outward from the estimate (or plain scan bands before there is one).
  float shim = 1.0;
  if (uShimmer > 0.0) {
    float wave = sin(n.y * 140.0 + uTime * 1.5);
    if (uEst.w > 0.5) {
      float de = acos(clamp(dot(n, uEst.xyz), -1.0, 1.0));
      wave = sin(de * 90.0 - uTime * 2.2);
    }
    shim = 1.0 + uShimmer * 0.35 * wave;
  }

  float t = pow(max(conf, 1.0e-6), uGamma);
  vec3 heatCol = ramp(t) * shim;
  float heatA = uOpacity * clamp(uWash + (1.0 - uWash) * pow(t, 0.7), 0.0, 1.0) * mix(1.0, shim, 0.5);

  vec4 acc = feasible > 0.5
    ? vec4(heatCol, clamp(heatA, 0.0, 1.0))
    : vec4(uTint, clamp(uTintOpacity, 0.0, 1.0));

  // Iso-confidence contours.
  float levels = uContourCount + 1.0;
  float f = conf * levels;
  float contour = lineMask(abs(f - floor(f + 0.5)) / (confFw * levels), uPixelRatio);
  contour *= step(0.5, f) * step(f, uContourCount + 0.5) * feasible * uContours;
  acc = over(acc, mix(heatCol, vec3(1.0), 0.55), contour * uContourOpacity);

  // Individual hard-limit circles (dim).
  float ringGain = max(ring, 0.0);
  acc = over(acc, uRingColor * (1.0 + max(ringGain - 1.0, 0.0) * 0.6), uRingOpacity * ringGain);

  // Feasible-region boundary: soft glow, then the crisp line.
  float edgePx = 1.0e5;
  if (abs(sd) < 0.18) {
    float sdS = sqrt(max(1.0 - sdC * sdC, 1.0e-6));
    float sdFw = max(length(vec2(dot(dnx, sdDir), dot(dny, sdDir))) / sdS, 1.0e-7);
    edgePx = abs(sd) / sdFw;
  }
  float edgeW = uEdgeWidth * uPixelRatio;
  float glow = exp(-edgePx / (edgeW * 3.0 + 2.0 * uPixelRatio)) * uEdgeGlow;
  acc = over(acc, uEdgeColor * uEdgeBright, glow * 0.6);
  acc = over(acc, uEdgeColor * uEdgeBright, lineMask(edgePx, edgeW));

  acc.a *= clamp(uFade, 0.0, 1.0);
  gl_FragColor = acc;
  #include <colorspace_fragment>
  #include <dithering_fragment>
}
`;

const pointsVertex = /* glsl */ `
attribute float aPulse;
uniform float uSize;
uniform float uPixelRatio;
varying float vPulse;
void main() {
  vPulse = aPulse;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = max(uSize, 0.5) * uPixelRatio * 4.0;
}
`;

const pointsFragment = /* glsl */ `
uniform vec3 uColor;
varying float vPulse;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  float core = 1.0 - smoothstep(0.2, 0.28, r);
  float halo = exp(-r * r * 7.0) * 0.3 * (1.0 - smoothstep(0.8, 1.0, r));
  float ringR = mix(0.25, 0.92, 1.0 - vPulse);
  float pulse = (1.0 - smoothstep(0.0, 0.09, abs(r - ringR))) * vPulse;
  float a = clamp(max(core, pulse) + halo, 0.0, 1.0);
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor * (1.0 + vPulse * 1.5), a);
  #include <colorspace_fragment>
}
`;

const markerVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// uMode: 0 = estimate crosshair, 1 = VPN claim rejected (struck ring), 2 = VPN claim neutral.
const markerFragment = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uMode;
uniform float uOpacity;
uniform float uAnimate;
varying vec2 vUv;

float ringMask(float r, float r0, float halfW, float aa) {
  return 1.0 - smoothstep(halfW, halfW + aa, abs(r - r0));
}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float aa = max(fwidth(r) * 1.5, 1.0e-4);
  float a = 0.0;
  float ph = fract(uTime * 0.55);

  if (uMode < 0.5) {
    a = max(a, ringMask(r, 0.32, 0.022, aa));
    a = max(a, 1.0 - smoothstep(0.055, 0.055 + aa, r));
    float axis = min(abs(p.x), abs(p.y));
    float tick = (1.0 - smoothstep(0.018, 0.018 + aa, axis)) * smoothstep(0.44, 0.44 + aa, r) * (1.0 - smoothstep(0.74, 0.74 + aa, r));
    a = max(a, tick);
    a = max(a, ringMask(r, mix(0.32, 0.95, ph), 0.016, aa) * (1.0 - ph) * 0.8 * uAnimate);
  } else if (uMode < 1.5) {
    a = max(a, ringMask(r, 0.5, 0.035, aa));
    float d1 = abs(p.x - p.y) * 0.70710678;
    float d2 = abs(p.x + p.y) * 0.70710678;
    float strike = (1.0 - smoothstep(0.04, 0.04 + aa, min(d1, d2))) * (1.0 - smoothstep(0.8, 0.8 + aa, r));
    a = max(a, strike);
    a = max(a, ringMask(r, mix(0.5, 0.97, ph), 0.016, aa) * (1.0 - ph) * 0.7 * uAnimate);
  } else {
    a = max(a, ringMask(r, 0.5, 0.03, aa));
    a = max(a, 1.0 - smoothstep(0.12, 0.12 + aa, r));
  }

  // Dark backing so the marker stays legible over the bright heat peak.
  float shadow = 0.4 * (1.0 - smoothstep(0.2, 0.9, r));
  float outA = a + shadow * (1.0 - a);
  if (outA * uOpacity < 0.004) discard;
  gl_FragColor = vec4(uColor * a / max(outA, 1.0e-5), outA * uOpacity);
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------- helpers

interface Entry {
  id: string;
  dir: THREE.Vector3;
  maxRad: number;
  likelyRad: number;
  sigmaRad: number;
  /** Seconds since this anchor first reported. */
  age: number;
  /** Smoothed 0..1: is this one of the tightest rings currently shown. */
  shown: number;
}

interface DotEntry {
  id: string;
  dir: THREE.Vector3;
  age: number;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function easeOutCubic(p: number): number {
  const q = 1 - clamp01(p);
  return 1 - q * q * q;
}

function safeNumber(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function angleBetween(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1));
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);

function placeOnSurface(mesh: THREE.Object3D, dir: THREE.Vector3, radius: number, size: number): void {
  mesh.position.copy(dir).multiplyScalar(radius);
  mesh.quaternion.setFromUnitVectors(Z_AXIS, dir);
  mesh.scale.setScalar(size);
}

function makeMarker(mode: number, renderOrder: number): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    vertexShader: markerVertex,
    fragmentShader: markerFragment,
    uniforms: {
      uColor: { value: new THREE.Color('#ffffff') },
      uTime: { value: 0 },
      uMode: { value: mode },
      uOpacity: { value: 1 },
      uAnimate: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.visible = false;
  mesh.renderOrder = renderOrder;
  return mesh;
}

// ---------------------------------------------------------------- module

export function createHeat(): HeatHandle {
  const root = new THREE.Group();
  root.name = 'heat';

  // ---- shell
  const uA = new Float32Array(MAX_ANCHORS * 4);
  const uB = new Float32Array(MAX_ANCHORS * 4);
  for (let i = 0; i < MAX_ANCHORS; i++) {
    uA[i * 4 + 1] = 1; // a valid unit direction for unused slots
    uA[i * 4 + 3] = WHOLE_GLOBE;
    uB[i * 4 + 1] = 1;
  }

  const shellUniforms = {
    uA: { value: uA },
    uB: { value: uB },
    uCount: { value: 0 },
    uPeakLogL: { value: 0 },
    uTime: { value: 0 },
    uFade: { value: 0 },
    uEst: { value: new THREE.Vector4(0, 1, 0, 0) },
    uCold: { value: new THREE.Color(heatParams.rampCold) },
    uMid: { value: new THREE.Color(heatParams.rampMid) },
    uHot: { value: new THREE.Color(heatParams.rampHot) },
    uPeak: { value: new THREE.Color(heatParams.rampPeak) },
    uGamma: { value: Math.max(0.01, heatParams.rampGamma) },
    uOpacity: { value: clamp01(heatParams.heatOpacity) },
    uWash: { value: clamp01(heatParams.heatWash) },
    uTint: { value: new THREE.Color(heatParams.ruledOutColor) },
    uTintOpacity: { value: clamp01(heatParams.ruledOutOpacity) },
    uEdgeColor: { value: new THREE.Color(heatParams.edgeColor) },
    uEdgeWidth: { value: Math.max(0.1, heatParams.edgeWidth) },
    uEdgeBright: { value: Math.max(0, heatParams.edgeBrightness) },
    uEdgeGlow: { value: Math.max(0, heatParams.edgeGlow) },
    uRingColor: { value: new THREE.Color(heatParams.ringColor) },
    uRingOpacity: { value: clamp01(heatParams.ringOpacity) },
    uRingWidth: { value: Math.max(0.1, heatParams.ringWidth) },
    uContours: { value: heatParams.contours ? 1 : 0 },
    uContourCount: { value: Math.max(1, Math.round(heatParams.contourCount)) },
    uContourOpacity: { value: clamp01(heatParams.contourOpacity) },
    uShimmer: { value: Math.max(0, heatParams.shimmer) },
    uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
  };

  const shellMaterial = new THREE.ShaderMaterial({
    vertexShader: shellVertex,
    fragmentShader: shellFragment,
    uniforms: shellUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
    toneMapped: false,
  });
  const shell = new THREE.Mesh(new THREE.SphereGeometry(SHELL_RADIUS, 96, 64), shellMaterial);
  shell.name = 'heat-shell';
  shell.renderOrder = 10;
  shell.visible = false;
  root.add(shell);

  // ---- anchor dots (pre-allocated capacity avoids GPU VBO churn/leaks on normal runs)
  let dotCapacity = 256;
  let anchorPositions = new Float32Array(dotCapacity * 3);
  let anchorPulses = new Float32Array(dotCapacity);
  let anchorGeometry = new THREE.BufferGeometry();
  let anchorPosAttr = new THREE.BufferAttribute(anchorPositions, 3);
  let anchorPulseAttr = new THREE.BufferAttribute(anchorPulses, 1);
  anchorPosAttr.setUsage(THREE.DynamicDrawUsage);
  anchorPulseAttr.setUsage(THREE.DynamicDrawUsage);
  anchorGeometry.setAttribute('position', anchorPosAttr);
  anchorGeometry.setAttribute('aPulse', anchorPulseAttr);
  anchorGeometry.setDrawRange(0, 0);
  let lastPr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const anchorUniforms = {
    uColor: { value: new THREE.Color(heatParams.anchorColor) },
    uSize: { value: heatParams.anchorSize },
    uPixelRatio: { value: lastPr },
  };
  const anchorPoints = new THREE.Points(
    anchorGeometry,
    new THREE.ShaderMaterial({
      vertexShader: pointsVertex,
      fragmentShader: pointsFragment,
      uniforms: anchorUniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }),
  );
  anchorPoints.name = 'heat-anchors';
  anchorPoints.frustumCulled = false;
  anchorPoints.renderOrder = 11;
  root.add(anchorPoints);

  // ---- estimate marker
  const estimateMarker = makeMarker(0, 13);
  estimateMarker.name = 'heat-estimate';
  (estimateMarker.material.uniforms.uColor.value as THREE.Color).set(heatParams.estimateColor);
  root.add(estimateMarker);

  // ---- VPN pin and arc
  const vpnMarker = makeMarker(1, 14);
  vpnMarker.name = 'heat-vpn';
  root.add(vpnMarker);

  const arcPositions = new Float32Array((ARC_SEGMENTS + 1) * 3);
  const arcGeometry = new THREE.BufferGeometry();
  const arcPosAttr = new THREE.BufferAttribute(arcPositions, 3);
  arcPosAttr.setUsage(THREE.DynamicDrawUsage);
  arcGeometry.setAttribute('position', arcPosAttr);
  const arcMaterial = new THREE.LineBasicMaterial({
    color: heatParams.vpnRejectColor,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  const arc = new THREE.Line(arcGeometry, arcMaterial);
  arc.name = 'heat-vpn-arc';
  arc.frustumCulled = false;
  arc.renderOrder = 12;
  arc.visible = false;
  root.add(arc);

  // ---- static config constants
  root.visible = heatParams.visible;
  const ringDuration = Math.max(0.01, heatParams.ringAnimDuration);
  const ringSweepFrom = Math.max(1, heatParams.ringSweepFrom);
  const ringFlash = Math.max(0, heatParams.ringFlash);
  const ringCount = Math.max(0, Math.round(heatParams.ringCount));
  const estimateSize = Math.max(0.001, heatParams.estimateSize);
  const vpnSize = Math.max(0.001, heatParams.vpnSize);

  // ---- state
  let entries: Entry[] = [];
  let dotEntries: DotEntry[] = [];
  let peakTarget = 0;
  let truncatedPeak = 0;
  /** True when there are more results than shader slots, so only the tightest are drawn. */
  let truncated = false;
  let hasEstimate = false;
  let estimateShown = false;
  let estimateAlpha = 0;
  const estTarget = new THREE.Vector3(0, 1, 0);
  const estCurrent = new THREE.Vector3(0, 1, 0);
  const lastArcEst = new THREE.Vector3(NaN, NaN, NaN);
  let fade = 0;
  let resultsDirty = false;
  let dotsDirty = false;
  let settled = true;
  let lastReduced = prefersReducedMotion();
  estimateMarker.material.uniforms.uAnimate.value = lastReduced ? 0 : 1;
  vpnMarker.material.uniforms.uAnimate.value = lastReduced ? 0 : 1;

  let vpn: VpnVerdict | null = null;
  const vpnDir = new THREE.Vector3(0, 1, 0);
  let vpnAge = 0;
  let vpnDirty = false;

  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();

  /** -0.5 * sum(w_i * z_i^2) at a unit direction, with the current animation weights. */
  function logLAt(dir: THREE.Vector3, weights: Float32Array | null): number {
    let sum = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const z = (angleBetween(dir, e.dir) - e.likelyRad) / Math.max(e.sigmaRad, 1e-5);
      sum += (weights ? weights[i] : 1) * z * z;
    }
    return -0.5 * sum;
  }

  /** Local feasible peak over the shader's 64-anchor subset so truncated heatmaps never clip or dim. */
  function isFeasibleDir(dir: THREE.Vector3): boolean {
    for (let i = 0; i < entries.length; i++) {
      if (angleBetween(dir, entries[i].dir) > entries[i].maxRad + 1e-6) return false;
    }
    return true;
  }

  function refineTruncatedPeak(): number {
    let best = isFeasibleDir(estTarget) ? logLAt(estTarget, null) : -Infinity;
    const east = new THREE.Vector3(0, 1, 0).cross(estTarget);
    if (east.lengthSq() < 1e-8) east.set(1, 0, 0);
    east.normalize();
    const north = new THREE.Vector3().crossVectors(estTarget, east).normalize();
    const step = 0.02;
    for (let a = -2; a <= 2; a++) {
      for (let b = -2; b <= 2; b++) {
        if (a === 0 && b === 0) continue;
        tmpA.copy(estTarget).addScaledVector(east, a * step).addScaledVector(north, b * step).normalize();
        if (!isFeasibleDir(tmpA)) continue;
        const l = logLAt(tmpA, null);
        if (l > best) best = l;
      }
    }
    return Number.isFinite(best) ? best : logLAt(estTarget, null);
  }

  const weights = new Float32Array(MAX_ANCHORS);
  const order: number[] = [];

  function ensureDotCapacity(needed: number): void {
    if (needed <= dotCapacity) return;
    while (dotCapacity < needed) dotCapacity *= 2;
    anchorPositions = new Float32Array(dotCapacity * 3);
    anchorPulses = new Float32Array(dotCapacity);
    anchorPosAttr = new THREE.BufferAttribute(anchorPositions, 3);
    anchorPulseAttr = new THREE.BufferAttribute(anchorPulses, 1);
    anchorPosAttr.setUsage(THREE.DynamicDrawUsage);
    anchorPulseAttr.setUsage(THREE.DynamicDrawUsage);
    const nextGeo = new THREE.BufferGeometry();
    nextGeo.setAttribute('position', anchorPosAttr);
    nextGeo.setAttribute('aPulse', anchorPulseAttr);
    anchorGeometry.dispose();
    anchorGeometry = nextGeo;
    anchorPoints.geometry = anchorGeometry;
  }

  function setResults(results: PingResult[], estimate: Estimate | null): void {
    const prevDots = new Map<string, DotEntry>();
    for (const d of dotEntries) prevDots.set(d.id, d);
    const nextDots: DotEntry[] = [];
    for (const r of results) {
      const old = prevDots.get(r.anchor.id);
      const dir = latLonToVec3(r.anchor.lat, r.anchor.lon, 1, old ? old.dir : new THREE.Vector3()).normalize();
      if (old) {
        nextDots.push(old);
        prevDots.delete(r.anchor.id);
      } else {
        nextDots.push({ id: r.anchor.id, dir, age: 0 });
      }
    }
    dotEntries = nextDots;
    ensureDotCapacity(dotEntries.length);

    let list = results;
    truncated = list.length > MAX_ANCHORS;
    if (truncated) {
      // Keep the most constraining discs; the shader has 64 slots.
      list = [...list].sort((a, b) => a.maxKm - b.maxKm).slice(0, MAX_ANCHORS);
    }
    const previous = new Map<string, Entry>();
    for (const e of entries) previous.set(e.id, e);

    const next: Entry[] = [];
    for (const r of list) {
      const maxRad = Math.max(0, safeNumber(kmToRad(r.maxKm), Math.PI));
      const likelyRad = Math.max(0, safeNumber(kmToRad(r.likelyKm), maxRad));
      const sigmaRad = Math.max(1e-5, safeNumber(kmToRad(r.sigmaKm), 0.1));
      const old = previous.get(r.anchor.id);
      const dir = latLonToVec3(r.anchor.lat, r.anchor.lon, 1, old ? old.dir : new THREE.Vector3()).normalize();
      if (old) {
        old.maxRad = maxRad;
        old.likelyRad = likelyRad;
        old.sigmaRad = sigmaRad;
        next.push(old);
        previous.delete(r.anchor.id);
      } else {
        next.push({ id: r.anchor.id, dir, maxRad, likelyRad, sigmaRad, age: 0, shown: 0 });
      }
    }
    entries = next;
    order.length = 0;
    for (let i = 0; i < entries.length; i++) order.push(i);
    order.sort((a, b) => entries[a].maxRad - entries[b].maxRad);

    if (estimate && Number.isFinite(estimate.center.lat) && Number.isFinite(estimate.center.lon)) {
      latLonToVec3(estimate.center.lat, estimate.center.lon, 1, estTarget).normalize();
      peakTarget = safeNumber(estimate.peakLogL, 0);
      if (!estimateShown) {
        estCurrent.copy(estTarget); // first appearance: nothing to glide from
        estimateShown = true;
      }
      hasEstimate = true;
    } else {
      hasEstimate = false;
      peakTarget = 0;
    }
    truncatedPeak = truncated && hasEstimate ? refineTruncatedPeak() : peakTarget;
    resultsDirty = true;
    dotsDirty = true;
    settled = false;
  }

  function setVpn(verdict: VpnVerdict | null): void {
    vpn = verdict;
    vpnAge = 0;
    vpnDirty = true;
    if (verdict) {
      latLonToVec3(verdict.claim.lat, verdict.claim.lon, 1, vpnDir).normalize();
      const vu = vpnMarker.material.uniforms;
      vu.uMode.value = verdict.ruledOut ? 1 : 2;
      (vu.uColor.value as THREE.Color).set(verdict.ruledOut ? heatParams.vpnRejectColor : heatParams.vpnNeutralColor);
      arcMaterial.color.set(heatParams.vpnRejectColor);
    }
  }

  function reset(): void {
    entries = [];
    dotEntries = [];
    order.length = 0;
    peakTarget = 0;
    truncatedPeak = 0;
    truncated = false;
    hasEstimate = false;
    estimateShown = false;
    estimateAlpha = 0;
    fade = 0;
    resultsDirty = false;
    dotsDirty = false;
    settled = true;
    vpn = null;
    vpnAge = 0;
    vpnDirty = false;
    lastArcEst.set(NaN, NaN, NaN);
    shellUniforms.uCount.value = 0;
    shellUniforms.uFade.value = 0;
    shellUniforms.uPeakLogL.value = 0;
    shellUniforms.uEst.value.w = 0;
    shell.visible = false;
    anchorGeometry.setDrawRange(0, 0);
    estimateMarker.visible = false;
    vpnMarker.visible = false;
    arc.visible = false;
  }

  function update(t: number, dt: number, pixelRatio?: number): void {
    if (!root.visible) return;
    const reduced = prefersReducedMotion();
    const step = Math.max(0, safeNumber(dt, 0));
    shellUniforms.uTime.value = t;
    estimateMarker.material.uniforms.uTime.value = t;
    vpnMarker.material.uniforms.uTime.value = t;

    if (reduced !== lastReduced) {
      lastReduced = reduced;
      const animate = reduced ? 0 : 1;
      estimateMarker.material.uniforms.uAnimate.value = animate;
      vpnMarker.material.uniforms.uAnimate.value = animate;
      settled = false;
    }

    const pr = pixelRatio ?? (typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1);
    if (pr !== lastPr) {
      lastPr = pr;
      anchorUniforms.uPixelRatio.value = pr;
      shellUniforms.uPixelRatio.value = pr;
    }

    const count = entries.length;
    const dotCount = dotEntries.length;

    if (!settled || resultsDirty || dotsDirty) {
      const shownBlend = 1 - Math.exp(-step * 6);
      let animating = false;
      let anyUnsettled = false;

      for (let rank = 0; rank < count; rank++) {
        const i = order[rank];
        const e = entries[i];
        e.age = reduced ? Math.max(e.age + step, ringDuration + RING_FADE_S + ANCHOR_PULSE_S) : e.age + step;
        const p = clamp01(e.age / ringDuration);
        if (p < 1) {
          animating = true;
          anyUnsettled = true;
        }
        const eased = easeOutCubic(p);

        // Effective hard radius: sweeps inward to maxRad. A disc covering the globe constrains nothing.
        let eff = WHOLE_GLOBE;
        if (e.maxRad < Math.PI - 1e-3) {
          const start = Math.min(Math.PI + 0.05, e.maxRad * ringSweepFrom + 0.15);
          eff = start + (e.maxRad - start) * eased;
        }

        const target = rank < ringCount ? 1 : 0;
        if (reduced || Math.abs(target - e.shown) <= 1e-3) {
          e.shown = target;
        } else {
          e.shown += (target - e.shown) * shownBlend;
          anyUnsettled = true;
        }
        // Flash: full strength while sweeping, then fades back to the steady state.
        const flash = p < 1 ? 1 : Math.max(0, 1 - (e.age - ringDuration) / RING_FADE_S);
        if (flash > 0) anyUnsettled = true;
        const ringValue = Math.max(e.shown, flash) * (1 + ringFlash * (1 - p));

        weights[i] = eased;
        uA[rank * 4] = e.dir.x;
        uA[rank * 4 + 1] = e.dir.y;
        uA[rank * 4 + 2] = e.dir.z;
        uA[rank * 4 + 3] = eff;
        uB[rank * 4] = e.likelyRad;
        uB[rank * 4 + 1] = e.sigmaRad;
        uB[rank * 4 + 2] = ringValue;
        uB[rank * 4 + 3] = eased;
      }

      let dotsAnimating = dotsDirty;
      for (let i = 0; i < dotCount; i++) {
        const d = dotEntries[i];
        if (dotsDirty || d.age < ANCHOR_PULSE_S) {
          d.age = reduced ? Math.max(d.age + step, ANCHOR_PULSE_S) : d.age + step;
          if (dotsDirty) {
            anchorPositions[i * 3] = d.dir.x * ANCHOR_RADIUS;
            anchorPositions[i * 3 + 1] = d.dir.y * ANCHOR_RADIUS;
            anchorPositions[i * 3 + 2] = d.dir.z * ANCHOR_RADIUS;
          }
          const pulse = reduced ? 0 : Math.max(0, 1 - d.age / ANCHOR_PULSE_S);
          anchorPulses[i] = pulse;
          if (pulse > 0) anyUnsettled = true;
          dotsAnimating = true;
        }
      }
      if (dotsAnimating) {
        if (dotsDirty) anchorPosAttr.needsUpdate = true;
        anchorPulseAttr.needsUpdate = true;
        anchorGeometry.setDrawRange(0, dotCount);
      }

      // Estimate marker glides towards the newest interim estimate.
      if (hasEstimate) {
        if (reduced || estCurrent.distanceToSquared(estTarget) <= 1e-10) {
          estCurrent.copy(estTarget);
        } else {
          const k = 1 - Math.exp(-step * 5);
          tmpA.copy(estCurrent).lerp(estTarget, k);
          if (tmpA.lengthSq() > 1e-8) estCurrent.copy(tmpA).normalize();
          else estCurrent.copy(estTarget);
          anyUnsettled = true;
        }
      }
      const alphaTarget = hasEstimate ? 1 : 0;
      if (reduced || Math.abs(alphaTarget - estimateAlpha) <= 1e-3) {
        estimateAlpha = alphaTarget;
      } else {
        estimateAlpha += (alphaTarget - estimateAlpha) * (1 - Math.exp(-step * 8));
        anyUnsettled = true;
      }

      // Normalisation. Settled: exact peakLogL (or local 64-anchor peak when truncated).
      let peak = 0;
      if (hasEstimate && count > 0) {
        if (animating) {
          const offset = truncated ? 0 : safeNumber(peakTarget - logLAt(estTarget, null), 0);
          peak = Math.max(logLAt(estTarget, weights), logLAt(estCurrent, weights)) + offset;
        } else {
          peak = truncated ? truncatedPeak : peakTarget;
        }
      }
      shellUniforms.uPeakLogL.value = safeNumber(peak, 0);
      shellUniforms.uCount.value = count;
      shellUniforms.uEst.value.set(estCurrent.x, estCurrent.y, estCurrent.z, hasEstimate ? 1 : 0);

      const nextFade = count > 0 ? (reduced ? 1 : Math.min(1, fade + step / 0.35)) : 0;
      if (nextFade !== fade) fade = nextFade;
      if (count > 0 && fade < 1) anyUnsettled = true;
      shellUniforms.uFade.value = fade;
      shell.visible = count > 0;

      estimateMarker.visible = estimateShown && estimateAlpha > 0.01 && count > 0;
      if (estimateMarker.visible) {
        placeOnSurface(estimateMarker, estCurrent, ESTIMATE_RADIUS, estimateSize);
        estimateMarker.material.uniforms.uOpacity.value = estimateAlpha;
      }

      resultsDirty = false;
      dotsDirty = false;
      settled = !anyUnsettled;
    }

    // VPN pin and arc.
    if (vpn) {
      const animatingVpn = vpnDirty || vpnAge <= 1.2;
      const estMoved = estCurrent.distanceToSquared(lastArcEst) > 1e-12;
      if (animatingVpn || estMoved) {
        if (animatingVpn) vpnAge = reduced ? Math.max(vpnAge + step, 1.3) : vpnAge + step;
        const appear = clamp01(vpnAge / 0.4);
        const vu = vpnMarker.material.uniforms;
        vu.uOpacity.value = appear;
        placeOnSurface(vpnMarker, vpnDir, VPN_RADIUS, vpnSize * (1 + 0.6 * (1 - easeOutCubic(appear))));
        vpnMarker.visible = true;

        const showArc = vpn.ruledOut && hasEstimate;
        arc.visible = showArc;
        if (showArc) {
          if (vpnDirty || estMoved) {
            const angle = angleBetween(vpnDir, estCurrent);
            const sinAngle = Math.sin(angle);
            const antipodal = angle > Math.PI - 1e-3;
            if (antipodal) {
              tmpA.set(0, 1, 0).cross(vpnDir);
              if (tmpA.lengthSq() < 1e-8) tmpA.set(1, 0, 0).cross(vpnDir);
              tmpA.normalize();
            }
            const lift = Math.min(0.12, 0.05 * angle);
            for (let s = 0; s <= ARC_SEGMENTS; s++) {
              const f = s / ARC_SEGMENTS;
              if (antipodal) {
                tmpB.copy(vpnDir).multiplyScalar(Math.cos(f * angle)).addScaledVector(tmpA, Math.sin(f * angle));
              } else if (sinAngle > 1e-4) {
                const wa = Math.sin((1 - f) * angle) / sinAngle;
                const wb = Math.sin(f * angle) / sinAngle;
                tmpB.copy(vpnDir).multiplyScalar(wa).addScaledVector(estCurrent, wb);
              } else {
                tmpB.copy(vpnDir).lerp(estCurrent, f);
              }
              if (tmpB.lengthSq() < 1e-10) tmpB.copy(vpnDir);
              tmpB.normalize().multiplyScalar(ANCHOR_RADIUS + lift * Math.sin(Math.PI * f));
              arcPositions[s * 3] = tmpB.x;
              arcPositions[s * 3 + 1] = tmpB.y;
              arcPositions[s * 3 + 2] = tmpB.z;
            }
            arcPosAttr.needsUpdate = true;
            lastArcEst.copy(estCurrent);
          }
          // Draw the arc out from the claim towards the estimate.
          const drawn = Math.max(2, Math.round((ARC_SEGMENTS + 1) * easeOutCubic((vpnAge - 0.2) / 0.9)));
          arcGeometry.setDrawRange(0, Math.min(ARC_SEGMENTS + 1, drawn));
          arcMaterial.opacity = 0.75 * clamp01((vpnAge - 0.2) / 0.3);
        }
        vpnDirty = false;
      }
    } else if (vpnDirty) {
      vpnMarker.visible = false;
      arc.visible = false;
      lastArcEst.set(NaN, NaN, NaN);
      vpnDirty = false;
    }
  }

  return {
    object: root,
    setResults,
    setVpn,
    reset,
    update,
    isSettled: () => settled && !resultsDirty && !dotsDirty && !vpnDirty && (!vpn || vpnAge > 1.2),
  };
}
