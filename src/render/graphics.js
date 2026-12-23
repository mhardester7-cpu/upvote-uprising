// Applies a quality preset (quality.js) to the live renderer.
//
// Everything here works on objects the game already owns -- the renderer, the
// composer and its passes, the sun, the camera -- and changes them in place:
// render targets are resized or re-sampled rather than replaced, and a texture
// or shader is touched only when its value actually changes. Switching preset
// mid-run therefore costs one recompile/re-upload, never a leak.

import * as THREE from '../../vendor/three.module.js';
import {
  PRESETS, GRAPHICS_PREFERENCE, normaliseSetting, resolveQuality, deviceInfo,
  AutoGovernor, ResolutionScaler, stepDown, presetForDevice, pixelRatioFor,
} from './quality.js';
import { setCloudQuality } from './sky.js';
import { setTextureAnisotropy } from './texturequality.js';
import { setSurfaceDetail } from './surfacepatch.js';

/** Radius sky.js builds the dome at. */
const SKY_RADIUS = 600;

const TEXTURE_SLOTS = [
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap',
  'bumpMap', 'alphaMap', 'specularMap',
];

/** Highest MSAA count (<= wanted) that this format can actually multisample. */
function supportedSamples(gl, internalFormat, wanted) {
  const max = gl.getParameter(gl.MAX_SAMPLES) || 0;
  for (let n = Math.min(wanted, max); n > 0; n = n >> 1) {
    const fb = gl.createFramebuffer();
    const rb = gl.createRenderbuffer();
    const priorFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const priorRb = gl.getParameter(gl.RENDERBUFFER_BINDING);
    let ok = false;
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, internalFormat, 4, 4);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
      ok = gl.getError() === gl.NO_ERROR
        && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    } catch { ok = false; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, priorFb);
    gl.bindRenderbuffer(gl.RENDERBUFFER, priorRb);
    gl.deleteFramebuffer(fb);
    gl.deleteRenderbuffer(rb);
    if (ok) return n;
  }
  return 0;
}

export class GraphicsQuality {
  /**
   * @param game the Game; reads renderer, composer, ssaoPass, bloomPass,
   *   gradePass, sun, camera, scene, viewmodel, webkitCompatibility
   * @param {object} opts
   * @param {string} opts.setting  stored `uu.graphics` value
   */
  constructor(game, { setting = 'auto' } = {}) {
    this.game = game;
    this.setting = normaliseSetting(setting);
    this.info = deviceInfo(game.renderer);
    this.level = resolveQuality(this.setting, this.info);
    this.mobile = !!(this.info.mobile || this.info.touch);
    this.preset = presetForDevice(this.level, this.mobile);
    this.governor = new AutoGovernor();
    this.scaler = new ResolutionScaler();
    this.maxAnisotropy = game.renderer.capabilities.getMaxAnisotropy?.() || 1;
    setTextureAnisotropy(Math.min(this.preset.anisotropy, this.maxAnisotropy));
    this._onSettings = (event) => {
      const detail = event?.detail;
      if (!detail || detail.key !== GRAPHICS_PREFERENCE) return;
      this.set(detail.value);
    };
    if (typeof window !== 'undefined') window.addEventListener('uu:settings', this._onSettings);
  }

  /** Change the setting ('auto' or a level) and re-apply live. */
  set(setting) {
    this.setting = normaliseSetting(setting);
    this.governor = new AutoGovernor();
    this.scaler = new ResolutionScaler();
    this.apply(resolveQuality(this.setting, this.info));
  }

  /**
   * Feed one gameplay frame time. In auto, a sustained slow median steps the
   * level down (at most twice). Allocation-free.
   */
  sample(frameMs) {
    // Phones trade resolution first, on every setting: a chosen preset is a
    // choice of look, and no look survives 20 fps on a touch screen.
    if (this.mobile) {
      if (this.scaler.sample(frameMs)) this._applyResolution();
      if (!this.scaler.spent || this.scaler.capped) return;
    }
    if (this.setting !== 'auto') return;
    if (this.governor.sample(frameMs) && this.level !== 'low') {
      const next = stepDown(this.level);
      console.log(`[gfx] auto quality: ${this.level} -> ${next} (slow frames)`);
      this.apply(next);
    }
  }

  /** Resize the frame to the preset, the device and the adaptive scale. */
  _applyResolution() {
    const g = this.game;
    g.pixelRatio = this.pixelRatio();
    g.renderer.setPixelRatio(g.pixelRatio);
    g.composer?.setPixelRatio(g.pixelRatio);
    g._resize?.(true);
  }

  /** The ratio to render at for the current viewport. */
  pixelRatio() {
    if (typeof window === 'undefined') return 1;
    const dpr = window.devicePixelRatio || 1;
    if (this.mobile) {
      return pixelRatioFor(this.preset, dpr, window.innerWidth, window.innerHeight) * this.scaler.scale;
    }
    return Math.min(dpr, this.preset.pixelRatioCap, this.game.webkitCompatibility ? 1.25 : Infinity);
  }

