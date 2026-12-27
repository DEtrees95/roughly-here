import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cameraAt, decodeOgGlobeBin, projectPointRect, renderGlobeRgba, sunLatLon, type ShareDisc } from './ogGlobe';

const sampleDiscs: ShareDisc[] = [
  { lat: 51.5, lon: -0.1, maxKm: 900, likelyKm: 120, sigmaKm: 200 },
  { lat: 53.3, lon: -6.2, maxKm: 1100, likelyKm: 280, sigmaKm: 240 },
  { lat: 48.8, lon: 2.3, maxKm: 1200, likelyKm: 360, sigmaKm: 260 },
];

describe('ogGlobe 2D RGBA renderer', () => {
  it('renders rectangular RGBA buffers with heat, idle globe, and procedural fallback', async () => {
    const globeBytes = new Uint8Array(readFileSync(resolve(process.cwd(), 'public/data/og-globe.bin')));
    const tex = await decodeOgGlobeBin(globeBytes);
    const w = 160;
    const h = 100;
    const cam = cameraAt(51.5, -0.1, 2.6);

    const withHeat = renderGlobeRgba({
      cam,
      tex,
      width: w,
      height: h,
      discs: sampleDiscs,
      peakCenter: { lat: 51.5, lon: -0.1 },
      sun: sunLatLon(),
    });
    expect(withHeat.length).toBe(w * h * 4);
    let warmPixels = 0;
    for (let i = 0; i < withHeat.length; i += 4) {
      expect(withHeat[i + 3]).toBe(255);
      if (withHeat[i] > withHeat[i + 2] + 35 && withHeat[i] > 120) warmPixels++;
    }
    expect(warmPixels).toBeGreaterThan(20);

    const idle = renderGlobeRgba({ cam, tex, width: w, height: h });
    expect(idle.length).toBe(w * h * 4);
    let distinctIdle = 0;
    const bgR = idle[0];
    const bgG = idle[1];
    const bgB = idle[2];
    for (let i = 0; i < idle.length; i += 4) {
      expect(idle[i + 3]).toBe(255);
      if (Math.abs(idle[i] - bgR) + Math.abs(idle[i + 1] - bgG) + Math.abs(idle[i + 2] - bgB) > 15) {
        distinctIdle++;
      }
    }
    expect(distinctIdle).toBeGreaterThan(500);

    const proc = renderGlobeRgba({ cam, tex: null, width: w, height: h, sun: null });
    expect(proc.length).toBe(w * h * 4);
    expect(proc[3]).toBe(255);
  });

  it('projects target near screen center and culls the antipode', () => {
    const cam = cameraAt(41.88, -87.63, 2.8);
    const center = projectPointRect(cam, 41.88, -87.63, 1, 320, 200);
    expect(center.visible).toBe(true);
    expect(center.x).toBeCloseTo(160, 0);
    expect(center.y).toBeCloseTo(100, 0);

    const antipode = projectPointRect(cam, -41.88, 92.37, 1, 320, 200);
    expect(antipode.visible).toBe(false);
  });

  it('computes finite solar subpoint coordinates', () => {
    const s = sunLatLon(new Date('2026-12-25T17:00:00Z'));
    expect(Number.isFinite(s.lat)).toBe(true);
    expect(Number.isFinite(s.lon)).toBe(true);
    expect(s.lat).toBeGreaterThanOrEqual(-24);
    expect(s.lat).toBeLessThanOrEqual(24);
    expect(s.lon).toBeGreaterThanOrEqual(-180);
    expect(s.lon).toBeLessThanOrEqual(180);
  });

  it('supports 8-bit land/coast/lights textures, bbox crop, strokeScale, and ghost-free BAND_RAD fast-path', () => {
    const tw = 64;
    const th = 32;
    const land = new Uint8Array(tw * th).fill(255);
    const coast = new Uint8Array(tw * th);
    const lights = new Uint8Array(tw * th);
    for (let y = 10; y < 22; y++) {
      coast[y * tw + 20] = 200;
      lights[y * tw + 22] = 220;
    }

    const w = 320;
    const h = 180;
    const cam = cameraAt(51.5, -0.1, 2.6);
    const rgba = renderGlobeRgba({
      cam,
      tex: { w: tw, h: th, land, coast, lights, lightsStrength: 0.8 },
      width: w,
      height: h,
      discs: sampleDiscs,
      peakCenter: { lat: 51.5, lon: -0.1 },
      sun: sunLatLon(new Date('2026-12-25T23:00:00Z')),
      strokeScale: 1.5,
    });
    expect(rgba.length).toBe(w * h * 4);

    // Solid #111418 (17, 20, 24) background in cropped 16:9 sidebars.
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([17, 20, 24, 255]);
    const rightCorner = ((h - 1) * w + (w - 1)) * 4;
    expect([rgba[rightCorner], rgba[rightCorner + 1], rgba[rightCorner + 2], rgba[rightCorner + 3]]).toEqual([
      17, 20, 24, 255,
    ]);

    let warmPixels = 0;
    let brightEdgeFarOut = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (rgba[i] > rgba[i + 2] + 35 && rgba[i] > 120) warmPixels++;
        // Check a point well outside the London discs (~35 px left/above center on the globe) stays dark, not a ghost white edge.
        if (Math.abs(x - 108) <= 2 && Math.abs(y - 42) <= 2) {
          if (rgba[i] > 180 && rgba[i + 1] > 180 && rgba[i + 2] > 160) brightEdgeFarOut++;
        }
      }
    }
    expect(warmPixels).toBeGreaterThan(40);
    expect(brightEdgeFarOut).toBe(0);
  });

  it('widens portrait FOV and applies vertical offset identically to projection and raycasting', () => {
    const base = cameraAt(20, -30, 3.0);
    const portrait = cameraAt(20, -30, 3.0, { aspect: 0.5 });
    expect(portrait.halfTan).toBeGreaterThan(base.halfTan);
    expect(base.offsetY).toBe(0);

    const w = 120;
    const h = 200;
    const offsetY = 0.15;
    const centered = cameraAt(20, -30, 3.0, { aspect: w / h, offsetY: 0 });
    const shifted = cameraAt(20, -30, 3.0, { aspect: w / h, offsetY });
    const p0 = projectPointRect(centered, 20, -30, 1, w, h);
    const p1 = projectPointRect(shifted, 20, -30, 1, w, h);
    expect(p0.visible && p1.visible).toBe(true);
    expect(p1.y).toBeCloseTo(p0.y - offsetY * h, 1);

    const rgba = renderGlobeRgba({
      cam: shifted,
      tex: null,
      width: w,
      height: h,
      discs: [],
      peakCenter: null,
      sun: null,
    });
    const sx = Math.round(p1.x);
    const sy = Math.round(p1.y);
    const idx = (sy * w + sx) * 4;
    // Globe surface at shifted center must differ from solid #111418 (17, 20, 24) background.
    expect(rgba[idx] !== 17 || rgba[idx + 1] !== 20 || rgba[idx + 2] !== 24).toBe(true);
  });
});
