// Aim assist for thumbs.
//
// A thumb on glass has neither the resolution nor the travel of a mouse, so
// the touch build helps in the two ways console and mobile shooters do:
//
//   friction   the look speed drops while the crosshair is on or beside a
//              target, so a swipe does not sail straight past it
//   tracking   while firing or aiming, the view leans gently toward it
//
// It never snaps, never works through walls, and never applies to a mouse.
// Pure maths with no DOM or THREE, so the feel can be tested headless.

export const ASSIST = Object.freeze({
  range: 55,          // metres
  cone: 0.075,        // radians of slack around the target's own size
  bodyRadius: 0.45,   // metres, half the width of an ordinary zombie
  friction: 0.45,     // share of look speed removed dead on target
  trackRate: 0.9,     // radians per second at full strength
});

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The target nearest the crosshair, or null.
 *
 * @param {{x,y,z,yaw,pitch}} view  eye position and look angles
 * @param {Iterable} enemies        anything with `alive` and `center(out)`
 * @param {(x0,y0,z0,x1,y1,z1)=>boolean} [lineOfSight]
 * @returns {{yaw:number, pitch:number, strength:number}|null} the turn that
 *   would centre it, and how strongly to help (0..1)
 */
export function findAssistTarget(view, enemies, lineOfSight = null) {
  let best = null;
  const c = { x: 0, y: 0, z: 0 };
  for (const e of enemies) {
    if (!e.alive) continue;
    e.center(c);
    const dx = c.x - view.x, dy = c.y - view.y, dz = c.z - view.z;
    const flat = Math.hypot(dx, dz);
    const dist = Math.hypot(flat, dy);
    if (dist < 0.5 || dist > ASSIST.range) continue;
    // Yaw 0 faces -Z, so forward is (-sin, -cos).
    const yaw = wrap(Math.atan2(-dx, -dz) - view.yaw);
    const pitch = Math.atan2(dy, flat) - view.pitch;
    const off = Math.hypot(yaw, pitch);
    const reach = Math.atan2(ASSIST.bodyRadius, dist) + ASSIST.cone;
    if (off >= reach) continue;
    if (!best || off < best.off) {
      best = { yaw, pitch, off, strength: 1 - (off / reach) ** 2, x: c.x, y: c.y, z: c.z };
    }
  }
  // One ray per frame at most: only the winner is worth testing.
  if (best && lineOfSight
    && !lineOfSight(view.x, view.y, view.z, best.x, best.y, best.z)) return null;
  return best;
}

/**
 * Adjust one frame of look input.
 *
 * @param {{dx:number, dy:number}} look  radians, as Player.applyLook takes them
 * @param {object|null} target           from findAssistTarget
 * @param {number} dt                    seconds
 * @param {boolean} tracking             firing or aiming
 */
export function assistLook(look, target, dt, tracking) {
  if (!target) return { dx: look.dx, dy: look.dy };
  const slow = 1 - ASSIST.friction * target.strength;
  let dx = look.dx * slow, dy = look.dy * slow;
  if (tracking) {
    const step = ASSIST.trackRate * target.strength * dt;
    const k = target.off > 1e-5 ? Math.min(1, step / target.off) : 0;
    // applyLook subtracts, so turning toward the target is a negative delta.
    dx -= target.yaw * k;
    dy -= target.pitch * k;
  }
  return { dx, dy };
}
