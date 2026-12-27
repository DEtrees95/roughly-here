// Draws the plausible path from the visitor to each server: over land in a straight line, across
// the sea along real cables. A pulse runs out and back on every path, timed to that server's
// measured round trip (slowed down so it can be seen). Shown once the estimate is final.
import * as THREE from 'three';
import type { CableRecord } from '../data';
import { EARTH_RADIUS_KM, GLOBE_RADIUS, latLonToVec3 } from '../geo';
import type { Route } from '../network';
import { prefersReducedMotion } from '../motion';

const RADIUS = GLOBE_RADIUS * 1.0045; // just above the cables, below the heat
const MAX_STEP_RAD = (1.5 * Math.PI) / 180;
/** Seconds on screen per millisecond of real round trip. */
const SLOWDOWN = 0.03;
const REVEAL_S = 2.2;
/** Height of an arc to the far side of the planet, as a share of the globe's radius. */
const ARC_LIFT = 0.025;

const VERT = /* glsl */ `
  attribute float aU;       // 0 at the visitor, 1 at the server
  attribute float aLen;     // km of the whole path
  attribute float aPeriod;  // seconds for the pulse to go out and come back
  attribute float aSeed;
  attribute float aOrder;   // 0..1, nearest server first
  attribute float aTrace;   // 1 where this stretch draws the steady line (once per shared stretch)
  varying float vU;
  varying float vLen;
  varying float vPeriod;
  varying float vSeed;
  varying float vOrder;
  varying float vTrace;
  void main() {
    vU = aU; vLen = aLen; vPeriod = aPeriod; vSeed = aSeed; vOrder = aOrder; vTrace = aTrace;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uReveal;  // 0..1 over the first seconds
  uniform float uFade;    // overall 0..1
  uniform float uAnimate; // 1 normally, 0 under prefers-reduced-motion
  varying float vU;
  varying float vLen;
  varying float vPeriod;
  varying float vSeed;
  varying float vOrder;
  varying float vTrace;
  void main() {
    // paths appear nearest first, each one growing out from the visitor
    float grow = clamp((uReveal * 1.6 - vOrder * 0.6 - vU * 0.4) / 0.25, 0.0, 1.0);
    float phase = fract(uTime / max(vPeriod, 0.1) + vSeed);
    float head = 1.0 - abs(2.0 * phase - 1.0);
    float km = abs(vU - head) * vLen;
    float width = clamp(vLen * 0.05, 60.0, 450.0);
    float pulse = exp(-(km * km) / (width * width)) * uAnimate;
    float a = (vTrace * mix(0.35, 0.17, uAnimate) + pulse * 0.85) * grow * uFade;
    // ordinary (not additive) blending: where many paths share one cable they settle at the line
    // colour instead of piling up to white, so cable paths look like the straight ones
    gl_FragColor = vec4(uColor, min(a, 1.0));
    #include <colorspace_fragment>
  }
`;

export interface RoutesHandle {
  object: THREE.Object3D;
  /** routes[i] belongs to the server with round trip rttMs[i]; null entries are skipped. */
  show(routes: (Route | null)[], rttMs: number[], cables: CableRecord[]): void;
  clear(): void;
  update(t: number, dt: number): void;
  /** True when route reveal/fade transitions have finished animating. */
  isSettled(): boolean;
}

/** Appends the points of a great-circle run from a to b (b included, a not). */
function arc(out: THREE.Vector3[], a: THREE.Vector3, b: THREE.Vector3): void {
  const angle = a.angleTo(b);
  if (!(angle > 1e-7)) return;
  const steps = Math.max(1, Math.ceil(angle / MAX_STEP_RAD));
  const sin = Math.sin(angle);
  const antipodal = angle > Math.PI - 1e-3;
  let perp: THREE.Vector3 | null = null;
  if (antipodal) {
    perp = new THREE.Vector3(0, 1, 0).cross(a);
    if (perp.lengthSq() < 1e-8) perp.set(1, 0, 0).cross(a);
    perp.normalize();
  }
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    if (s === steps) out.push(b.clone());
    else if (angle < 1e-3) out.push(a.clone().lerp(b, t).normalize());
    else if (antipodal) {
      out.push(a.clone().multiplyScalar(Math.cos(t * angle)).addScaledVector(perp!, Math.sin(t * angle)).normalize());
    } else {
      const wa = Math.sin((1 - t) * angle) / sin;
      const wb = Math.sin(t * angle) / sin;
      out.push(new THREE.Vector3(a.x * wa + b.x * wb, a.y * wa + b.y * wb, a.z * wa + b.z * wb).normalize());
    }
  }
}

