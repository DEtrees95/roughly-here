// Look of the heat overlay. Applied when the heat layer is created.
export const heatParams = {
  visible: true,

  // --- confidence ramp (low -> high) ---
  rampCold: '#6e2a1c',
  rampMid: '#c9502a',
  rampHot: '#f0a23c',
  rampPeak: '#fff3cf',
  rampGamma: 0.7,
  heatOpacity: 0.8,
  /** Alpha floor of the feasible area, so low confidence still reads as a faint wash. */
  heatWash: 0.14,

  // --- ruled-out world ---
  ruledOutColor: '#000000',
  ruledOutOpacity: 0.22,

  // --- boundary of the feasible region ---
  edgeColor: '#f3ecdd',
  edgeWidth: 1.2,
  edgeBrightness: 1,
  edgeGlow: 0,

  // --- individual hard-limit circles ---
  ringColor: '#aab4c0',
  ringOpacity: 0.2,
  ringWidth: 1.0,
  ringCount: 5,
  ringAnimDuration: 1.1,
  /** The newest disc sweeps in from maxRadius * this (capped at the whole globe). */
  ringSweepFrom: 2.2,
  ringFlash: 1.2,

  // --- iso-confidence contours ---
  contours: true,
  contourCount: 4,
  contourOpacity: 0.18,

  // --- animation ---
  shimmer: 0,

  // --- anchor markers ---
  anchorColor: '#cfd6de',
  anchorSize: 3.5,

  // --- estimate marker ---
  estimateColor: '#ffffff',
  estimateSize: 0.06,

  // --- VPN pin ---
  vpnRejectColor: '#e5484d',
  vpnNeutralColor: '#cfd6de',
  vpnSize: 0.07,
};
