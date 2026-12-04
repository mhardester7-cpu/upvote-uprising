import { readPageSource } from './page-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readPageSource();
const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');

const menuAt = html.indexOf('id="panel-menu"');
const menuEnd = html.indexOf('id="panel-coop"', menuAt);
const menu = html.slice(menuAt, menuEnd);

test('the front menu keeps controls on demand instead of showing a permanent legend', () => {
  assert.doesNotMatch(menu, /id="keys-desktop"/);
  assert.doesNotMatch(menu, /class="keys keys-touch"/);
  assert.doesNotMatch(menu, />W A S D</);
  assert.match(menu, /<nav class="menu-actions"/);
  assert.match(menu, /id="btn-settings"><span>SETTINGS<\/span>/);

  assert.match(html, /<div class="panel screen hidden" id="panel-settings"/);
  assert.match(html, /<div id="binds"><\/div>/);
  assert.match(main, /getElementById\('btn-settings'\)[\s\S]*settings\.open\('panel-menu'\)/);
});

test('the front menu has one primary action and the rest as a quiet list', () => {
  // Exactly one accent-filled button on the front screen: PLAY SOLO.
  const filled = menu.match(/class="btn(?: btn-hero)?"/g) ?? [];
  assert.equal(filled.length, 1);
  assert.match(menu, /<button class="btn btn-hero" id="btn-play"[^>]*>[\s\S]*PLAY SOLO/);
  for (const [id, label] of [
    ['btn-coop', 'PLAY CO-OP'], ['btn-loadout', 'LOADOUT'], ['btn-shop', 'SHOP'],
    ['btn-settings', 'SETTINGS'], ['btn-howto', 'HOW TO PLAY'], ['btn-credits', 'ART CREDITS'],
  ]) {
    assert.match(menu, new RegExp(`class="nav-item" id="${id}"[^>]*><span>${label}</span>`), id);
  }
  // Co-op is its own screen now, not a form crammed under the title.
  assert.doesNotMatch(menu, /id="mp-code"|id="mp-public"|id="btn-host"/);
  assert.match(html, /id="panel-coop"[\s\S]*id="mp-name"[\s\S]*id="btn-host"[\s\S]*id="mp-code"[\s\S]*id="btn-join"[\s\S]*id="mp-rooms"/);
  // Play buttons are never shipped disabled: consent explains itself instead.
  assert.doesNotMatch(html, /id="btn-(?:play|host|join)"[^>]*disabled/);
});

test('menu panels stay within the viewport and scroll rather than clipping words', () => {
  assert.match(html, /\.panel \{[^}]*max-height: calc\(100vh - 24px\); max-height: calc\(100dvh - 24px\);[^}]*overflow-x: hidden; overflow-y: auto;/);
  assert.match(html, /#overlay \{\s*display: grid;[^}]*overflow-x: hidden; overflow-y: auto;/);
});

test('every sub-screen has a BACK that Escape presses', async () => {
  const screens = await readFile(new URL('../src/ui/screens.js', import.meta.url), 'utf8');
  for (const id of ['panel-coop', 'panel-loadout', 'panel-auth', 'panel-shop',
    'panel-credits', 'panel-settings', 'panel-howto']) {
    const at = html.indexOf(`id="${id}"`);
    const head = html.slice(at, html.indexOf('</div>', html.indexOf('class="screen-head"', at)));
    assert.match(head, /class="back"[^>]*data-back/, `${id} has no BACK`);
  }
  assert.match(screens, /e\.key !== 'Escape'[\s\S]*querySelector\('\[data-back\]'\)[\s\S]*back\.click\(\)/);
  // The game's input handler cancels keys that land on the page body, which is
  // where focus sits on touch screens: BACK must not depend on defaultPrevented.
  assert.doesNotMatch(screens, /e\.key !== 'Escape' \|\| e\.defaultPrevented/);
  assert.match(main, /initScreens\(this\.ui\.overlay/);
});

test('the overlay shades rather than hides the live scene behind the menu', () => {
  const overlay = html.match(/#overlay \{\s*display: grid;[^}]*\}/)[0];
  assert.doesNotMatch(overlay, /backdrop-filter/);
  assert.match(overlay, /rgba\(7, 9, 12, \.18\)/);
});
