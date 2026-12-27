// Makes a ring's longitudes continuous, so an outline that crosses the date line (Wrangel Island,
// the tip of Siberia, Fiji) is one compact shape instead of a stripe wrapped round the whole map.
// A ring that goes all the way round (Antarctica) is closed over its pole.
export function unwrap(ring) {
  if (!ring || ring.length === 0) return [];
  const out = [];
  let shift = 0;
  let latSum = 0;
  ring.forEach((p, i) => {
    if (i > 0) {
      const d = p[0] - ring[i - 1][0];
      if (d > 180) shift -= 360;
      else if (d < -180) shift += 360;
    }
    out.push([p[0] + shift, p[1]]);
    latSum += p[1];
  });
  const first = out[0];
  const last = out[out.length - 1];
  if (Math.abs(last[0] - first[0]) > 180) {
    const pole = latSum < 0 ? -90 : 90;
    out.push([last[0], pole], [first[0], pole]);
  }
  return out;
}
