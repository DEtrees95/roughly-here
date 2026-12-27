// Marks where the visitor's device says it is, joins it to the estimate, and projects clear labels.
import * as THREE from 'three';
import { circleLoop, GLOBE_RADIUS, latLonToVec3 } from '../geo';
import { onLang, t } from '../i18n';
import type { GlobeHandle, LatLon } from '../types';
import './truth.css';

const LINE_RADIUS = GLOBE_RADIUS * 1.022;
const DOT_RADIUS = GLOBE_RADIUS * 1.024;
const COLOR = '#5ce09a';

const dotVertex = /* glsl */ `
uniform float uSize;
uniform float uPixelRatio;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uSize * uPixelRatio;
}
`;

const dotFragment = /* glsl */ `
uniform vec3 uColor;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  if (d > 1.0) discard;
  float halo = (1.0 - smoothstep(0.42, 1.0, d)) * 0.45;
  float darkRing = (1.0 - smoothstep(0.58, 0.68, d)) * smoothstep(0.42, 0.5, d);
  float core = 1.0 - smoothstep(0.36, 0.5, d);
  vec3 dark = vec3(0.0056, 0.007, 0.009);
  vec3 col = mix(uColor, dark, darkRing);
  col = mix(col, uColor, core);
  float alpha = max(max(halo, darkRing * 0.95), core);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}
`;

export interface TruthHandle {
  object: THREE.Object3D;
  show(truth: LatLon, estimate: LatLon): void;
  update(pixelRatio?: number): void;
  clear(): void;
}

