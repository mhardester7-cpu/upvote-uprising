import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  SETTINGS, SETTINGS_EVENT, DEFAULT_FOV, BASE_LOOK, GRAPHICS_PRESETS,
  getSetting, setSetting, resetSetting, normaliseSetting, allSettings, applySettingsTo, onSettingChange,
} from '../src/ui/gamesettings.js';
import { needsOnboarding, markOnboarded, ONBOARDED_KEY } from '../src/ui/onboarding.js';
import { checkRoomCode, cleanRoomCode } from '../src/ui/roomcode.js';
import { summariseRun, formatDuration, accuracyOf } from '../src/ui/results.js';
import { readPreference } from '../src/ui/preferences.js';

/** A localStorage and an event target, the two browser pieces settings need. */
function installBrowser() {
  const data = new Map();
  const saved = { localStorage: globalThis.localStorage, window: globalThis.window };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
  });
  globalThis.window = new EventTarget();
  return {
    data,
    restore() {
      if (saved.localStorage === undefined) delete globalThis.localStorage;
      else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: saved.localStorage });
      if (saved.window === undefined) delete globalThis.window;
      else globalThis.window = saved.window;
    },
  };
}

test('the settings table covers exactly the shared contract keys', () => {
  assert.deepEqual(Object.keys(SETTINGS).sort(), [
    'uu.fov', 'uu.graphics', 'uu.hudScale', 'uu.reducedMotion', 'uu.sensitivity',
    'uu.showFps',
    'uu.touch.adsSensitivity', 'uu.touch.aim', 'uu.touch.assist', 'uu.touch.leftFire', 'uu.touch.size', 'uu.volume.master', 'uu.volume.music', 'uu.volume.sfx',
  ]);
  assert.deepEqual(GRAPHICS_PRESETS, ['auto', 'low', 'medium', 'high', 'ultra']);
  assert.equal(SETTINGS['uu.fov'].def, DEFAULT_FOV);
  assert.equal(DEFAULT_FOV, 78);
});

test('values are clamped, snapped and typed before they are stored', () => {
  assert.equal(normaliseSetting('uu.sensitivity', 9), 3);
  assert.equal(normaliseSetting('uu.sensitivity', 0), 0.2);
  assert.equal(normaliseSetting('uu.sensitivity', '1.33'), 1.35);
  assert.equal(normaliseSetting('uu.fov', 140), 110);
  assert.equal(normaliseSetting('uu.fov', 'wide'), DEFAULT_FOV);
  assert.equal(normaliseSetting('uu.hudScale', 0.5), 0.8);
  assert.equal(normaliseSetting('uu.volume.music', 0.3), 0.3);
  assert.equal(normaliseSetting('uu.showFps', true), '1');
  assert.equal(normaliseSetting('uu.showFps', '0'), '0');
  assert.equal(normaliseSetting('uu.graphics', 'ultra'), 'ultra');
  assert.equal(normaliseSetting('uu.graphics', 'potato'), 'auto');
});

test('a change persists under its key and is broadcast as uu:settings', () => {
  const browser = installBrowser();
  try {
    const seen = [];
    window.addEventListener(SETTINGS_EVENT, (e) => seen.push(e.detail));

    assert.equal(setSetting('uu.sensitivity', 1.5), 1.5);
    assert.equal(setSetting('uu.graphics', 'low'), 'low');
    assert.equal(setSetting('uu.showFps', true), '1');
    assert.equal(setSetting('uu.volume.master', 2), 1);

    assert.equal(browser.data.get('uu.sensitivity'), '1.5');
    assert.equal(browser.data.get('uu.graphics'), 'low');
    assert.equal(browser.data.get('uu.showFps'), '1');
    assert.equal(readPreference('uu.volume.master'), '1');
    assert.deepEqual(seen, [
      { key: 'uu.sensitivity', value: 1.5 },
      { key: 'uu.graphics', value: 'low' },
      { key: 'uu.showFps', value: '1' },
      { key: 'uu.volume.master', value: 1 },
    ]);

    // Read back as a fresh page would: typed, from storage.
    assert.equal(getSetting('uu.sensitivity'), 1.5);
    assert.equal(getSetting('uu.graphics'), 'low');
    assert.equal(allSettings()['uu.showFps'], '1');

    // A corrupted stored value cannot reach the game.
    browser.data.set('uu.fov', '9000');
    assert.equal(getSetting('uu.fov'), 110);
  } finally {
    browser.restore();
  }
});

