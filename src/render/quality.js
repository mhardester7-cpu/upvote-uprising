// Graphics quality presets.
//
// One table decides what every expensive piece of the frame costs: how many
// pixels are shaded, how sharp and how far the sun's shadow reaches, whether
// the occlusion and bloom passes run and at what resolution, how much the
// textures are filtered at a glancing angle, how far the camera draws, and how
// many practical lights follow the player indoors. The renderer reads nothing
// else, so "make it cheaper" is always an edit here and never a hunt through
// main.js.
//
// This module is deliberately pure: no THREE, no DOM at import time. The
// device probe takes its facts as an argument so the choice of preset can be
// unit-tested headless, and the application of a preset to a live renderer
// lives in graphics.js.
//
// The player's choice persists as `uu.graphics` ('auto' | 'low' | 'medium' |
// 'high' | 'ultra'); the settings screen broadcasts changes as a `uu:settings`
// CustomEvent and the renderer re-applies live.

export const QUALITY_LEVELS = Object.freeze(['low', 'medium', 'high', 'ultra']);
export const QUALITY_SETTINGS = Object.freeze(['auto', ...QUALITY_LEVELS]);
export const GRAPHICS_PREFERENCE = 'uu.graphics';
export const DEFAULT_GRAPHICS = 'auto';

/**
 * Every preset carries every field. `presetFields()` below is the contract
 * the tests hold each one to, so a field added to one level and forgotten on
 * another fails a test instead of reading `undefined` in the render loop.
 *
 *   pixelRatioCap   upper bound on devicePixelRatio (the WebKit cap still wins)
 *   msaa            multisample count wanted on the post chain's target
 *   shadow.mapSize  sun shadow map texels per side
 *   shadow.soft     PCF soft (true) or plain PCF (false)
 *   shadow.extent   half-width in metres of the sun's ortho box (the shadow
 *                   distance): smaller is sharper, larger reaches further
 *   ssao.enabled    contact occlusion pass on/off
 *   ssao.scale      occlusion buffer resolution relative to the frame
 *   ssao.samples    hemisphere samples per pixel (<= 16)
 *   bloom.enabled   bloom pass on/off
 *   bloom.strength  bloom strength (threshold is fixed with exposure)
 *   grade.enabled   colour grade / vignette / grain pass on/off
 *   grade.vignette  vignette strength 0..1
 *   grade.grain     film grain amplitude in display units (0 = off)
 *   anisotropy      texture anisotropic filtering (clamped to the GPU max)
 *   drawDistance    camera far plane in metres
 *   cloudOctaves    sky cloud noise octaves (2..6)
 *   practicalLights how many of the interior light pool follow the player
 *   portalQuality   ceiling for the portal view quality ladder (0 safe .. 2 high)
 *   effects         particle detail multiplier for impacts and blasts (0..1)
 *   decals          bullet-hole decal pool size (0 = none)
 *   surfaceDetail   anti-tiling / damp-floor / ceiling patch on architecture
 */
export const PRESETS = Object.freeze({
  low: freeze({
    pixelRatioCap: 1,
    msaa: 0,
    shadow: { mapSize: 1024, soft: false, extent: 30 },
    ssao: { enabled: false, scale: 0.5, samples: 8 },
    bloom: { enabled: false, strength: 0.3 },
    grade: { enabled: false, vignette: 0, grain: 0 },
    anisotropy: 1,
    drawDistance: 480,
    cloudOctaves: 3,
    practicalLights: 4,
    portalQuality: 0,
    effects: 0.5,
    decals: 0,
    surfaceDetail: false,
  }),
  medium: freeze({
    pixelRatioCap: 1.25,
    msaa: 2,
    shadow: { mapSize: 2048, soft: false, extent: 40 },
    ssao: { enabled: true, scale: 0.5, samples: 8 },
    bloom: { enabled: true, strength: 0.32 },
    grade: { enabled: true, vignette: 0.22, grain: 0 },
    anisotropy: 4,
    drawDistance: 600,
    cloudOctaves: 4,
    practicalLights: 6,
    portalQuality: 1,
    effects: 0.75,
    decals: 32,
    surfaceDetail: true,
  }),
  high: freeze({
    pixelRatioCap: 1.5,
    msaa: 4,
    shadow: { mapSize: 2048, soft: true, extent: 46 },
    ssao: { enabled: true, scale: 0.5, samples: 16 },
    bloom: { enabled: true, strength: 0.36 },
    grade: { enabled: true, vignette: 0.3, grain: 0.018 },
    anisotropy: 8,
    drawDistance: 700,
    cloudOctaves: 5,
    practicalLights: 8,
    portalQuality: 2,
    effects: 1,
    decals: 64,
    surfaceDetail: true,
  }),
  ultra: freeze({
    pixelRatioCap: 2,
    msaa: 4,
    shadow: { mapSize: 4096, soft: true, extent: 60 },
    ssao: { enabled: true, scale: 0.75, samples: 16 },
    bloom: { enabled: true, strength: 0.38 },
    grade: { enabled: true, vignette: 0.3, grain: 0.02 },
    anisotropy: 16,
    drawDistance: 850,
    cloudOctaves: 6,
    practicalLights: 10,
    portalQuality: 2,
    effects: 1,
    decals: 96,
    surfaceDetail: true,
  }),
});

