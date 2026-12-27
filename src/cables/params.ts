// Look of the undersea cables. Applied when the cables layer is created.
export const cableParams = {
  visible: true,
  /** Base (dim) line colour. */
  lineColor: '#4b6482',
  /** Base line strength (additive in linear space with colorspace_fragment encoding). */
  lineOpacity: 0.1,
  /** Colour of the travelling pulses. */
  pulseColor: '#9fb8d6',
  /** How fast pulses travel, km of cable per second (purely visual). */
  pulseSpeed: 900,
  /** Length of each pulse's tail, km. */
  pulseLength: 500,
  /** Pulses per 10,000 km of cable. */
  pulseDensity: 1,
  /** Peak brightness of a pulse head. */
  pulseBrightness: 0.3,
  /** Height above the surface as a fraction of the globe radius. */
  altitude: 0.003,
  /** Per-cable brightness variation, 0 = uniform. */
  variation: 0.3,
};
