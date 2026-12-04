// Breaking up texture repetition on the architecture.
//
// Every floor, wall and ceiling in the complex samples one of four photographed
// sets (or their procedural stand-ins) at a fixed world scale. Seen across a
// 40 m hall that is the same 1.6 m concrete square forty times over, and the
// eye finds the grid instantly -- the single most "videogame" thing in the
// starting room.
//
// The fix is the standard cheap one: sample the texture twice, the second time
// rotated and rescaled, and blend between them with low-frequency noise in UV
// space (which is world space here, since the UVs are world units / tile).
// A third, much lower-frequency noise modulates brightness so large areas vary
// the way real poured concrete does. Normal, roughness and occlusion maps use
// the same blend weight so relief stays registered with colour.
//
// Two orientation-dependent touches ride along, keyed off the world normal:
//   * floors (faces pointing up) get damp patches: darker albedo and a much
//     lower roughness, so the floor picks up the light fixtures as soft
//     reflections instead of reading as chalk;
//   * ceilings (faces pointing down) have the photograph's contrast pulled
//     toward its own average -- a ceiling is a painted soffit in shadow, and a
//     full-contrast concrete photo overhead is what read as "muddy".
//
// All of it is one onBeforeCompile with a stable cache key per variant, so
// every material of a kind shares one program.

import * as THREE from '../../vendor/three.module.js';

/**
 * Whether newly compiled architecture uses the patch. The low preset turns it
 * off (graphics.js recompiles on change): two samples per map and a few noise
 * lookups are cheap on a GPU but not on the weakest integrated parts.
 */
let detailEnabled = true;
export function setSurfaceDetail(enabled) {
  const next = !!enabled;
  const changed = next !== detailEnabled;
  detailEnabled = next;
  return changed;
}
export function surfaceDetail() { return detailEnabled; }

const NOISE = /* glsl */`
  float atHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float atNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(atHash(i), atHash(i + vec2(1.0, 0.0)), u.x),
               mix(atHash(i + vec2(0.0, 1.0)), atHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
`;

const MAP_FRAGMENT = /* glsl */`
  vec2 atUvB = vec2(0.0);
  float atW = 0.0;
  float atWet = 0.0;
  float atUp = 0.0;
  #ifndef FLAT_SHADED
    atUp = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz).y;
  #endif
  #ifdef USE_MAP
    {
      vec2 uvA = vMapUv;
      atUvB = mat2(0.8, -0.6, 0.6, 0.8) * uvA * 0.613 + vec2(0.37, 0.71);
      float n1 = atNoise(uvA * 0.31 + 3.1);
      atW = smoothstep(0.3, 0.7, n1);
      vec4 texA = texture2D(map, uvA);
      vec4 texB = texture2D(map, atUvB);
      vec4 sampledDiffuseColor = mix(texA, texB, atW);
      // Low-frequency brightness drift across a room.
      float macro = atNoise(uvA * 0.09 + 11.7) * 0.7 + atNoise(uvA * 0.23 + 5.3) * 0.3;
      sampledDiffuseColor.rgb *= mix(0.8, 1.12, macro);
      #ifdef AT_CEILING
        if (atUp < -0.5) {
          // The far-mip average is the photo's own mean colour.
          // Mostly-neutral paint over the slab: the photo's own mean, two
          // thirds desaturated, with a third of its detail left in.
          vec3 mean = texture2D(map, uvA, 8.0).rgb;
          mean = mix(vec3(dot(mean, vec3(0.2126, 0.7152, 0.0722))), mean, 0.35);
          sampledDiffuseColor.rgb = mix(mean, sampledDiffuseColor.rgb, 0.3) * AT_CEILING;
        }
      #endif
      #ifdef AT_WET
        if (atUp > 0.5) {
          float wet = atNoise(uvA * 0.17 + 23.9);
          atWet = smoothstep(0.62, 0.8, wet) * AT_WET;
          sampledDiffuseColor.rgb *= 1.0 - atWet * 0.32;
        }
      #endif
      diffuseColor *= sampledDiffuseColor;
    }
  #endif
`;

function blendSample(chunk, sampler, uvVar) {
  const plain = `texture2D( ${sampler}, ${uvVar} )`;
  if (!chunk.includes(plain)) return chunk;
  return chunk.replace(plain,
    `mix( texture2D( ${sampler}, ${uvVar} ), texture2D( ${sampler}, atUvB ), atW )`);
}

/**
 * Patch a MeshStandardMaterial in place with anti-tiling sampling.
 *
 * @param {THREE.MeshStandardMaterial} material  must use world-scale UVs
 * @param {object} opts
 * @param {number} [opts.wet]      0..1 strength of floor damp patches (0 = off)
 * @param {number} [opts.ceiling]  brightness of down-facing faces (0 = no
 *                                  ceiling treatment)
 */
export function antiTile(material, { wet = 0, ceiling = 0 } = {}) {
  const key = `antitile|${wet}|${ceiling}`;
  material.onBeforeCompile = (shader) => {
    if (!detailEnabled) return;
    if (wet > 0) shader.defines.AT_WET = wet.toFixed(3);
    if (ceiling > 0) shader.defines.AT_CEILING = ceiling.toFixed(3);
    let frag = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}`)
      .replace('#include <map_fragment>', MAP_FRAGMENT)
      // Only replace the sampling inside these chunks; the uv selection and
      // everything else stays three's own code.
      .replace('#include <normal_fragment_maps>',
        blendSample(THREE.ShaderChunk.normal_fragment_maps, 'normalMap', 'vNormalMapUv'))
      .replace('#include <roughnessmap_fragment>',
        blendSample(THREE.ShaderChunk.roughnessmap_fragment, 'roughnessMap', 'vRoughnessMapUv')
        + '\n  roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.3, atWet);')
      .replace('#include <metalnessmap_fragment>',
        blendSample(THREE.ShaderChunk.metalnessmap_fragment, 'metalnessMap', 'vMetalnessMapUv'))
      .replace('#include <aomap_fragment>',
        blendSample(THREE.ShaderChunk.aomap_fragment, 'aoMap', 'vAoMapUv'));
    shader.fragmentShader = frag;
  };
  material.customProgramCacheKey = () => `${key}|${detailEnabled ? 1 : 0}`;
  material.userData.antiTile = { wet, ceiling };
  return material;
}
