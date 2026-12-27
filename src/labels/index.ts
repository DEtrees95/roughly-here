// Country and US state borders, plus country / state / city names, revealed as the camera zooms in.
// Uses pre-extracted public/data/borders.json (built by scripts/build-borders.mjs) so no TopoJSON
// runtime or raw world-atlas bundles are downloaded in the browser.
import * as THREE from 'three';
import { loadBorders, type BordersFile } from '../data';
import { CITIES } from '../estimator/data';
import { GLOBE_RADIUS, latLonToVec3 } from '../geo';
import { lang, localizeCountry, onLang } from '../i18n';
import type { GlobeHandle } from '../types';
import { labelParams as P } from './params';
import './labels.css';

const BORDER_RADIUS = GLOBE_RADIUS * 1.002;

// Camera distance (globe radius = 1) at which each layer starts to appear and is fully shown.
const FADE = {
  bigCountry: [3.3, 2.75],
  country: [2.75, 2.3],
  countryBorder: [3.4, 2.65],
  state: [2.35, 2.0],
  stateBorder: [2.5, 2.05],
  city: [2.1, 1.85],
} as const;

type Kind = 'bigCountry' | 'country' | 'state' | 'city';

interface Label {
  kind: Kind;
  rawName: string;
  text: string;
  pos: THREE.Vector3;
  priority: number;
  width: number;
  el: HTMLElement | null;
  on: boolean;
}

function fade(dist: number, [start, full]: readonly [number, number]): number {
  return THREE.MathUtils.clamp((start - dist) / (start - full), 0, 1);
}

