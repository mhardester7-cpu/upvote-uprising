import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PRESETS, QUALITY_LEVELS, QUALITY_SETTINGS, GRAPHICS_PREFERENCE, presetFields,
  pickAutoPreset, resolveQuality, normaliseSetting, stepDown, AutoGovernor,
} from '../src/render/quality.js';
import { Effects } from '../src/render/effects.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('every quality preset defines every field with a sane value', () => {
  const fields = presetFields(PRESETS.high);
  assert.ok(fields.length >= 20, 'the preset table lost its fields');
  for (const level of QUALITY_LEVELS) {
    assert.deepEqual(presetFields(PRESETS[level]), fields, `${level} is missing or adds a field`);
    const p = PRESETS[level];
    assert.ok(p.pixelRatioCap >= 0.75 && p.pixelRatioCap <= 2, `${level} pixel ratio`);
    assert.ok([0, 2, 4].includes(p.msaa), `${level} msaa`);
    assert.ok([1024, 2048, 4096].includes(p.shadow.mapSize), `${level} shadow map`);
    assert.ok([4, 8, 16].includes(p.ssao.samples), `${level} ssao samples`);
    assert.ok(p.ssao.scale > 0 && p.ssao.scale <= 1, `${level} ssao scale`);
    assert.ok(p.cloudOctaves >= 2 && p.cloudOctaves <= 6, `${level} clouds`);
    assert.ok(p.practicalLights >= 1 && p.practicalLights <= 10, `${level} lights`);
    assert.ok(p.drawDistance >= 400, `${level} draw distance would clip inside the fog`);
    assert.ok(Object.isFrozen(p) && Object.isFrozen(p.shadow), `${level} is mutable`);
  }
});

test('presets get strictly more expensive from low to ultra', () => {
  const cost = (p) => [p.pixelRatioCap, p.shadow.mapSize, p.shadow.extent,
    p.anisotropy, p.drawDistance, p.cloudOctaves, p.practicalLights, p.decals];
  for (let i = 1; i < QUALITY_LEVELS.length; i++) {
    const lo = cost(PRESETS[QUALITY_LEVELS[i - 1]]);
    const hi = cost(PRESETS[QUALITY_LEVELS[i]]);
    lo.forEach((value, k) => assert.ok(hi[k] >= value,
      `${QUALITY_LEVELS[i]} is cheaper than ${QUALITY_LEVELS[i - 1]} on field ${k}`));
  }
  // Low has to be cheaper than the pre-revamp renderer (DPR 1.5, 2048 soft
  // shadows, SSAO, bloom, 4x MSAA, ten interior lights).
  const low = PRESETS.low;
  assert.ok(low.pixelRatioCap <= 1);
  assert.equal(low.msaa, 0);
  assert.equal(low.ssao.enabled, false);
  assert.equal(low.bloom.enabled, false);
  assert.equal(low.grade.enabled, false);
  assert.ok(low.shadow.mapSize < 2048 && !low.shadow.soft);
  assert.ok(low.practicalLights < 10);
  assert.equal(low.surfaceDetail, false, 'low still pays for the anti-tiling patch');
  // High is the new desktop default look: every effect on.
  const high = PRESETS.high;
  assert.ok(high.ssao.enabled && high.bloom.enabled && high.grade.enabled && high.shadow.soft);
});

