// The tail of the post chain: the first-person weapon, and the final grade.
//
// Chain (graphics.js toggles the optional pieces per quality preset):
//
//   RenderPass -> SSAO -> ViewModel -> Bloom -> Output (ACES + sRGB) -> Grade
//
// The viewmodel used to be drawn straight to the screen after the composer.
// That kept it out of the occlusion pass -- correct, a gun an arm's length
// from the lens must not be darkened by the world behind it -- but also out of
// bloom and the grade, so the muzzle flash was the one emissive in the game
// that never glowed and the vignette stopped at the edge of the weapon. Drawing
// it into the composer's buffer *after* SSAO and *before* bloom keeps the first
// property and fixes both of the others.
//
// The grade runs on display-referred (tone mapped, sRGB) pixels, which is where
// contrast, saturation and split-toning behave the way a colourist expects. It
// is one fullscreen pass with no texture fetches beyond the frame, so dropping
// it on the low preset is a real saving but keeping it is not expensive.

import * as THREE from '../../vendor/three.module.js';
import { Pass, FullScreenQuad } from '../../vendor/postprocessing/Pass.js';

/** Draws a second scene over the composer's current buffer with fresh depth. */
export class ViewModelPass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
    this.clear = false;
  }

  render(renderer, writeBuffer, readBuffer) {
    if (!this.scene.visible) return;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
  }
}

const GRADE_VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const GRADE_FRAG = /* glsl */`
  uniform sampler2D tDiffuse;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uContrast;
  uniform float uSaturation;
  uniform vec3 uShadowTint;
  uniform vec3 uHighlightTint;
  uniform float uVignette;
  uniform float uGrain;
  varying vec2 vUv;

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb;

    // Gentle S-curve: deeper shadows, a firmer mid-tone, highlights untouched
    // above the shoulder ACES already rolled off.
    vec3 s = c * c * (3.0 - 2.0 * c);
    c = mix(c, s, uContrast);

    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, uSaturation);

    // Split tone: cool shade, warm light. Weighted so mid-grey is untouched.
    float shade = 1.0 - smoothstep(0.0, 0.45, l);
    float light = smoothstep(0.55, 1.0, l);
    c += uShadowTint * shade + uHighlightTint * light;

    // Vignette, aspect-correct so it is round rather than following the frame.
    vec2 d = vUv - 0.5;
    d.x *= uResolution.x / max(1.0, uResolution.y);
    float v = smoothstep(0.95, 0.32, length(d));
    c *= mix(1.0 - uVignette, 1.0, v);

    // Luma-weighted grain, strongest in the mid-tones, re-rolled every frame.
    if (uGrain > 0.0) {
      float n = hash(vUv * uResolution + fract(uTime * 7.31) * 517.0) - 0.5;
      c += n * uGrain * (1.0 - abs(l - 0.5) * 1.4);
    }

    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }
`;

/** Colour grade, vignette and grain, on tone-mapped sRGB pixels. */
export class GradePass extends Pass {
  constructor() {
    super();
    this.uniforms = {
      tDiffuse: { value: null },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uContrast: { value: 0.22 },
      uSaturation: { value: 1.08 },
      uShadowTint: { value: new THREE.Vector3(-0.006, 0.0, 0.012) },
      uHighlightTint: { value: new THREE.Vector3(0.014, 0.006, -0.01) },
      uVignette: { value: 0.3 },
      uGrain: { value: 0.018 },
    };
    this.material = new THREE.ShaderMaterial({
      name: 'GradePass',
      uniforms: this.uniforms,
      vertexShader: GRADE_VERT,
      fragmentShader: GRADE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.material);
    this._time = 0;
  }

  /** Apply a preset's grade block: { vignette, grain }. */
  configure(grade) {
    this.uniforms.uVignette.value = grade.vignette;
    this.uniforms.uGrain.value = grade.grain;
  }

  setSize(width, height) {
    this.uniforms.uResolution.value.set(width, height);
  }

  render(renderer, writeBuffer, readBuffer, deltaTime) {
    this._time += deltaTime || 0.016;
    this.uniforms.uTime.value = this._time % 1000;
    this.uniforms.tDiffuse.value = readBuffer.texture;
    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear();
    }
    this.fsQuad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}