function freeze(preset) {
  for (const value of Object.values(preset)) {
    if (value && typeof value === 'object') Object.freeze(value);
  }
  return Object.freeze(preset);
}

/**
 * What changes on a phone or tablet.
 *
 * A phone packs its pixels three to a CSS pixel on a small panel, so the
 * desktop ratios (1x at low) read as blur and staircases, while the panel is so
 * small that 2x is still fewer pixels than a laptop at 1.25x. What a phone
 * cannot afford is redrawing the scene: the occlusion prepass and a large
 * shadow map. So the budget moves from passes to pixels.
 *
 * `maxPixels` bounds the drawing buffer, which is what keeps a tablet sane.
 */
export const MOBILE_OVERRIDES = Object.freeze({
  low: freeze({
    pixelRatioCap: 1.5, maxPixels: 1.0e6, anisotropy: 4,
    grade: { enabled: true, vignette: 0.18, grain: 0 },
  }),
  medium: freeze({
    pixelRatioCap: 2, maxPixels: 1.8e6, anisotropy: 8, practicalLights: 5, drawDistance: 560,
    shadow: { mapSize: 1024, soft: false, extent: 26 },
    ssao: { enabled: false, scale: 0.5, samples: 8 },
  }),
  high: freeze({
    pixelRatioCap: 2.25, maxPixels: 2.6e6, msaa: 2, practicalLights: 6,
    ssao: { enabled: true, scale: 0.5, samples: 8 },
  }),
  ultra: freeze({ pixelRatioCap: 2.5, maxPixels: 3.6e6 }),
});

/** The preset for a level, adjusted for the kind of device. */
export function presetForDevice(level, mobile = false) {
  const base = PRESETS[level] ?? PRESETS.high;
  return mobile ? freeze({ ...base, ...MOBILE_OVERRIDES[level] ?? MOBILE_OVERRIDES.high }) : base;
}

/** Device pixel ratio to render at, given a preset and a CSS-pixel viewport. */
export function pixelRatioFor(preset, dpr, width, height) {
  const budget = preset.maxPixels && width > 0 && height > 0
    ? Math.sqrt(preset.maxPixels / (width * height)) : Infinity;
  return Math.max(0.6, Math.min(dpr, preset.pixelRatioCap, budget));
}

/** Dotted field paths every preset must define (used by tests and by apply). */
export function presetFields(preset = PRESETS.high) {
  const out = [];
  for (const [key, value] of Object.entries(preset)) {
    if (value && typeof value === 'object') {
      for (const sub of Object.keys(value)) out.push(`${key}.${sub}`);
    } else {
      out.push(key);
    }
  }
  return out.sort();
}

