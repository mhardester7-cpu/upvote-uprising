// Look development: the matched set of exposure, light and grade numbers.
//
// These were scattered through main.js as literals tuned one at a time. They
// only make sense together -- exposure against ACES, sun against sky, ambient
// against the practical lights -- so they live in one table now.
//
// The big change from the old look is that the interior is no longer lit by
// the outdoors. The hemisphere light and the sky environment reach every
// fragment in the scene whether a roof is over it or not, and indoors they
// were most of the light: every wall equally bright, every corner equally
// filled, and the room read flat. Now an "indoor factor" eases in as the
// player walks under a roof and trades that ambient for the warm practical
// fixtures overhead, with exposure opening up a touch to compensate -- the
// way an eye or a camera adapts stepping out of daylight. Lit areas under a
// fixture stay bright; the gaps between them and the far walls fall off.

export const LOOK = Object.freeze({
  exposure: 1.0,
  bloom: Object.freeze({ strength: 0.36, radius: 0.5, threshold: 0.9 }),

  // Outdoors.
  sunColor: 0xffe8c4,
  sunIntensity: 2.15,
  hemiSky: 0x9cc8f2,
  hemiGround: 0x6b5a3e,
  hemiIntensity: 0.55,
  fillColor: 0x7fa6e6,
  fillIntensity: 0.22,
  envIntensity: 0.62,

  // Indoors (fully under a roof), as multipliers/overrides of the above.
  indoor: Object.freeze({
    exposure: 1.12,
    hemi: 0.3,           // x hemiIntensity
    env: 0.42,           // x envIntensity
    fixtureColor: 0xffd3a1,
    fixtureIntensity: 7.5,
    fixtureDistance: 16,
    fixtureDecay: 1.6,
    cameraFill: 0.55,    // eye-level fill, was 1.6
    panelGlow: 3.2,      // HDR multiplier on the fixture panels so they bloom
  }),
  outdoorCameraFill: 0.9,
  adaptRate: 1.6,        // 1/s, how fast the indoor factor eases
});

/**
 * 1 when (x, y, z) is under the roof of an indoor room, else 0.
 * Rooms are axis-aligned with `storeys` levels of `floorH`.
 */
export function indoorFactor(rooms, x, y, z, floorH) {
  if (!rooms) return 0;
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    if (r.outdoor) continue;
    if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
    const top = r.floorY + floorH * (r.storeys ?? 1) + 0.5;
    if (y >= r.floorY - 1 && y <= top) return 1;
  }
  return 0;
}
