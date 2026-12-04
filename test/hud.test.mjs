// The revamped HUD: prompt chips must keep the game's prompt copy exactly,
// prices are highlighted without rewriting them, damage arcs point at the
// attacker, the HUD scale setting is clamped, and every element the HUD and the
// armoury look up is in the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  HUD_SCALE_MIN,
  HUD_SCALE_MAX,
  announceKind,
  clampHudScale,
  hitBearing,
  parsePrompt,
  priceRuns,
} from '../src/ui/hud.js';
import { CATEGORY_LABEL, ITEMS, doneLabel } from '../src/ui/shop.js';
import { readPageSource } from './page-source.mjs';

const joined = (parts) => parts.map((p) => p.text).join('');

test('prompt chips keep every prompt string character for character', () => {
  const prompts = [
    'PRESS E — 6 CHICKEN NUGGETS · +25 HP',
    'TAP USE — 6 CHICKEN NUGGETS · +25 HP',
    'PRESS E — OPEN SPACEPORT AIRLOCK — FREE',
    'PRESS E — USE TOWER LADDER',
    'PRESS E — SHAKE BANANA MACHINE',
    'PRESS E — PRIORITY OVERRIDE',
    'PRESS E — OPEN ARMOURY',
    'PRESS E — MYSTERY BOX (950)',
    'MYSTERY BOX — NEED 300 COINS · KILL ZOMBIES TO EARN MORE',
    'W — LAUNCH   |   E — EXIT SHIP',
    'W / S — CLIMB · SPACE — JUMP OFF',
    '— AK-47 —',
    'CLICK TO RESUME LOOKING',
    'BANANA CRAFT — CHARGED',
  ];
  for (const p of prompts) assert.equal(joined(parsePrompt(p)), p, p);
  assert.deepEqual(parsePrompt(''), []);
});

test('a "PRESS E" prompt becomes a key chip plus the unchanged label', () => {
  const parts = parsePrompt('PRESS E — 6 CHICKEN NUGGETS · +25 HP');
  assert.deepEqual(parts.filter((p) => p.type === 'key').map((p) => p.text), ['E']);
  assert.deepEqual(parts.filter((p) => p.type === 'text').map((p) => p.text),
    ['6 CHICKEN NUGGETS · +25 HP']);
  const touch = parsePrompt('TAP USE — SHAKE BANANA MACHINE');
  assert.deepEqual(touch.filter((p) => p.type === 'key').map((p) => p.text), ['USE']);
});

test('multi-key hints split into chips; prose prompts stay one text run', () => {
  const keys = parsePrompt('W — LAUNCH   |   E — EXIT SHIP').filter((p) => p.type === 'key');
  assert.deepEqual(keys.map((k) => k.text), ['W', 'E']);
  const prose = parsePrompt('MYSTERY BOX — NEED 300 COINS · KILL ZOMBIES TO EARN MORE');
  assert.equal(prose.length, 1);
  assert.equal(prose[0].type, 'text');
});

test('prices, shortfalls and FREE are found without changing the label', () => {
  for (const label of ['MYSTERY BOX (950)', 'OPEN SPACEPORT AIRLOCK — FREE',
    'MYSTERY BOX — NEED 300 COINS', 'DOOR (1,250)', 'PRIORITY OVERRIDE']) {
    assert.equal(priceRuns(label).map((r) => r.text).join(''), label);
  }
  const box = priceRuns('MYSTERY BOX (950)').find((r) => r.kind);
  assert.deepEqual({ kind: box.kind, amount: box.amount }, { kind: 'price', amount: 950 });
  assert.equal(priceRuns('DOOR (1,250)').find((r) => r.kind).amount, 1250);
  assert.equal(priceRuns('OPEN SPACEPORT AIRLOCK — FREE').find((r) => r.kind).kind, 'free');
  assert.equal(priceRuns('NEED 300 COINS').find((r) => r.kind).kind, 'need');
  assert.equal(priceRuns('PRIORITY OVERRIDE').some((r) => r.kind), false);
});

test('announcements are staged by kind', () => {
  assert.equal(announceKind('WAVE 3'), 'wave');
  assert.equal(announceKind('WAVE 3 CLEAR  +150'), 'clear');
  assert.equal(announceKind('WAVE 5 — CLIPPY HAS A SUGGESTION'), 'boss');
  assert.equal(announceKind('YOU DIED'), 'bad');
  assert.equal(announceKind('INEVITABLE SNAIL'), '');
});

test('damage arcs point toward the attacker in screen space', () => {
  // dx,dz is the attacker's offset from the player. Yaw 0 faces -Z.
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(near(hitBearing(0, 0, -1), 0), 'ahead');
  assert.ok(near(hitBearing(0, 1, 0), Math.PI / 2), 'right');
  assert.ok(near(hitBearing(0, -1, 0), -Math.PI / 2), 'left');
  assert.ok(near(Math.abs(hitBearing(0, 0, 1)), Math.PI), 'behind');
  // Turning left 90 degrees puts something that was ahead on your right.
  assert.ok(near(hitBearing(Math.PI / 2, 0, -1), Math.PI / 2));
});

test('the HUD scale setting is clamped to its range', () => {
  assert.equal(clampHudScale(0.5), HUD_SCALE_MIN);
  assert.equal(clampHudScale(9), HUD_SCALE_MAX);
  assert.equal(clampHudScale(1.1), 1.1);
  assert.equal(clampHudScale('1.2'), 1.2);
  assert.equal(clampHudScale('nonsense'), 1);
  assert.equal(clampHudScale(undefined), 1);
});

test('every armoury item has a card category, and hidden items say why', () => {
  for (const item of ITEMS) assert.ok(CATEGORY_LABEL[item.cat], `${item.id} has a category`);
  for (const item of ITEMS) {
    if (item.level) assert.equal(doneLabel(item), 'MAXED');
  }
  assert.equal(doneLabel(ITEMS.find((i) => i.id === 'medkit')), 'FULL HEALTH');
  const weapon = ITEMS.find((i) => i.cat === 'weapon');
  if (weapon) assert.equal(doneLabel(weapon), 'OWNED');
});

test('every element the HUD and armoury look up is in the page', async () => {
  const html = await readPageSource();
  const ids = new Set();
  for (const file of ['src/ui/hud.js', 'src/ui/shop.js']) {
    const src = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/(?:\$|getElementById)\('([\w-]+)'\)/g)) ids.add(m[1]);
  }
  assert.ok(ids.size > 50);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `#${id} is in index.html`);
});

test('the HUD reads and follows the hudScale, showFps and reducedMotion settings', async () => {
  const src = await readFile(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  for (const key of ['uu.hudScale', 'uu.showFps', 'uu.reducedMotion']) {
    assert.match(src, new RegExp(key.replace('.', '\\.')));
  }
  assert.match(src, /addEventListener\('uu:settings'/);
  const css = await readFile(new URL('../src/styles/hud.css', import.meta.url), 'utf8');
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /--hud-scale/);
});