function linesGeometry(lines: number[][]): THREE.BufferGeometry {
  const MAX_STEP_RAD = (2 * Math.PI) / 180;
  const pts: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const q = new THREE.Vector3();
  for (const line of lines) {
    for (let i = 2; i + 1 < line.length; i += 2) {
      latLonToVec3(line[i - 1], line[i - 2], 1, a);
      latLonToVec3(line[i + 1], line[i], 1, b);
      const steps = Math.max(1, Math.ceil(a.angleTo(b) / MAX_STEP_RAD));
      let px = a.x * BORDER_RADIUS;
      let py = a.y * BORDER_RADIUS;
      let pz = a.z * BORDER_RADIUS;
      for (let s = 1; s <= steps; s++) {
        q.copy(a).lerp(b, s / steps);
        const len = q.length();
        if (len > 1e-6) q.multiplyScalar(BORDER_RADIUS / len);
        else continue;
        pts.push(px, py, pz, q.x, q.y, q.z);
        px = q.x;
        py = q.y;
        pz = q.z;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

export interface LabelsHandle {
  object: THREE.Object3D;
  update(): void;
  forceUpdate?(): void;
}

/** Match FADE.countryBorder[0] so borders fade in from 0 opacity with zero pop. */
const LAZY_LOAD_DIST = 3.45;
const MAX_RETRIES = 2;

export function createLabels(
  globe: GlobeHandle,
  host: HTMLElement,
  opts?: { onDirty?: () => void },
): LabelsHandle {
  const object = new THREE.Group();
  object.name = 'labels';
  let built: LabelsHandle | null = null;
  let loading = false;
  let failedCount = 0;
  let nextRetryAt = 0;
  return {
    object,
    forceUpdate() {
      built?.forceUpdate?.();
    },
    update() {
      if (built) {
        built.update();
        return;
      }
      if (loading || failedCount > MAX_RETRIES || globe.camera.position.length() >= LAZY_LOAD_DIST) return;
      if (performance.now() < nextRetryAt) return;
      loading = true;
      loadBorders()
        .then((borders) => {
          built = buildLabels(globe, host, borders, opts?.onDirty);
          object.add(built.object);
          built.update();
          opts?.onDirty?.();
        })
        .catch((err) => {
          failedCount++;
          nextRetryAt = performance.now() + 5000 * failedCount;
          loading = false;
          console.error('map labels failed to load', err);
        });
    },
  };
}

function buildLabels(
  globe: GlobeHandle,
  host: HTMLElement,
  borders: BordersFile,
  onDirty?: () => void,
): LabelsHandle {
  const root = new THREE.Group();

  const borderMat = (order: number) => {
    const m = new THREE.LineBasicMaterial({ color: P.borderColor, transparent: true, depthWrite: false, opacity: 0 });
    m.toneMapped = false;
    const line = (geo: THREE.BufferGeometry) => {
      const l = new THREE.LineSegments(geo, m);
      l.renderOrder = order;
      l.visible = false;
      root.add(l);
      return l;
    };
    return { m, line };
  };
  const country = borderMat(-6);
  const countryLines = country.line(linesGeometry(borders.countryLines));
  const state = borderMat(-5);
  const stateLines = state.line(linesGeometry(borders.stateLines));

  const layer = document.createElement('div');
  layer.className = 'sol-labels';
  host.appendChild(layer);

  const measure = document.createElement('canvas').getContext('2d');
  const fonts: Record<Kind, string> = {
    bigCountry: '600 12px system-ui, sans-serif',
    country: '600 11px system-ui, sans-serif',
    state: '500 11px system-ui, sans-serif',
    city: '400 11px system-ui, sans-serif',
  };

  const formatLabel = (kind: Kind, rawName: string): { text: string; width: number } => {
    const isCountry = kind === 'bigCountry' || kind === 'country';
    const localized = isCountry ? localizeCountry(rawName) : rawName;
    const isEn = lang() === 'en';
    const shown = kind === 'city' ? localized : isEn ? localized.toUpperCase() : localized;
    const spacing = kind === 'city' || !isEn ? 0 : shown.length * 1.1;
    let w = shown.length * 7;
    if (measure) {
      measure.font = fonts[kind];
      w = measure.measureText(shown).width;
    }
    return { text: shown, width: w + spacing + (kind === 'city' ? 12 : 0) };
  };

  const labels: Label[] = [];
  const add = (kind: Kind, rawName: string, lat: number, lon: number, priority: number) => {
    const { text, width } = formatLabel(kind, rawName);
    labels.push({ kind, rawName, text, pos: latLonToVec3(lat, lon, GLOBE_RADIUS), priority, width, el: null, on: false });
  };

  for (const c of borders.countries) {
    const big = c.area > 55;
    add(big ? 'bigCountry' : 'country', c.name, c.lat, c.lon, (big ? 3000 : 2000) + Math.min(999, c.area));
  }
  for (const st of borders.states) {
    add('state', st.name, st.lat, st.lon, 1000 + Math.min(999, st.area * 10));
  }
  const citySpan = Math.max(1, CITIES.length);
  CITIES.forEach((c, i) => add('city', c.name, c.lat, c.lon, 999 - (i / citySpan) * 900));
  labels.sort((a, b) => b.priority - a.priority);

  const HEIGHT: Record<Kind, number> = { bigCountry: 16, country: 15, state: 14, city: 15 };
  const v = new THREE.Vector3();
  const placed: number[] = [];
  const size = new THREE.Vector2();
  const lastCamPos = new THREE.Vector3(NaN, NaN, NaN);
  const lastCamQuat = new THREE.Quaternion(NaN, NaN, NaN, NaN);
  let lastW = -1;
  let lastH = -1;
  let lastProjY = NaN;
  let forceNext = false;

  onLang(() => {
    for (const L of labels) {
      if (L.kind !== 'city') {
        const next = formatLabel(L.kind, L.rawName);
        L.text = next.text;
        L.width = next.width;
        if (L.el) L.el.textContent = next.text;
      }
    }
    forceNext = true;
    onDirty?.();
  });

  function update(): void {
    globe.renderer.getSize(size);
    const w = size.x;
    const h = size.y;
    const cam = globe.camera.position;
    const quat = globe.camera.quaternion;
    const projY = globe.camera.projectionMatrix.elements[9];
    if (
      !forceNext &&
      w === lastW &&
      h === lastH &&
      cam.distanceToSquared(lastCamPos) < 1e-12 &&
      Math.abs(quat.dot(lastCamQuat)) > 1 - 1e-12 &&
      Math.abs(projY - lastProjY) < 1e-6
    ) {
      return;
    }
    forceNext = false;
    lastW = w;
    lastH = h;
    lastProjY = projY;
    lastCamPos.copy(cam);
    lastCamQuat.copy(quat);

    const dist = cam.length();
    const cOp = P.showBorders ? fade(dist, FADE.countryBorder) * P.countryBorderOpacity : 0;
    const sOp = P.showBorders ? fade(dist, FADE.stateBorder) * P.stateBorderOpacity : 0;
    country.m.opacity = cOp;
    countryLines.visible = cOp > 0.003;
    state.m.opacity = sOp;
    stateLines.visible = sOp > 0.003;

    const alpha: Record<Kind, number> = {
      bigCountry: fade(dist, FADE.bigCountry),
      country: fade(dist, FADE.country),
      state: fade(dist, FADE.state),
      city: fade(dist, FADE.city),
    };
    const anyNames = P.showLabels && alpha.bigCountry > 0;
    layer.style.display = anyNames ? '' : 'none';
    if (!anyNames) return;

    const limit = Math.max(0, Math.round(P.maxLabels));
    placed.length = 0;
    let count = 0;

    for (const L of labels) {
      let show = false;
      let x = 0;
      let y = 0;
      const a = alpha[L.kind];
      const facing = L.pos.dot(cam);
      if (a > 0.01 && count < limit && facing > 1.04) {
        v.copy(L.pos).project(globe.camera);
        x = (v.x * 0.5 + 0.5) * w;
        y = (-v.y * 0.5 + 0.5) * h;
        const half = L.width / 2 + 4;
        const hh = HEIGHT[L.kind] / 2 + 2;
        const x0 = L.kind === 'city' ? x - 4 : x - half;
        const x1 = L.kind === 'city' ? x + L.width + 8 : x + half;
        if (x1 > 0 && x0 < w && y + hh > 0 && y - hh < h) {
          show = true;
          for (let i = 0; i < placed.length; i += 4) {
            if (x0 < placed[i + 2] && x1 > placed[i] && y - hh < placed[i + 3] && y + hh > placed[i + 1]) {
              show = false;
              break;
            }
          }
          if (show) placed.push(x0, y - hh, x1, y + hh);
        }
      }
      if (show) {
        count++;
        if (!L.el) {
          L.el = document.createElement('span');
          L.el.className = `sol-lab sol-lab-${L.kind}`;
          L.el.textContent = L.text;
          layer.appendChild(L.el);
        }
        L.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        L.el.style.opacity = (a * THREE.MathUtils.clamp((facing - 1.04) / 0.12, 0, 1)).toFixed(2);
        if (!L.on) {
          L.el.style.display = '';
          L.on = true;
        }
      } else if (L.on && L.el) {
        L.el.style.display = 'none';
        L.on = false;
      }
    }
  }

  return {
    object: root,
    update,
    forceUpdate() {
      forceNext = true;
      update();
    },
  };
}
