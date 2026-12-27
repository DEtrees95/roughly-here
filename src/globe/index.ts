// The globe: renderer, camera, controls, base sphere with solid land, atmosphere, graticule.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { GlobeHandle, LatLon } from '../types';
import { GLOBE_RADIUS, latLonToVec3, vec3ToLatLon } from '../geo';
import { globeParams as P } from './params';
import { oceanVert, oceanFrag, atmoVert, atmoFrag } from './shaders';
import { computeControlSpeeds } from './controls';
import { prefersReducedMotion } from '../motion';
import { onLang, t } from '../i18n';
import { subsolarLatLon } from '../sphere';

const FOV = 38;
const MIN_DISTANCE = 1.35;
const MAX_DISTANCE = 6;
const START_DISTANCE = 3.3;
const DEFAULT_FLY_DISTANCE = 2.6;
const GRATICULE_RADIUS = GLOBE_RADIUS * 1.001;
const MAX_CAMERA_LAT = 82;
const SUN_UPDATE_S = 60;

function buildGraticuleGeometry(): THREE.BufferGeometry {
  const pts: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const seg = (lat0: number, lon0: number, lat1: number, lon1: number) => {
    latLonToVec3(lat0, lon0, GRATICULE_RADIUS, a);
    latLonToVec3(lat1, lon1, GRATICULE_RADIUS, b);
    pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };
  const STEP = 3;
  for (let lat = -75; lat <= 75; lat += 15) for (let lon = -180; lon < 180; lon += STEP) seg(lat, lon, lat, lon + STEP);
  for (let lon = -180; lon < 180; lon += 15) for (let lat = -75; lat < 75; lat += STEP) seg(lat, lon, lat + STEP, lon);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

const easeInOutCubic = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

function blackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

/** Direction to the sun right now, in the globe's frame: the real line between day and night. */
function sunDirection(date: Date, out: THREE.Vector3): THREE.Vector3 {
  const { lat, lon } = subsolarLatLon(date);
  return latLonToVec3(lat, lon, 1, out);
}

export function createGlobe(
  container: HTMLElement,
  opts?: {
    onDirty?: () => void;
    onBeforeSnapshot?: (pixelRatio: number) => void;
    onAfterSnapshot?: (pixelRatio: number) => void;
  },
): GlobeHandle {
  const markDirty = () => opts?.onDirty?.();
  // ---------- renderer / scene / camera ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
  let maxPixelRatio = 2;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.domElement.className = 'sol-canvas';
  renderer.domElement.setAttribute('role', 'img');
  const syncCanvasAria = () => renderer.domElement.setAttribute('aria-label', t().canvasAria3d);
  syncCanvasAria();
  onLang(syncCanvasAria);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.touchAction = 'none';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const background = new THREE.Color(P.backgroundColor);
  scene.background = background;

  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.15, 20);
  latLonToVec3(22, -30, START_DISTANCE, camera.position);
  camera.lookAt(0, 0, 0);
  let targetOffsetFrac = 0;
  let currentOffsetFrac = 0;

  function applyViewOffset() {
    const w = size.x;
    const h = size.y;
    if (Math.abs(currentOffsetFrac) < 0.0005 || w <= 0 || h <= 0) {
      camera.clearViewOffset();
    } else {
      // Positive y moves the camera sub-window down, shifting the globe upward on screen.
      camera.setViewOffset(w, h, 0, currentOffsetFrac * h, w, h);
    }
    camera.updateProjectionMatrix();
  }

  const coarseQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
  const isCoarsePointer = () => Boolean(coarseQuery?.matches);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = isCoarsePointer() ? 0.12 : 0.09;
  controls.enablePan = false;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.minPolarAngle = THREE.MathUtils.degToRad(90 - MAX_CAMERA_LAT);
  controls.maxPolarAngle = THREE.MathUtils.degToRad(90 + MAX_CAMERA_LAT);
  controls.target.set(0, 0, 0);
  const syncControlSpeeds = () => {
    const { rotateSpeed, zoomSpeed } = computeControlSpeeds(camera.position.length(), camera.fov, isCoarsePointer());
    controls.rotateSpeed = rotateSpeed;
    controls.zoomSpeed = zoomSpeed;
  };
  syncControlSpeeds();
  controls.addEventListener('change', syncControlSpeeds);
  controls.update();
  camera.updateMatrixWorld();

  // ---------- globe contents ----------
  const globeGroup = new THREE.Group();
  globeGroup.name = 'globeGroup';
  scene.add(globeGroup);

  const landFallback = blackTexture();
  const lightsFallback = blackTexture();
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const oceanMat = new THREE.ShaderMaterial({
    vertexShader: oceanVert,
    fragmentShader: oceanFrag,
    uniforms: {
      uLand: { value: landFallback },
      uColor: { value: new THREE.Color(P.oceanColor) },
      uLandColor: { value: new THREE.Color(P.landColor) },
      uCoastColor: { value: new THREE.Color(P.coastColor) },
      uCoastOpacity: { value: P.coastOpacity },
      uRimColor: { value: new THREE.Color(P.atmosphereColor) },
      uShade: { value: P.oceanShade },
      uRim: { value: P.rimIntensity },
      uLights: { value: lightsFallback },
      uLightsColor: { value: new THREE.Color(P.lightsColor) },
      uLightsStrength: { value: P.lightsStrength },
      uLightsByDay: { value: P.lightsByDay },
      uDayBoost: { value: P.dayBoost },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    },
  });
  sunDirection(new Date(), oceanMat.uniforms.uSunDir.value);
  let lastSunAt = 0;
  const loader = new THREE.TextureLoader();
  loader.load(`${import.meta.env.BASE_URL}data/land.png`, (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = maxAniso;
    oceanMat.uniforms.uLand.value = tex;
    landFallback.dispose();
    markDirty();
  });
  // the lights are decoration, so they load after the globe is already on screen
  loader.load(`${import.meta.env.BASE_URL}data/lights.jpg`, (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.anisotropy = maxAniso;
    oceanMat.uniforms.uLights.value = tex;
    lightsFallback.dispose();
    markDirty();
  });
  const ocean = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_RADIUS, 160, 110), oceanMat);
  ocean.name = 'ocean';
  ocean.renderOrder = -10;
  globeGroup.add(ocean);

  const graticuleMat = new THREE.LineBasicMaterial({
    color: P.graticuleColor,
    transparent: true,
    depthWrite: false,
    opacity: P.graticuleOpacity,
  });
  const graticule = new THREE.LineSegments(buildGraticuleGeometry(), graticuleMat);
  graticule.name = 'graticule';
  graticule.renderOrder = -9;
  graticule.visible = P.graticuleOpacity > 0.001;
  globeGroup.add(graticule);

  const atmoSize = Math.max(1.01, P.atmosphereSize) * GLOBE_RADIUS;
  const atmoMat = new THREE.ShaderMaterial({
    vertexShader: atmoVert,
    fragmentShader: atmoFrag,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(P.atmosphereColor) },
      uIntensity: { value: P.atmosphereIntensity },
      uFalloff: { value: P.atmosphereFalloff },
      uSize: { value: atmoSize },
      uRadius: { value: GLOBE_RADIUS },
    },
  });
  // lives in the scene (not globeGroup) so nothing added by other modules sorts against it
  const atmosphere = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), atmoMat);
  atmosphere.name = 'atmosphere';
  atmosphere.renderOrder = -20;
  atmosphere.scale.setScalar(atmoSize);
  atmosphere.visible = P.atmosphereIntensity > 0;
  scene.add(atmosphere);

  let contextLost = false;
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    markDirty();
    render();
  });

  const size = new THREE.Vector2(1, 1);

  // ---------- interaction state ----------
  let dragging = false;
  let spin = true;
  let idleFor = 1e6; // seconds since the user last interacted or a flight ended
  let cameraMoved = false;
  const prevCamPos = new THREE.Vector3();
  const prevCamQuat = new THREE.Quaternion();

  interface Flight {
    fromLat: number;
    fromLon: number;
    dLat: number;
    dLon: number;
    fromDist: number;
    toDist: number;
    lift: number;
    elapsed: number;
    duration: number;
  }
  let flight: Flight | null = null;

  const endFlight = () => {
    if (!flight) return;
    flight = null;
    controls.enabled = true;
    controls.update();
    syncControlSpeeds();
    idleFor = 0;
  };

  controls.addEventListener('start', () => {
    dragging = true;
    idleFor = 0;
    renderer.domElement.classList.add('is-grabbing');
  });
  controls.addEventListener('end', () => {
    dragging = false;
    idleFor = 0;
    renderer.domElement.classList.remove('is-grabbing');
  });
  // let the user grab the globe mid-flight: capture phase so this runs before OrbitControls' own handler
  renderer.domElement.addEventListener('pointerdown', endFlight, { capture: true });
  renderer.domElement.addEventListener('wheel', endFlight, { capture: true, passive: true });

  function flyTo(target: LatLon, opts?: { durationMs?: number; distance?: number }) {
    const from = vec3ToLatLon(camera.position);
    const fromDist = camera.position.length();
    const toDist = THREE.MathUtils.clamp(opts?.distance ?? DEFAULT_FLY_DISTANCE, MIN_DISTANCE, MAX_DISTANCE);
    const toLat = THREE.MathUtils.clamp(target.lat, -MAX_CAMERA_LAT, MAX_CAMERA_LAT);
    let dLon = (target.lon - from.lon) % 360;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    const dLat = toLat - from.lat;
    // pull back a little on long hops so the move reads as an arc over the surface
    const reduced = prefersReducedMotion();
    const travel = Math.min(1, Math.hypot(dLat, dLon * Math.cos((from.lat * Math.PI) / 180)) / 180);
    flight = {
      fromLat: from.lat,
      fromLon: from.lon,
      dLat,
      dLon,
      fromDist,
      toDist,
      lift: reduced ? 0 : 0.7 * travel,
      elapsed: 0,
      duration: reduced ? 0.001 : Math.max(0.001, (opts?.durationMs ?? 1600) / 1000),
    };
    controls.enabled = false;
  }

  function zoomBy(factor: number) {
    endFlight();
    const next = THREE.MathUtils.clamp(camera.position.length() * factor, MIN_DISTANCE, MAX_DISTANCE);
    camera.position.setLength(next);
    controls.update();
    camera.updateMatrixWorld();
    syncControlSpeeds();
    idleFor = 0;
  }

  function stepFlight(dt: number) {
    if (!flight) return;
    flight.elapsed += dt;
    const k = Math.min(1, flight.elapsed / flight.duration);
    const e = easeInOutCubic(k);
    const lat = flight.fromLat + flight.dLat * e;
    const lon = flight.fromLon + flight.dLon * e;
    const dist = Math.min(MAX_DISTANCE, THREE.MathUtils.lerp(flight.fromDist, flight.toDist, e) + Math.sin(Math.PI * e) * flight.lift);
    latLonToVec3(lat, lon, dist, camera.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    if (k >= 1) endFlight();
  }

  // ---------- per-frame ----------
  function update(t: number, dt: number) {
    if (t - lastSunAt >= SUN_UPDATE_S) {
      lastSunAt = t;
      sunDirection(new Date(), oceanMat.uniforms.uSunDir.value);
    }
    if (Math.abs(targetOffsetFrac - currentOffsetFrac) > 0.0004) {
      if (prefersReducedMotion()) {
        currentOffsetFrac = targetOffsetFrac;
      } else {
        const k = 1 - Math.exp(-10 * dt);
        currentOffsetFrac += (targetOffsetFrac - currentOffsetFrac) * k;
        if (Math.abs(targetOffsetFrac - currentOffsetFrac) <= 0.0004) currentOffsetFrac = targetOffsetFrac;
      }
      applyViewOffset();
    }
    prevCamPos.copy(camera.position);
    prevCamQuat.copy(camera.quaternion);
    if (flight) {
      stepFlight(dt);
    } else {
      if (!dragging) idleFor += dt;
      controls.autoRotate =
        P.autoRotate && spin && !dragging && !prefersReducedMotion() && idleFor >= P.rotateResumeDelay;
      controls.autoRotateSpeed = P.rotateSpeed;
      controls.update(dt);
    }
    cameraMoved =
      camera.position.distanceToSquared(prevCamPos) > 1e-10 ||
      Math.abs(camera.quaternion.dot(prevCamQuat)) < 1 - 1e-10;
    // OrbitControls / lookAt update matrixWorld before assigning quaternion; refresh so
    // hover, truth pins, and labels project with the exact camera used by render().
    camera.updateMatrixWorld();
  }

  function render() {
    if (contextLost) return;
    renderer.render(scene, camera);
  }

  function resize() {
    const w = Math.max(1, container.clientWidth || window.innerWidth);
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    const pr = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
    if (w === size.x && h === size.y && renderer.getPixelRatio() === pr) return;
    size.set(w, h);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // on narrow (portrait) viewports widen the vertical fov so the globe still fits horizontally
    camera.fov = camera.aspect < 1 ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(FOV / 2)) / camera.aspect)) : FOV;
    camera.fov = Math.min(camera.fov, 75);
    applyViewOffset();
    syncControlSpeeds();
  }

  if (typeof ResizeObserver !== 'undefined')
    new ResizeObserver(() => {
      resize();
      markDirty();
    }).observe(container);
  else window.addEventListener('resize', resize);
  resize();

  const savedPos = new THREE.Vector3();
  const savedQuat = new THREE.Quaternion();
  const savedUp = new THREE.Vector3();
  function snapshot(target: LatLon, distance: number): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = 630;
    out.height = 630;
    const ctx = out.getContext('2d');
    if (contextLost || !ctx) {
      if (ctx) {
        ctx.fillStyle = '#111418';
        ctx.fillRect(0, 0, 630, 630);
      }
      return out;
    }
    const savedPr = renderer.getPixelRatio();
    const prevW = size.x;
    const prevH = size.y;
    const savedFov = camera.fov;
    const savedAspect = camera.aspect;
    savedPos.copy(camera.position);
    savedQuat.copy(camera.quaternion);
    savedUp.copy(camera.up);
    // render a fixed 2x square at desktop FOV so portrait mobile and 1x cards stay sharp
    try {
      renderer.setPixelRatio(1);
      renderer.setSize(1260, 1260, false);
      camera.aspect = 1;
      camera.fov = FOV;
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
      latLonToVec3(target.lat, target.lon, distance, camera.position);
      camera.up.set(0, 1, 0);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      opts?.onBeforeSnapshot?.(2);
      render();
      // a WebGL canvas can only be copied in the same task it was drawn in
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(renderer.domElement, 0, 0, 1260, 1260, 0, 0, 630, 630);
    } finally {
      // put the visitor's own view back before the browser shows a frame
      renderer.setPixelRatio(savedPr);
      renderer.setSize(prevW, prevH, false);
      camera.aspect = savedAspect;
      camera.fov = savedFov;
      camera.position.copy(savedPos);
      camera.quaternion.copy(savedQuat);
      camera.up.copy(savedUp);
      applyViewOffset();
      camera.updateMatrixWorld();
      opts?.onAfterSnapshot?.(savedPr);
      render();
    }
    return out;
  }

  return {
    scene,
    camera,
    renderer,
    globeGroup,
    update,
    render,
    flyTo,
    zoomBy,
    resize,
    setVerticalOffset(fraction: number) {
      targetOffsetFrac = Math.max(-0.25, Math.min(0.25, Number.isFinite(fraction) ? fraction : 0));
    },
    // Exclude ambient autoRotate so IDLE_SLEEP_MS can actually pause an untouched foreground tab.
    isBusy: () =>
      dragging ||
      flight !== null ||
      cameraMoved ||
      Math.abs(targetOffsetFrac - currentOffsetFrac) > 0.0004,
    setMaxPixelRatio(cap: number) {
      const next = Math.max(1, Math.min(2, Number.isFinite(cap) ? cap : 2));
      if (next === maxPixelRatio) return;
      maxPixelRatio = next;
      resize();
    },
    isContextLost: () => contextLost,
    snapshot,
    setSpin(on) {
      spin = on;
    },
  };
}
