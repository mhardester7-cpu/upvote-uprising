// Player settings: one table of keys, defaults and limits, shared by the
// SETTINGS screen and everything that applies a value.
//
// Values persist through readPreference/writePreference, so a browser that
// blocks storage still gets settings for the page's lifetime. Every change is
// broadcast as `uu:settings` with `{ key, value }`, which is the one contract
// the HUD and renderer listen to: they never reach into this module's state.
//
// Numbers are stored as decimal strings and handed out as numbers; switches
// are stored and broadcast as '0' / '1'; the graphics preset is a word.

import { readPreference, writePreference } from './preferences.js';

/** The game's own field of view, in degrees, before anyone changes it. */
export const DEFAULT_FOV = 78;

/** Mouse/touch look radians per pixel at sensitivity 1. */
export const BASE_LOOK = 0.0022;

export const GRAPHICS_PRESETS = ['auto', 'low', 'medium', 'high', 'ultra'];

function prefersReducedMotion() {
  try { return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches; }
  catch { return false; }
}

/**
 * Every setting. `kind` is 'number', 'switch' or 'choice'. Defaults for
 * switches may be functions so they can follow the operating system.
 */
export const SETTINGS = Object.freeze({
  'uu.sensitivity': { kind: 'number', min: 0.2, max: 3, step: 0.05, def: 1 },
  'uu.fov': { kind: 'number', min: 70, max: 110, step: 1, def: DEFAULT_FOV },
  'uu.hudScale': { kind: 'number', min: 0.8, max: 1.25, step: 0.05, def: 1 },
  'uu.showFps': { kind: 'switch', def: '0' },
  'uu.graphics': { kind: 'choice', values: GRAPHICS_PRESETS, def: 'auto' },
  'uu.volume.master': { kind: 'number', min: 0, max: 1, step: 0.05, def: 1 },
  'uu.volume.music': { kind: 'number', min: 0, max: 1, step: 0.05, def: 1 },
  'uu.volume.sfx': { kind: 'number', min: 0, max: 1, step: 0.05, def: 1 },
  'uu.touch.aim': { kind: 'choice', values: ['tap', 'hold'], def: 'tap' },
  'uu.touch.adsSensitivity': { kind: 'number', min: 0.4, max: 2, step: 0.05, def: 1 },
  'uu.touch.assist': { kind: 'switch', def: '1' },
  'uu.touch.leftFire': { kind: 'switch', def: '1' },
  'uu.touch.size': { kind: 'number', min: 0.8, max: 1.3, step: 0.05, def: 1 },
  'uu.reducedMotion': { kind: 'switch', def: () => (prefersReducedMotion() ? '1' : '0') },
});

export const SETTINGS_EVENT = 'uu:settings';

function defaultOf(spec) {
  return typeof spec.def === 'function' ? spec.def() : spec.def;
}

/**
 * Coerce any input into a legal value for `key`: numbers are clamped and
 * snapped to their step, switches become '0' / '1', and an unknown choice
 * falls back to the default.
 */
export function normaliseSetting(key, raw) {
  const spec = SETTINGS[key];
  if (!spec) throw new Error(`Unknown setting ${key}`);
  if (spec.kind === 'number') {
    const n = Number(raw);
    if (raw === '' || raw === null || raw === undefined || !Number.isFinite(n)) return defaultOf(spec);
    const clamped = Math.min(spec.max, Math.max(spec.min, n));
    const snapped = Math.round(clamped / spec.step) * spec.step;
    // Snapping a float step leaves binary noise (0.30000000000000004).
    return Number(Math.min(spec.max, Math.max(spec.min, snapped)).toFixed(4));
  }
  if (spec.kind === 'switch') {
    if (raw === true || raw === 1 || raw === '1' || raw === 'true') return '1';
    if (raw === false || raw === 0 || raw === '0' || raw === 'false') return '0';
    return defaultOf(spec);
  }
  return spec.values.includes(raw) ? raw : defaultOf(spec);
}

/** The current value of a setting, read through the preference store. */
export function getSetting(key) {
  const spec = SETTINGS[key];
  if (!spec) throw new Error(`Unknown setting ${key}`);
  const stored = readPreference(key, null);
  return stored === null ? defaultOf(spec) : normaliseSetting(key, stored);
}

/** Every setting, as `{ key: value }`. */
export function allSettings() {
  return Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, getSetting(k)]));
}

/** Tell the rest of the game. Safe where there is no window (tests, workers). */
export function broadcastSetting(key, value) {
  const target = globalThis.window ?? globalThis;
  if (typeof target.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  target.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: { key, value } }));
}

/** Store, then broadcast. Returns the value actually stored. */
export function setSetting(key, raw) {
  const value = normaliseSetting(key, raw);
  writePreference(key, String(value));
  broadcastSetting(key, value);
  return value;
}

/** Put one setting back to its default (stored and broadcast like any change). */
export function resetSetting(key) {
  return setSetting(key, defaultOf(SETTINGS[key]));
}

/** Subscribe to changes. Returns an unsubscribe function. */
export function onSettingChange(fn) {
  const target = globalThis.window ?? globalThis;
  if (typeof target.addEventListener !== 'function') return () => {};
  const handler = (e) => fn(e.detail?.key, e.detail?.value);
  target.addEventListener(SETTINGS_EVENT, handler);
  return () => target.removeEventListener(SETTINGS_EVENT, handler);
}

/**
 * Apply the settings this module owns to a running game: look sensitivity,
 * field of view, the three volumes and reduced motion. Graphics, HUD scale and
 * the FPS counter belong to the renderer and the HUD, which listen for the
 * same event themselves.
 *
 * `game` needs `input`, `audio`, `shake`; anything missing is skipped.
 */
export function applySettingsTo(game, doc = globalThis.document) {
  const apply = (key, value) => {
    switch (key) {
      case 'uu.sensitivity':
        if (game.input) game.input.sensitivity = BASE_LOOK * value;
        break;
      case 'uu.fov':
        game.baseFov = value;
        break;
      case 'uu.volume.master':
      case 'uu.volume.music':
      case 'uu.volume.sfx':
        game.audio?.setVolumes?.({
          master: getSetting('uu.volume.master'),
          music: getSetting('uu.volume.music'),
          sfx: getSetting('uu.volume.sfx'),
        });
        break;
      case 'uu.reducedMotion':
        if (game.shake) game.shake.intensity = value === '1' ? 0.2 : 1;
        doc?.body?.classList.toggle('reduced-motion', value === '1');
        break;
      default:
        break;
    }
  };
  for (const key of ['uu.sensitivity', 'uu.fov', 'uu.volume.master', 'uu.reducedMotion']) {
    apply(key, getSetting(key));
  }
  return onSettingChange(apply);
}