/** Normalise a stored/broadcast value to one of QUALITY_SETTINGS. */
export function normaliseSetting(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return QUALITY_SETTINGS.includes(v) ? v : DEFAULT_GRAPHICS;
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i;
const DISCRETE_GPU = /nvidia|geforce|quadro|rtx|gtx|radeon\s*(rx|pro|vii)|amd radeon(?!\s*graphics)|arc a\d/i;
const INTEGRATED_GPU = /intel|uhd|iris|hd graphics|mali|adreno|powervr|radeon graphics|vega \d/i;
const APPLE_SILICON = /apple (m\d|gpu)/i;

/**
 * Pick a preset from what is known about the device.
 *
 * @param {object} info
 * @param {boolean} [info.touch]        a touch-first device
 * @param {boolean} [info.mobile]       a phone/tablet user agent
 * @param {number}  [info.dpr]          devicePixelRatio
 * @param {boolean} [info.ios]          an iPhone or iPad
 * @param {string}  [info.gpu]          unmasked renderer string, if any
 * @param {number}  [info.cores]        navigator.hardwareConcurrency
 * @param {number}  [info.memory]       navigator.deviceMemory (GB)
 * @param {number}  [info.screenPixels] screen width * height in CSS px
 * @param {number}  [info.probeMs]      median frame time from a short probe
 * @returns {'low'|'medium'|'high'|'ultra'}
 */
export function pickAutoPreset(info = {}) {
  const gpu = String(info.gpu ?? '');
  const cores = Number(info.cores) || 4;
  const memory = Number(info.memory) || 8;
  const dpr = Number(info.dpr) || 1;

  // A CPU rasteriser is the floor no matter what else the machine has.
  if (SOFTWARE_RENDERER.test(gpu)) return 'low';

  let level;
  if (info.mobile || info.touch) {
    // Phones shade a lot of pixels on a small power budget; medium already
    // runs the post chain at a capped ratio. Weak or old handsets go low.
    // Safari reports no memory and hides the core count (often 4), so an
    // iPhone is recognised by its GPU rather than mistaken for an old Android.
    if (APPLE_SILICON.test(gpu) || info.ios) level = 'medium';
    else level = (memory <= 4 || cores <= 4) ? 'low' : 'medium';
  } else if (DISCRETE_GPU.test(gpu)) {
    level = (cores >= 12 && memory >= 16) ? 'ultra' : 'high';
  } else if (APPLE_SILICON.test(gpu)) {
    level = 'high';
  } else if (INTEGRATED_GPU.test(gpu)) {
    // An integrated GPU on a high-DPI laptop panel is the classic stutter case.
    level = dpr > 1.5 ? 'low' : 'medium';
  } else {
    // Masked or unknown renderer: judge by the rest of the machine.
    level = cores >= 8 && memory >= 8 ? 'high' : 'medium';
  }

  // A measured probe overrides the guess downward, never upward: a slow frame
  // is a fact, a fast one on an idle menu is not a promise.
  const probe = Number(info.probeMs);
  if (Number.isFinite(probe) && probe > 0) {
    if (probe > 40) level = 'low';
    else if (probe > 24) level = stepDown(level);
  }
  return level;
}

/** One level cheaper, clamped at low. */
export function stepDown(level) {
  const i = QUALITY_LEVELS.indexOf(level);
  return QUALITY_LEVELS[Math.max(0, i - 1)] ?? 'low';
}

/**
 * Resolve a setting to a concrete level.
 * @param {string} setting  any QUALITY_SETTINGS value (bad values mean auto)
 * @param {object} info     device facts for auto (see pickAutoPreset)
 */
export function resolveQuality(setting, info = {}) {
  const s = normaliseSetting(setting);
  return s === 'auto' ? pickAutoPreset(info) : s;
}

/** The preset object for a setting. */
export function presetFor(setting, info = {}) {
  return PRESETS[resolveQuality(setting, info)];
}

/**
 * Gather device facts in a browser. Safe to call headless (returns defaults).
 * Reads the unmasked renderer string when the extension is exposed.
 */
export function deviceInfo(renderer = null) {
  const info = { touch: false, mobile: false, dpr: 1, gpu: '', cores: 4, memory: 8, screenPixels: 0 };
  if (typeof window === 'undefined') return info;
  const nav = window.navigator ?? {};
  info.dpr = window.devicePixelRatio || 1;
  info.touch = (nav.maxTouchPoints ?? 0) > 0 && !!window.matchMedia?.('(pointer: coarse)')?.matches;
  info.mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent ?? '');
  info.ios = /iPhone|iPad|iPod/i.test(nav.userAgent ?? '')
    || (/Macintosh/.test(nav.userAgent ?? '') && (nav.maxTouchPoints ?? 0) > 1);
  info.cores = nav.hardwareConcurrency || 4;
  info.memory = nav.deviceMemory || 8;
  info.screenPixels = (window.screen?.width ?? 0) * (window.screen?.height ?? 0);
  try {
    const gl = renderer?.getContext?.();
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    info.gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl?.getParameter(gl.RENDERER) ?? '');
  } catch {
    info.gpu = '';
  }
  return info;
}