  /** Apply a concrete level. `initial` skips work that only matters live. */
  apply(level, { initial = false } = {}) {
    const g = this.game;
    const p = presetForDevice(level, this.mobile);
    const prev = initial ? null : this.preset;
    this.level = level in PRESETS ? level : 'high';
    this.preset = p;
    let recompile = false;

    // ---- resolution ----------------------------------------------------
    const pixelRatio = this.pixelRatio();
    const ratioChanged = pixelRatio !== g.pixelRatio;
    g.pixelRatio = pixelRatio;
    g.renderer.setPixelRatio(pixelRatio);
    g.composer?.setPixelRatio(pixelRatio);

    // ---- multisampling on the post chain's targets ---------------------
    if (g.composer) {
      const gl = g.renderer.getContext();
      const half = !!gl.getExtension('EXT_color_buffer_float');
      const fmt = half ? gl.RGBA16F : gl.RGBA8;
      if (this._sampleCap === undefined) this._sampleCap = supportedSamples(gl, fmt, 4);
      // Same rule as startup: 2x once the device is already supersampling.
      const wanted = Math.min(p.msaa, pixelRatio >= 1.25 ? 2 : 4, this._sampleCap);
      for (const rt of [g.composer.renderTarget1, g.composer.renderTarget2]) {
        if (rt.samples !== wanted) {
          rt.samples = wanted;
          rt.dispose();
        }
      }
    }
    if (ratioChanged && !initial) g._resize?.(true);

    // ---- sun shadow -------------------------------------------------------
    const sun = g.sun;
    if (sun) {
      const size = p.shadow.mapSize;
      if (sun.shadow.mapSize.x !== size) {
        sun.shadow.mapSize.set(size, size);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      const type = p.shadow.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
      if (g.renderer.shadowMap.type !== type) {
        g.renderer.shadowMap.type = type;
        recompile = true;
      }
      const S = p.shadow.extent;
      g.shadowExtent = S;
      const cam = sun.shadow.camera;
      cam.left = -S; cam.right = S; cam.top = S; cam.bottom = -S;
      cam.updateProjectionMatrix();
      // Bias in proportion to one texel: a fixed bias tuned for one density
      // acne-strips the floor at another, or peter-pans every prop.
      const texel = (S * 2) / size;
      sun.shadow.normalBias = Math.max(0.02, texel * 1.25);
      sun.shadow.bias = -0.0004;
      sun.shadow.radius = p.shadow.soft ? 1 : 2;
      sun.shadow.needsUpdate = true;
    }

    // ---- post passes ----------------------------------------------------
    if (g.ssaoPass) {
      g.ssaoPass.enabled = p.ssao.enabled;
      g.ssaoPass.configure?.(p.ssao);
    }
    if (g.bloomPass) {
      g.bloomPass.enabled = p.bloom.enabled;
      g.bloomPass.strength = p.bloom.strength;
    }
    if (g.gradePass) {
      g.gradePass.enabled = p.grade.enabled;
      g.gradePass.configure(p.grade);
    }

    // ---- view distance / sky ---------------------------------------------
    if (g.camera && g.camera.far !== p.drawDistance) {
      g.camera.far = p.drawDistance;
      g.camera.updateProjectionMatrix();
    }
    // The dome has to fit inside the far plane. At its built size (600 m) a
    // shorter draw distance cut a black hole through the middle of the sky.
    // It writes no depth and follows the camera, so its size is invisible.
    g.sky?.scale.setScalar(Math.min(SKY_RADIUS, p.drawDistance * 0.9));
    setCloudQuality(p.cloudOctaves);

    // ---- effects --------------------------------------------------------
    g.effects?.setQuality?.(p);

    if (setSurfaceDetail(p.surfaceDetail)) recompile = true;

    // ---- textures -------------------------------------------------------
    const aniso = Math.min(p.anisotropy, this.maxAnisotropy);
    setTextureAnisotropy(aniso);
    if (!initial && (!prev || prev.anisotropy !== p.anisotropy)) this._refreshTextures(aniso);
    if (recompile && !initial) this._recompile();
  }

  _eachMaterial(fn) {
    const g = this.game;
    const seen = new Set();
    const visit = (root) => root?.traverse?.((o) => {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || seen.has(m)) continue;
        seen.add(m);
        fn(m);
      }
    });
    visit(g.scene);
    visit(g.viewmodel?.scene);
  }

  _recompile() {
    this._eachMaterial((m) => { m.needsUpdate = true; });
  }

  /** Re-filter every live texture at the new anisotropy (re-upload once). */
  _refreshTextures(aniso) {
    const seen = new Set();
    this._eachMaterial((m) => {
      for (const slot of TEXTURE_SLOTS) {
        const t = m[slot];
        if (!t || seen.has(t) || t.isRenderTargetTexture) continue;
        seen.add(t);
        if (t.anisotropy === aniso) continue;
        const img = t.image;
        // A closed ImageBitmap reports zero size and cannot be re-uploaded.
        if (!img || !(img.width > 0 || img.data)) continue;
        t.anisotropy = aniso;
        t.needsUpdate = true;
      }
      for (const u of Object.values(m.uniforms ?? {})) {
        const t = u?.value;
        if (!t?.isTexture || seen.has(t) || !t.isDataArrayTexture) continue;
        seen.add(t);
        if (t.anisotropy === aniso || !t.image?.data) continue;
        t.anisotropy = aniso;
        t.needsUpdate = true;
      }
    });
  }

  dispose() {
    if (typeof window !== 'undefined') window.removeEventListener('uu:settings', this._onSettings);
  }
}
