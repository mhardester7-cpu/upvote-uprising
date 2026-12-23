import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { readStick, lookGain } from '../src/engine/touch.js';
import { findAssistTarget, assistLook, ASSIST } from '../src/engine/aimassist.js';
import { WeaponSystem } from '../src/combat/weapons.js';
import {
  PRESETS, QUALITY_LEVELS, presetForDevice, presetFields, pixelRatioFor,
  pickAutoPreset, ResolutionScaler,
} from '../src/render/quality.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('SWAP steps through every carried weapon in the order the HUD lists them', () => {
  const ws = new WeaponSystem(null);
  for (const id of ['smg', 'shotgun', 'sniper']) ws.pickUp(id);
  const carried = ws.owned.map((w) => w.slot);
  assert.ok(carried.length > 3);
  const start = carried.indexOf(ws.current.slot);
  const seen = [];
  for (let i = 0; i < carried.length; i++) {
    assert.equal(ws.cycle(1), true);
    seen.push(ws.weapons[ws.pendingIndex].slot);
  }
  assert.deepEqual(seen, carried.map((_, i) => carried[(start + 1 + i) % carried.length]));
  assert.match(read('src/main.js'), /onSwap = drawing\(\(\) => this\.weapons\.cycle\(1\)\)/);
});

test('the stick has a dead zone, analog range, a sprint edge and a run lock', () => {
  assert.deepEqual(readStick(0.05, 0.05), { x: 0, z: 0, sprint: false, lock: false });
  const half = readStick(0, -0.5);
  assert.equal(half.z, -0.5);
  assert.equal(half.sprint, false);
  assert.equal(readStick(0, -1).sprint, true);
  assert.equal(readStick(0, -1).lock, false);
  assert.equal(readStick(0, -2).lock, true);
  assert.equal(readStick(0, 2).sprint, false, 'running backwards');
  assert.ok(Math.abs(Math.hypot(readStick(3, 3).x, readStick(3, 3).z) - 1) < 1e-9);
});

test('a slow drag aims finely and a flick turns further', () => {
  assert.ok(lookGain(0) < 1);
  assert.ok(lookGain(2) > 1.5);
  assert.ok(lookGain(50) <= 1.7);
});

const enemy = (x, y, z, alive = true) => ({ alive, center: (o) => Object.assign(o, { x, y, z }) });
const view = { x: 0, y: 1, z: 0, yaw: 0, pitch: 0 };

test('aim assist picks the target by the crosshair and respects walls', () => {
  // Yaw 0 looks down -Z; +X is to the right, which is a negative turn.
  const t = findAssistTarget(view, [enemy(0.4, 1, -10), enemy(0, 1, 10), enemy(9, 1, -10)]);
  assert.ok(t && t.yaw < 0 && Math.abs(t.pitch) < 1e-9);
  assert.equal(findAssistTarget(view, [enemy(0, 1, -10, false)]), null, 'dead');
  assert.equal(findAssistTarget(view, [enemy(0, 1, -(ASSIST.range + 5))]), null, 'too far');
  assert.equal(findAssistTarget(view, [enemy(0, 1, -10)], () => false), null, 'behind a wall');
});

test('aim assist slows and leans, and never snaps', () => {
  const t = findAssistTarget(view, [enemy(0.5, 1, -10)]);
  const slowed = assistLook({ dx: 0.02, dy: 0 }, t, 1 / 60, false);
  assert.ok(slowed.dx > 0 && slowed.dx < 0.02);
  const lean = assistLook({ dx: 0, dy: 0 }, t, 1 / 60, true);
  assert.ok(lean.dx > 0, 'turns the wrong way');       // applyLook subtracts dx
  assert.ok(lean.dx <= ASSIST.trackRate / 60 + 1e-9);
  assert.deepEqual(assistLook({ dx: 0, dy: 0 }, t, 1 / 60, false), { dx: 0, dy: 0 });
  assert.deepEqual(assistLook({ dx: 0.02, dy: 0.01 }, null, 1 / 60, true), { dx: 0.02, dy: 0.01 });
});

test('phones get a sharp preset, inside a pixel budget', () => {
  for (const level of QUALITY_LEVELS) {
    const p = presetForDevice(level, true);
    assert.deepEqual(presetFields(p).filter((f) => f !== 'maxPixels'), presetFields(PRESETS[level]));
    assert.ok(pixelRatioFor(p, 3, 844, 390) >= 1.5, `${level} is blurry on a phone`);
    const tablet = pixelRatioFor(p, 2, 1366, 1024);
    assert.ok(tablet ** 2 * 1366 * 1024 <= p.maxPixels * 1.001, `${level} blows the tablet budget`);
    assert.equal(presetForDevice(level, false), PRESETS[level], 'desktop changed');
  }
  // Safari hides the core count; that used to put every iPhone on low.
  assert.equal(pickAutoPreset({ mobile: true, touch: true, ios: true, cores: 4, gpu: 'Apple GPU' }), 'medium');
});

const feed = (s, ms, n) => { let c = 0; for (let i = 0; i < n; i++) if (s.sample(ms)) c++; return c; };

test('adaptive resolution drops when slow and recovers when smooth', () => {
  const s = new ResolutionScaler({ warmup: 0, window: 5, calm: 2 });
  feed(s, 16, 50);
  assert.equal(s.scale, 1);
  feed(s, 30, 5);
  assert.ok(s.scale < 1);
  feed(s, 16, 60);
  assert.equal(s.scale, 1, 'never came back');
});

test('a display pinned at 30 fps is left sharp instead of blurred for nothing', () => {
  const s = new ResolutionScaler({ warmup: 0, window: 5 });
  feed(s, 33.3, 100);
  assert.equal(s.scale, 1);
  assert.equal(s.capped, true);
});

test('the sky dome fits inside every draw distance', () => {
  assert.match(read('src/render/graphics.js'), /sky\?\.scale\.setScalar\(Math\.min\(SKY_RADIUS, p\.drawDistance \* 0\.9\)\)/);
});

test('page zoom is blocked from first paint and can always be undone', () => {
  assert.match(read('src/styles/base.css'), /@media \(pointer: coarse\)[\s\S]*?\* \{ touch-action: pan-x pan-y; \}/);
  const touch = read('src/engine/touch.js');
  assert.match(touch, /if \(!zoomed\(\)\) e\.preventDefault\(\)/, 'a zoomed page must let the pinch out');
  assert.match(touch, /visualViewport\?\.addEventListener\('resize', heal\)/);
});