test('the game applies sensitivity, FOV, volumes and reduced motion live', () => {
  const browser = installBrowser();
  try {
    // The preference store keeps a page-lifetime copy; start from defaults.
    for (const key of Object.keys(SETTINGS)) resetSetting(key);
    const volumes = [];
    const body = { classes: new Set(), classList: null };
    body.classList = { toggle: (c, on) => (on ? body.classes.add(c) : body.classes.delete(c)) };
    const game = {
      input: { sensitivity: 0 },
      audio: { setVolumes: (v) => volumes.push(v) },
      shake: { intensity: 1 },
    };
    const stop = applySettingsTo(game, { body });
    assert.equal(game.input.sensitivity, BASE_LOOK);
    assert.equal(game.baseFov, DEFAULT_FOV);

    setSetting('uu.sensitivity', 2);
    setSetting('uu.fov', 100);
    setSetting('uu.volume.music', 0.25);
    setSetting('uu.reducedMotion', '1');
    assert.equal(game.input.sensitivity, BASE_LOOK * 2);
    assert.equal(game.baseFov, 100);
    assert.deepEqual(volumes.at(-1), { master: 1, music: 0.25, sfx: 1 });
    assert.ok(game.shake.intensity < 1);
    assert.ok(body.classes.has('reduced-motion'));

    stop();
    setSetting('uu.fov', 70);
    assert.equal(game.baseFov, 100, 'unsubscribed listeners keep applying changes');
  } finally {
    browser.restore();
  }
});

test('onSettingChange delivers key and value', () => {
  const browser = installBrowser();
  try {
    const got = [];
    const off = onSettingChange((k, v) => got.push([k, v]));
    setSetting('uu.hudScale', 1.2);
    off();
    setSetting('uu.hudScale', 1);
    assert.deepEqual(got, [['uu.hudScale', 1.2]]);
  } finally {
    browser.restore();
  }
});

test('the settings screen, pause and the volume mixer are wired to the contract', async () => {
  const settings = await readFile(new URL('../src/ui/settings.js', import.meta.url), 'utf8');
  const audio = await readFile(new URL('../src/engine/audio.js', import.meta.url), 'utf8');
  const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  for (const tab of ['gameplay', 'graphics', 'audio', 'controls', 'accessibility']) {
    assert.match(settings, new RegExp(`id: '${tab}'`));
  }
  for (const key of Object.keys(SETTINGS)) assert.ok(settings.includes(`'${key}'`), `${key} has no control`);
  assert.match(settings, /setSetting\(row\.key/);
  assert.match(audio, /setVolumes\(volumes = \{\}\)/);
  assert.match(audio, /this\.musicGain\.connect\(this\.musicBus \?\? this\.master\)/);
  assert.match(main, /applySettingsTo\(this\)/);
  assert.match(main, /settings\.open\('panel-pause'\)/);
  assert.match(main, /const fov = this\.baseFov \|\| FOV;/);
});

test('how to play is shown once and remembered', () => {
  const browser = installBrowser();
  try {
    assert.equal(needsOnboarding(), true);
    markOnboarded();
    assert.equal(browser.data.get(ONBOARDED_KEY), '1');
    assert.equal(needsOnboarding(), false);
  } finally {
    browser.restore();
  }
});

test('first PLAY, HOST and JOIN go through the how-to-play gate', async () => {
  const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const onboarding = await readFile(new URL('../src/ui/onboarding.js', import.meta.url), 'utf8');
  assert.match(main, /getElementById\('btn-play'\)[\s\S]*?firstRun\(\(\) => \{[\s\S]*?this\.startGame\(\)/);
  assert.match(main, /getElementById\('btn-host'\)[\s\S]*?firstRun\(\(\) => \{[\s\S]*?this\.startCoop\(''/);
  assert.match(main, /getElementById\('btn-join'\)[\s\S]*?firstRun\(\(\) => \{[\s\S]*?this\.startCoop\(check\.code\)/);
  assert.match(main, /this\.howTo\.open\('panel-pause'\)/);
  assert.match(onboarding, /if \(!needsOnboarding\(\)\) \{ then\(\); return true; \}/);
  // Nothing in the teaser names a hidden feature.
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const howto = html.slice(html.indexOf('id="panel-howto"'), html.indexOf('id="panel-dead"'));
  assert.doesNotMatch(howto, /SNAIL|DINOSAUR|AQUARIUM|NUGGET|CLIPPY|SPACEPORT|BANANA|PORK|RHYTHM|PRIORITY/i);
});

test('room codes are tidied as typed and explained when wrong', () => {
  assert.equal(cleanRoomCode('ab-c 2x9q'), 'ABC2X9');
  assert.deepEqual(checkRoomCode('abc234'), { ok: true, code: 'ABC234' });
  assert.equal(checkRoomCode('').ok, false);
  assert.match(checkRoomCode('ABC').message, /6 characters/);
  assert.match(checkRoomCode('ABCDE0').message, /O, I, 0 or 1/);
});

test('the run summary reports what the game tracks', () => {
  assert.equal(accuracyOf({ shots: 0, hits: 0 }), 0);
  assert.equal(accuracyOf({ shots: 40, hits: 10 }), 25);
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3725), '1:02:05');
  const rows = summariseRun({
    score: 1840, wave: 4, seconds: 190, earned: 37,
    stats: { shots: 40, hits: 23, kills: 9, headshots: 3, bosses: 0 },
  });
  const by = Object.fromEntries(rows.map((r) => [r.label, r.value]));
  assert.equal(by.WAVE, '4');
  assert.equal(by.KILLS, '9');
  assert.equal(by.ACCURACY, '57.5%');
  assert.equal(by.SURVIVED, '3:10');
  assert.equal(by['CREDITS EARNED'], '+37');
});