/**
 * The frame-time half of `auto`.
 *
 * Fed one frame time per rendered gameplay frame. After a warm-up it takes the
 * median of a window; if that is too slow it asks for one level lower, at most
 * twice per session, and never upward. Allocation-free after construction.
 */
export class AutoGovernor {
  constructor({ warmup = 90, window = 120, slowMs = 26, maxSteps = 2 } = {}) {
    this.warmup = warmup;
    this.samples = new Float32Array(window);
    this.sorted = new Float32Array(window);
    this.slowMs = slowMs;
    this.maxSteps = maxSteps;
    this.reset();
    this.steps = 0;
  }

  reset() {
    this.seen = 0;
    this.count = 0;
  }

  /**
   * @param {number} ms frame time in milliseconds
   * @returns {boolean} true when the caller should drop one quality level
   */
  sample(ms) {
    if (this.steps >= this.maxSteps || !(ms > 0) || ms > 250) return false;
    this.seen++;
    if (this.seen <= this.warmup) return false;
    this.samples[this.count++] = ms;
    if (this.count < this.samples.length) return false;
    this.sorted.set(this.samples);
    this.sorted.sort();
    const median = this.sorted[this.sorted.length >> 1];
    this.reset();
    if (median > this.slowMs) {
      this.steps++;
      return true;
    }
    return false;
  }
}

/**
 * Adaptive resolution for phones.
 *
 * Dropping a whole quality level recompiles shaders, which is itself a freeze.
 * Rendering slightly fewer pixels is far cheaper, so it is tried first: the
 * scale steps down when the median frame is slow, and is probed back up once
 * things have been smooth for a while.
 *
 * If a step down does not actually help, pixels were not the problem. iOS Low
 * Power Mode is the common case: it pins the page to 30 fps whatever is drawn.
 * The step is undone and the scaler stops, rather than blurring for nothing.
 */
export class ResolutionScaler {
  constructor({ steps = [1, 0.85, 0.72, 0.6], warmup = 60, window = 60, slowMs = 20, calm = 10 } = {}) {
    this.steps = steps;
    this.warmup = warmup;
    this.slowMs = slowMs;
    this.calm = calm;
    this.samples = new Float32Array(window);
    this.sorted = new Float32Array(window);
    this.index = 0;
    this.seen = 0;
    this.count = 0;
    this.smooth = 0;
    this.probes = 0;
    this.before = 0;        // median before the step under trial, or 0
    /** True once resolution has done all it can; the preset may step down. */
    this.spent = false;
    /** True when the display itself is holding the page at 30 fps. */
    this.capped = false;
    this.probing = false;
  }

  get scale() { return this.steps[this.index]; }

  /** @returns {boolean} true when `scale` changed */
  sample(ms) {
    if (this.capped || !(ms > 0) || ms > 250) return false;
    if (++this.seen <= this.warmup) return false;
    this.samples[this.count++] = ms;
    if (this.count < this.samples.length) return false;
    this.count = 0;
    this.sorted.set(this.samples);
    this.sorted.sort();
    return this._decide(this.sorted[this.sorted.length >> 1]);
  }

  _decide(median) {
    const slow = median > this.slowMs;
    if (this.before && slow && median > this.before * 0.93) {
      this.before = 0;
      this.index--;
      this.spent = true;
      this.capped = Math.abs(median - 1000 / 30) < 1.5;
      return this._changed();
    }
    this.before = 0;
    if (slow) {
      this.smooth = 0;
      if (this.probing) this.probes = Infinity;   // that was the ceiling
      this.probing = false;
      if (this.spent) return false;
      if (this.index >= this.steps.length - 1) { this.spent = true; return false; }
      this.before = median;
      this.index++;
      return this._changed();
    }
    this.probing = false;
    if (this.index > 0 && !this.spent && this.probes < 2 && ++this.smooth >= this.calm) {
      this.smooth = 0;
      this.probes++;
      this.probing = true;
      this.index--;
      return this._changed();
    }
    return false;
  }

  /** Resizing the targets is itself a slow frame or two; do not judge those. */
  _changed() { this.seen = this.warmup - 12; return true; }
}
