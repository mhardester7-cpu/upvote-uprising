// HOW TO PLAY: shown once, automatically, before the first run a browser
// starts; skippable; reopenable from the menu and from pause.
//
// The first-run path holds on to whatever the player pressed (PLAY SOLO, HOST,
// JOIN) and runs it when they continue, so the click that dismisses the
// screen is the user gesture that starts audio and takes the pointer lock.

import { readPreference, writePreference } from './preferences.js';
import { actionLabel } from '../engine/bindings.js';

export const ONBOARDED_KEY = 'uu.onboarded';

export function needsOnboarding() {
  return readPreference(ONBOARDED_KEY, '0') !== '1';
}

export function markOnboarded() {
  writePreference(ONBOARDED_KEY, '1');
}

/** The desktop controls the card lists, as [label, action ids]. */
const KEY_ROWS = [
  ['Move', ['forward', 'left', 'back', 'right']],
  ['Sprint · Jump', ['sprint', 'jump']],
  ['Fire · Aim', ['fire', 'ads']],
  ['Reload', ['reload']],
  ['Use · Open · Buy', ['interact']],
  ['Armoury', ['armoury']],
];

const $ = (id) => document.getElementById(id);

export class HowToPlay {
  constructor() {
    this.panel = $('panel-howto');
    this.keys = $('howto-keys');
    this.go = $('btn-howto-go');
    this.skip = $('btn-howto-skip');
    this.step = $('howto-step');
    this.returnTo = 'panel-menu';
    this.pending = null;

    this.go.addEventListener('click', () => this._finish());
    this.skip.addEventListener('click', () => this._finish());
    $('btn-howto-back').addEventListener('click', () => this._back());
  }

  get isOpen() { return !this.panel.classList.contains('hidden'); }

  /** Browse from the menu or pause; BACK and GOT IT return there. */
  open(returnTo = 'panel-menu') {
    this.pending = null;
    this._show(returnTo, false);
  }

  /**
   * Run `then` now if the player has seen this screen, otherwise show it
   * first and run `then` from its continue button.
   * @returns true when the action ran immediately
   */
  gate(then, returnTo = 'panel-menu') {
    if (!needsOnboarding()) { then(); return true; }
    this.pending = then;
    this._show(returnTo, true);
    return false;
  }

  _show(returnTo, firstRun) {
    this.returnTo = returnTo;
    this._renderKeys();
    this.go.textContent = firstRun ? "LET'S GO" : 'GOT IT';
    this.skip.hidden = !firstRun;
    this.step.textContent = firstRun ? 'BEFORE YOUR FIRST RUN' : '';
    $(returnTo)?.classList.add('hidden');
    this.panel.classList.remove('hidden');
  }

  _hide() {
    this.panel.classList.add('hidden');
  }

  _finish() {
    markOnboarded();
    const then = this.pending;
    this.pending = null;
    if (then) {
      // Put the screen we came from back first, so a run that fails to start
      // lands somewhere sensible; startGame hides it again on success.
      this._hide();
      $(this.returnTo)?.classList.remove('hidden');
      then();
    } else {
      this._back();
    }
  }

  _back() {
    // Backing out of the first-run screen cancels the run it was guarding,
    // but still counts as seen: nobody should have to dismiss it twice.
    if (this.pending) markOnboarded();
    this.pending = null;
    this._hide();
    $(this.returnTo)?.classList.remove('hidden');
    this.onClose?.(this.returnTo);
  }

  _renderKeys() {
    if (!this.keys) return;
    this.keys.textContent = '';
    for (const [label, actions] of KEY_ROWS) {
      const row = document.createElement('div');
      row.className = 'howto-key';
      const kbds = document.createElement('span');
      kbds.className = 'kbds';
      for (const a of actions) {
        const k = document.createElement('span');
        k.className = 'kbd';
        k.textContent = shortKey(actionLabel(a));
        kbds.appendChild(k);
      }
      const text = document.createElement('span');
      text.textContent = label;
      row.append(kbds, text);
      this.keys.appendChild(row);
    }
  }
}

/** Fit a key label into a key cap. */
function shortKey(label) {
  if (!label) return '—';
  const map = {
    'L SHIFT': 'SHIFT', 'R SHIFT': 'SHIFT',
    'LEFT CLICK': 'LMB', 'RIGHT CLICK': 'RMB', 'MIDDLE CLICK': 'MMB',
  };
  const up = String(label).toUpperCase();
  return map[up] ?? up;
}