export function createTruth(globe: GlobeHandle, host: HTMLElement): TruthHandle {
  const object = new THREE.Group();
  object.name = 'truth';

  const lineMat = new THREE.LineBasicMaterial({
    color: COLOR,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    toneMapped: false,
  });
  const ringMat = new THREE.LineBasicMaterial({
    color: COLOR,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    toneMapped: false,
  });
  const dotMat = new THREE.ShaderMaterial({
    vertexShader: dotVertex,
    fragmentShader: dotFragment,
    uniforms: {
      uColor: { value: new THREE.Color(COLOR) },
      uSize: { value: 18 },
      uPixelRatio: { value: globe.renderer.getPixelRatio() },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });

  // 2D projected floating pills for "You (GPS)" and "Estimate"
  const pinsWrap = document.createElement('div');
  pinsWrap.className = 'sol-truth-pins';
  pinsWrap.hidden = true;

  const gpsPin = document.createElement('div');
  gpsPin.className = 'sol-truth-pin is-gps';
  const gpsDot = document.createElement('span');
  gpsDot.className = 'sol-truth-pin-dot';
  gpsDot.setAttribute('aria-hidden', 'true');
  const gpsLabel = document.createTextNode(t().pinYouGps);
  gpsPin.append(gpsDot, gpsLabel);

  const estPin = document.createElement('div');
  estPin.className = 'sol-truth-pin is-est';
  const estRing = document.createElement('span');
  estRing.className = 'sol-truth-pin-ring';
  estRing.setAttribute('aria-hidden', 'true');
  const estLabel = document.createTextNode(t().pinEstimate);
  estPin.append(estRing, estLabel);

  onLang(() => {
    gpsLabel.textContent = t().pinYouGps;
    estLabel.textContent = t().pinEstimate;
  });

  pinsWrap.append(estPin, gpsPin);
  host.append(pinsWrap);

  let active = false;
  const truthLocal = new THREE.Vector3();
  const estLocal = new THREE.Vector3();
  const truthDir = new THREE.Vector3();
  const estDir = new THREE.Vector3();

  // scratch vectors for per-frame projection
  const wTruth = new THREE.Vector3();
  const wEst = new THREE.Vector3();
  const nTruth = new THREE.Vector3();
  const nEst = new THREE.Vector3();
  const camDir = new THREE.Vector3();
  const pTruth = new THREE.Vector3();
  const pEst = new THREE.Vector3();
  const lastCamPos = new THREE.Vector3(NaN, NaN, NaN);
  const lastCamQuat = new THREE.Quaternion(NaN, NaN, NaN, NaN);
  let lastW = -1;
  let lastH = -1;
  let lastProjY = NaN;
  let dirtyPins = true;

  function clear(): void {
    active = false;
    dirtyPins = true;
    pinsWrap.hidden = true;
    for (const child of [...object.children]) {
      object.remove(child);
      const geom = (child as THREE.Line | THREE.Points).geometry;
      geom?.dispose();
    }
  }

  function show(truth: LatLon, estimate: LatLon): void {
    clear();
    active = true;
    pinsWrap.hidden = false;

    const t = latLonToVec3(truth.lat, truth.lon, 1);
    const e = latLonToVec3(estimate.lat, estimate.lon, 1);
    truthDir.copy(t);
    estDir.copy(e);
    truthLocal.copy(t).multiplyScalar(DOT_RADIUS);
    estLocal.copy(e).multiplyScalar(DOT_RADIUS);

    const outerRing = circleLoop(t, 0.015, LINE_RADIUS, 48, ringMat);
    outerRing.renderOrder = 15;
    outerRing.frustumCulled = false;
    object.add(outerRing);

    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute('position', new THREE.Float32BufferAttribute([truthLocal.x, truthLocal.y, truthLocal.z], 3));
    const dot = new THREE.Points(dotGeo, dotMat);
    dot.name = 'truth-gps-dot';
    dot.renderOrder = 16;
    dot.frustumCulled = false;
    object.add(dot);

    // Connecting great-circle line from the estimate pin to the GPS marker.
    const angle = t.angleTo(e);
    const sinA = Math.sin(angle);
    const antipodal = angle > Math.PI - 1e-3;
    const perp = new THREE.Vector3();
    if (antipodal) {
      perp.set(0, 1, 0).cross(e);
      if (perp.lengthSq() < 1e-8) perp.set(1, 0, 0).cross(e);
      perp.normalize();
    }
    const steps = Math.max(2, Math.ceil(angle / 0.01));
    const pos = new Float32Array((steps + 1) * 3);
    const p = new THREE.Vector3();
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      if (i === 0) p.copy(e);
      else if (i === steps) p.copy(t);
      else if (angle < 1e-3) p.copy(e).lerp(t, f).normalize();
      else if (antipodal) p.copy(e).multiplyScalar(Math.cos(f * angle)).addScaledVector(perp, Math.sin(f * angle)).normalize();
      else p.copy(e).multiplyScalar(Math.sin((1 - f) * angle) / sinA).addScaledVector(t, Math.sin(f * angle) / sinA).normalize();
      pos[i * 3] = p.x * LINE_RADIUS;
      pos[i * 3 + 1] = p.y * LINE_RADIUS;
      pos[i * 3 + 2] = p.z * LINE_RADIUS;
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const line = new THREE.Line(lineGeo, lineMat);
    line.name = 'truth-link-line';
    line.renderOrder = 15;
    line.frustumCulled = false;
    object.add(line);

    update();
  }

  function update(pixelRatio?: number): void {
    if (!active) return;
    dotMat.uniforms.uPixelRatio.value = pixelRatio ?? globe.renderer.getPixelRatio();

    const w = host.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
    const h = host.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);
    if (w <= 0 || h <= 0) return;

    const cam = globe.camera.position;
    const quat = globe.camera.quaternion;
    const projY = globe.camera.projectionMatrix.elements[9];
    if (
      !dirtyPins &&
      w === lastW &&
      h === lastH &&
      cam.distanceToSquared(lastCamPos) < 1e-12 &&
      Math.abs(quat.dot(lastCamQuat)) > 1 - 1e-12 &&
      Math.abs(projY - lastProjY) < 1e-6
    ) {
      return;
    }
    dirtyPins = false;
    lastW = w;
    lastH = h;
    lastProjY = projY;
    lastCamPos.copy(cam);
    lastCamQuat.copy(quat);

    const mat = globe.globeGroup.matrixWorld;

    wTruth.copy(truthLocal).applyMatrix4(mat);
    nTruth.copy(truthDir).transformDirection(mat);
    const showGps = camDir.copy(cam).sub(wTruth).normalize().dot(nTruth) > 0.08;

    wEst.copy(estLocal).applyMatrix4(mat);
    nEst.copy(estDir).transformDirection(mat);
    const showEst = camDir.copy(cam).sub(wEst).normalize().dot(nEst) > 0.08;

    pTruth.copy(wTruth).project(globe.camera);
    pEst.copy(wEst).project(globe.camera);

    const tx = (pTruth.x * 0.5 + 0.5) * w;
    const ty = (-pTruth.y * 0.5 + 0.5) * h;
    const ex = (pEst.x * 0.5 + 0.5) * w;
    const ey = (-pEst.y * 0.5 + 0.5) * h;

    const gpsInView = showGps && tx > -80 && tx < w + 80 && ty > -40 && ty < h + 40;
    const estInView = showEst && ex > -80 && ex < w + 80 && ey > -40 && ey < h + 40;

    let ox = 1;
    let oy = -0.35;
    if (gpsInView && estInView) {
      const dx = tx - ex;
      const dy = ty - ey;
      const len = Math.hypot(dx, dy);
      if (len >= 4) {
        ox = dx / len;
        oy = dy / len;
      }
    }

    // Anchor each pill outward from its marker so both markers stay uncovered and pills never overlap.
    const gapX = 16;
    const gpsShiftX = ox >= 0 ? '0%' : '-100%';
    const estShiftX = ox >= 0 ? '-100%' : '0%';
    const sideSign = ox >= 0 ? 1 : -1;
    if (gpsInView) {
      gpsPin.hidden = false;
      gpsPin.style.transform = `translate(${(tx + sideSign * gapX).toFixed(1)}px, ${(ty + oy * 10).toFixed(1)}px) translate(${gpsShiftX}, -50%)`;
    } else {
      gpsPin.hidden = true;
    }
    if (estInView) {
      estPin.hidden = false;
      estPin.style.transform = `translate(${(ex - sideSign * gapX).toFixed(1)}px, ${(ey - oy * 10).toFixed(1)}px) translate(${estShiftX}, -50%)`;
    } else {
      estPin.hidden = true;
    }
  }

  return { object, show, update, clear };
}