export function createRoutes(): RoutesHandle {
  const object = new THREE.Group();
  object.name = 'routes';
  const uniforms = {
    uColor: { value: new THREE.Color('#9cc7ff') },
    uTime: { value: 0 },
    uReveal: { value: 0 },
    uFade: { value: 0 },
    uAnimate: { value: 1 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  let lines: THREE.LineSegments | null = null;
  let shownAt = -1;
  let pendingReveal = false;
  let visible = false;

  function clear(): void {
    visible = false;
  }

  function show(routes: (Route | null)[], rttMs: number[], cables: CableRecord[]): void {
    const pos: number[] = [];
    const u: number[] = [];
    const len: number[] = [];
    const period: number[] = [];
    const seed: number[] = [];
    const order: number[] = [];
    const trace: number[] = [];
    const drawn = new Set<string>();
    const ranked = routes
      .map((_, i) => i)
      .filter((i) => routes[i])
      .sort((a, b) => rttMs[a] - rttMs[b]);

    ranked.forEach((ri, rank) => {
      const route = routes[ri]!;
      // one polyline of unit vectors; fresh[k] says whether the stretch ending at point k is new
      const pts: THREE.Vector3[] = [];
      const fresh: boolean[] = [];
      for (const hop of route.hops) {
        const ends = [`${hop.from.lat},${hop.from.lon}`, `${hop.to.lat},${hop.to.lon}`].sort().join('|');
        const key = `${hop.kind}|${hop.cable ?? ''}|${hop.line ?? ''}|${ends}`;
        const first = !drawn.has(key);
        drawn.add(key);
        const before = pts.length;
        if (pts.length === 0) pts.push(latLonToVec3(hop.from.lat, hop.from.lon, 1));
        const line = hop.kind === 'cable' ? cables[hop.cable!]?.lines[hop.line!] : undefined;
        if (line) {
          const n = line.length / 2;
          for (let k = 0; k < n; k++) {
            const j = hop.reverse ? n - 1 - k : k;
            arc(pts, pts[pts.length - 1], latLonToVec3(line[j * 2 + 1], line[j * 2], 1));
          }
        } else {
          arc(pts, pts[pts.length - 1], latLonToVec3(hop.to.lat, hop.to.lon, 1));
        }
        for (let k = Math.max(1, before); k < pts.length; k++) fresh[k] = first;
      }
      if (pts.length < 2) return;
      let total = 0;
      const cum = [0];
      for (let k = 1; k < pts.length; k++) {
        total += pts[k - 1].angleTo(pts[k]) * EARTH_RADIUS_KM;
        cum.push(total);
      }
      if (!(total > 0)) return;
      const safeRtt = Number.isFinite(rttMs[ri]) && rttMs[ri] > 0 ? rttMs[ri] : 50;
      const T = Math.max(0.5, safeRtt * SLOWDOWN);
      const sd = Math.random();
      const ord = ranked.length > 1 ? rank / (ranked.length - 1) : 0;
      // a single straight land run is drawn as an arc lifted off the surface, higher the further it goes;
      // a path that follows cables stays on the surface with them
      const lift =
        route.hops.length === 1 && route.hops[0].kind === 'land'
          ? ARC_LIFT * Math.min(1, total / (Math.PI * EARTH_RADIUS_KM))
          : 0;
      const rad = (k: number) => RADIUS * (1 + lift * Math.sin((Math.PI * cum[k]) / total));
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1];
        const b = pts[k];
        const ra = rad(k - 1);
        const rb = rad(k);
        pos.push(a.x * ra, a.y * ra, a.z * ra, b.x * rb, b.y * rb, b.z * rb);
        u.push(cum[k - 1] / total, cum[k] / total);
        const tr = fresh[k] ? 1 : 0;
        for (let v = 0; v < 2; v++) {
          len.push(total);
          period.push(T);
          seed.push(sd);
          order.push(ord);
          trace.push(tr);
        }
      }
    });

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aU', new THREE.Float32BufferAttribute(u, 1));
    geo.setAttribute('aLen', new THREE.Float32BufferAttribute(len, 1));
    geo.setAttribute('aPeriod', new THREE.Float32BufferAttribute(period, 1));
    geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
    geo.setAttribute('aOrder', new THREE.Float32BufferAttribute(order, 1));
    geo.setAttribute('aTrace', new THREE.Float32BufferAttribute(trace, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), GLOBE_RADIUS * 1.4);
    if (lines) {
      lines.geometry.dispose();
      lines.geometry = geo;
    } else {
      lines = new THREE.LineSegments(geo, material);
      lines.frustumCulled = false;
      lines.renderOrder = 3;
      object.add(lines);
    }
    pendingReveal = true;
    shownAt = -1;
    visible = true;
  }

  function update(t: number, dt: number): void {
    const reduced = prefersReducedMotion();
    if (pendingReveal) {
      shownAt = t;
      pendingReveal = false;
    }
    uniforms.uTime.value = t;
    uniforms.uAnimate.value = reduced ? 0 : 1;
    uniforms.uReveal.value = reduced ? (visible ? 1 : 0) : shownAt < 0 ? 0 : Math.min(1, (t - shownAt) / REVEAL_S);
    const target = visible ? 1 : 0;
    uniforms.uFade.value = reduced ? target : uniforms.uFade.value + (target - uniforms.uFade.value) * Math.min(1, dt * 6);
    object.visible = uniforms.uFade.value > 0.003;
  }

  return {
    object,
    show,
    clear,
    update,
    isSettled: () => (visible ? uniforms.uReveal.value >= 1 && uniforms.uFade.value >= 0.995 : uniforms.uFade.value <= 0.003),
  };
}