test('auto picks a preset from the device', () => {
  assert.equal(pickAutoPreset({ gpu: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)' }), 'low');
  assert.equal(pickAutoPreset({ gpu: 'llvmpipe (LLVM 15.0.7, 256 bits)' }), 'low');
  assert.equal(pickAutoPreset({ mobile: true, touch: true, cores: 4, memory: 4, gpu: 'Adreno (TM) 610' }), 'low');
  assert.equal(pickAutoPreset({ mobile: true, touch: true, cores: 8, memory: 8, gpu: 'Apple GPU' }), 'medium');
  assert.equal(pickAutoPreset({ gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11)', cores: 8, memory: 16 }), 'high');
  assert.equal(pickAutoPreset({ gpu: 'NVIDIA GeForce RTX 4090', cores: 16, memory: 32 }), 'ultra');
  assert.equal(pickAutoPreset({ gpu: 'Apple M2' , cores: 8 }), 'high');
  assert.equal(pickAutoPreset({ gpu: 'Intel(R) UHD Graphics 620', dpr: 1 }), 'medium');
  assert.equal(pickAutoPreset({ gpu: 'Intel(R) Iris(R) Xe Graphics', dpr: 2 }), 'low');
  assert.equal(pickAutoPreset({ gpu: '', cores: 12, memory: 16 }), 'high');
  assert.equal(pickAutoPreset({ gpu: '', cores: 4, memory: 4 }), 'medium');
  // A slow probe only ever lowers the guess.
  assert.equal(pickAutoPreset({ gpu: 'NVIDIA GeForce RTX 3070', cores: 8, probeMs: 30 }), 'medium');
  assert.equal(pickAutoPreset({ gpu: 'NVIDIA GeForce RTX 3070', cores: 8, probeMs: 60 }), 'low');
  assert.equal(pickAutoPreset({ gpu: 'Intel(R) UHD Graphics 620', probeMs: 4 }), 'medium');
});

test('the stored setting resolves, and junk falls back to auto', () => {
  assert.deepEqual(QUALITY_SETTINGS, ['auto', 'low', 'medium', 'high', 'ultra']);
  assert.equal(GRAPHICS_PREFERENCE, 'uu.graphics');
  assert.equal(normaliseSetting('ULTRA'), 'ultra');
  assert.equal(normaliseSetting('potato'), 'auto');
  assert.equal(normaliseSetting(null), 'auto');
  assert.equal(resolveQuality('low', { gpu: 'NVIDIA GeForce RTX 4090' }), 'low');
  assert.equal(resolveQuality('auto', { gpu: 'SwiftShader' }), 'low');
  assert.equal(stepDown('ultra'), 'high');
  assert.equal(stepDown('low'), 'low');
});

test('the auto governor steps down on a sustained slow median, at most twice', () => {
  const gov = new AutoGovernor({ warmup: 5, window: 10, slowMs: 26, maxSteps: 2 });
  let drops = 0;
  for (let i = 0; i < 15; i++) if (gov.sample(16)) drops++;
  assert.equal(drops, 0, 'fast frames must never lower quality');
  for (let i = 0; i < 100; i++) if (gov.sample(40)) drops++;
  assert.equal(drops, 2, 'the governor did not cap its step-downs');
  // A few spikes inside a fast window do not trigger it.
  const calm = new AutoGovernor({ warmup: 0, window: 10, slowMs: 26 });
  let calmDrops = 0;
  for (let i = 0; i < 30; i++) if (calm.sample(i % 10 === 0 ? 120 : 15)) calmDrops++;
  assert.equal(calmDrops, 0);
});

test('the renderer reads uu.graphics at startup and applies uu:settings live', () => {
  const main = read('src/main.js');
  assert.match(main, /new GraphicsQuality\(this, \{\s*setting: readPreference\(GRAPHICS_PREFERENCE, 'auto'\)/);
  const graphics = read('src/render/graphics.js');
  assert.match(graphics, /addEventListener\('uu:settings'/);
  assert.match(graphics, /detail\.key !== GRAPHICS_PREFERENCE/);
  // Preset changes reuse and dispose rather than leak.
  assert.match(graphics, /sun\.shadow\.map\?\.dispose\(\)/);
  assert.match(graphics, /rt\.dispose\(\)/);
  // The weapon is drawn inside the post chain, after SSAO and before bloom.
  const order = ['this.composer.addPass(this.ssaoPass)', 'this.composer.addPass(this.viewModelPass)',
    'this.composer.addPass(this.bloomPass)', 'this.composer.addPass(new OutputPass())',
    'this.composer.addPass(this.gradePass)'].map((s) => main.indexOf(s));
  assert.ok(order.every((i) => i > 0), 'a post pass is missing');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'post passes are out of order');
});

test('impact effects are pooled and scale with the preset', () => {
  const scene = { children: [], add(object) { this.children.push(object); } };
  const effects = new Effects(scene);
  const childCount = scene.children.length;
  effects.setQuality(PRESETS.high);
  for (let i = 0; i < 200; i++) effects.bulletImpact(0, 1, 0, 0, 0, 1, 0x888888);
  assert.equal(scene.children.length, childCount, 'impacts added scene objects');
  assert.equal(effects.decals.count, PRESETS.high.decals, 'decals are not a bounded ring');
  assert.ok(effects.sparkPool.some((p) => p.active), 'bullet impacts throw no sparks');

  effects.clear();
  effects.setQuality(PRESETS.low);
  effects.bulletImpact(0, 1, 0, 0, 0, 1, 0x888888);
  assert.equal(effects.decals.count, 0, 'low still stamps decals');
  const debris = effects.particlePool.filter((p) => p.active).length;
  assert.ok(debris > 0 && debris < 7, 'low did not thin the debris');

  effects.clear();
  effects.setQuality(PRESETS.high);
  effects.fleshImpact(0, 1, 0, 0, 0, 1, true);
  assert.ok(effects.smokePool.some((p) => p.active && p.tr > p.tg * 4), 'hits leave no red mist');
});
