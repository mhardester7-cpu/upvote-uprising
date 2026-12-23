// SETTINGS screen: tabs for gameplay, graphics, audio, controls (rebinding)
// and accessibility. Every value lives in src/ui/gamesettings.js; this file
// only draws controls for them and writes through setSetting, which stores the
// value and broadcasts `uu:settings` for whoever applies it.
//
// Reachable from the main menu and from pause, and it returns to whichever one
// opened it.

import {
  ACTIONS, key, keyLabel, setBinding, resetBindings, onBindingsChanged,
  isReserved, actionFor, mouseCode,
} from '../engine/bindings.js';
import { SETTINGS, getSetting, setSetting, onSettingChange } from './gamesettings.js';

const $ = (id) => document.getElementById(id);

/** Tabs, in order, and what each one holds. */
export const SETTINGS_TABS = [
  { id: 'gameplay', label: 'GAMEPLAY' },
  { id: 'touch', label: 'TOUCH', touchOnly: true },
  { id: 'graphics', label: 'GRAPHICS' },
  { id: 'audio', label: 'AUDIO' },
  { id: 'controls', label: 'CONTROLS' },
  { id: 'accessibility', label: 'ACCESSIBILITY' },
];

/** The rows of each value tab. The controls tab is the rebinding list. */
const ROWS = {
  gameplay: [
    { key: 'uu.sensitivity', label: 'LOOK SENSITIVITY', hint: 'Mouse and touch aiming speed.', fmt: (v) => `${v.toFixed(2)}x` },
    { key: 'uu.fov', label: 'FIELD OF VIEW', hint: 'Wider shows more; narrower looks closer.', fmt: (v) => `${Math.round(v)}°` },
    { key: 'uu.hudScale', label: 'HUD SCALE', hint: 'Size of the in-game display.', fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'uu.showFps', label: 'SHOW FPS', hint: 'Frame-rate counter in the corner of the HUD.' },
  ],
  touch: [
    { key: 'uu.touch.aim', label: 'AIM BUTTON', hint: 'Tap to raise and lower the sights, or hold.', names: { tap: 'TAP', hold: 'HOLD' } },
    { key: 'uu.touch.adsSensitivity', label: 'AIMED SENSITIVITY', hint: 'Look speed while the sights are up.', fmt: (v) => `${v.toFixed(2)}x` },
    { key: 'uu.touch.assist', label: 'AIM ASSIST', hint: 'Slows your aim over zombies and helps you stay on them.' },
    { key: 'uu.touch.leftFire', label: 'LEFT FIRE BUTTON', hint: 'A second trigger for your left hand.' },
    { key: 'uu.touch.size', label: 'BUTTON SIZE', hint: 'Bigger or smaller on-screen buttons.', fmt: pct },
  ],
  graphics: [
    { key: 'uu.graphics', label: 'QUALITY PRESET', hint: 'Auto picks a preset for this device. Lower presets run faster on laptops and phones.',
      names: { auto: 'AUTO', low: 'LOW', medium: 'MEDIUM', high: 'HIGH', ultra: 'ULTRA' } },
  ],
  audio: [
    { key: 'uu.volume.master', label: 'MASTER VOLUME', hint: 'Everything.', fmt: pct },
    { key: 'uu.volume.music', label: 'MUSIC', hint: 'The soundtrack.', fmt: pct },
    { key: 'uu.volume.sfx', label: 'EFFECTS', hint: 'Weapons, zombies, the world.', fmt: pct },
  ],
  accessibility: [
    { key: 'uu.reducedMotion', label: 'REDUCED MOTION', hint: 'Less camera shake and fewer menu animations.' },
  ],
};

function pct(v) { return `${Math.round(v * 100)}%`; }

/**
 * Controls the game owns but does not let you move, listed anyway.
 *
 * A controls screen that shows only the rebindable half is a worse reference
 * than the hardcoded list it replaced -- a player looking for "how do I aim"
 * should find it here.
 */
const FIXED = [
  ['MOUSE', 'Look'],
  ['WHEEL', 'Cycle weapon'],
  ['ESC', 'Pause'],
];

export class Settings {
  /** @param onClose called with the panel id to return to. */
  constructor(onClose) {
    this.onClose = onClose;
    this.panel = $('panel-settings');
    this.list = $('binds');
    this.note = $('bind-note');
    this.returnTo = 'panel-menu';
    this.listening = null;        // action id currently awaiting a key

    this.tab = 'gameplay';
    this._buildTabs();
    this._buildRows();
    // Another screen (or another tab) changing a value repaints it here.
    onSettingChange((k, v) => this._paint(k, v));

    $('btn-binds-back').addEventListener('click', () => this.close());
    $('btn-binds-reset').addEventListener('click', () => {
      this._stopListening();
      resetBindings();
      this._say('Defaults restored.');
    });

    // Capture phase, and swallowed: while a row is armed the next key belongs to
    // the binding, not to the game. Without stopping propagation the same press
    // would also land in Input's key set and fire whatever it used to do.
    window.addEventListener('keydown', (e) => {
      if (!this.listening) return;
      e.preventDefault();
      e.stopPropagation();
      this._capture(e.code);
    }, true);

    // Mouse buttons are bindings too, so an armed row has to be able to catch
    // one. Capture phase and swallowed for the same reason as the keys: while a
    // row is armed the click belongs to the binding, and letting it through
    // would also fire the gun it is being bound to.
    window.addEventListener('mousedown', (e) => {
      if (!this.listening) return;
      e.preventDefault();
      e.stopPropagation();
      this._capture(mouseCode(e.button));
    }, true);
    // Otherwise a right-click bind pops the browser menu over the panel.
    window.addEventListener('contextmenu', (e) => {
      if (this.listening) e.preventDefault();
    });

    onBindingsChanged(() => this._build());
  }

  get isOpen() { return !this.panel.classList.contains('hidden'); }

  open(returnTo = 'panel-menu', tab = null) {
    this.returnTo = returnTo;
    this._say('');
    this._build();
    // Touch can be detected after this screen was built, so decide on opening.
    const touch = document.body.classList.contains('touch');
    for (const t of SETTINGS_TABS) {
      if (t.touchOnly) this.tabButtons.get(t.id)?.toggleAttribute('hidden', !touch);
    }
    if (tab) this.showTab(tab);
    for (const k of Object.keys(SETTINGS)) this._paint(k, getSetting(k));
    $(returnTo)?.classList.add('hidden');
    this.panel.classList.remove('hidden');
  }

  // ------------------------------------------------------------------ tabs

  showTab(id) {
    if (!SETTINGS_TABS.some((t) => t.id === id)) return;
    if (this.tab === 'controls' && id !== 'controls') this._stopListening();
    this.tab = id;
    for (const [tid, b] of this.tabButtons) {
      const on = tid === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      $(`pane-${tid}`)?.classList.toggle('on', on);
    }
  }

  _buildTabs() {
    const bar = $('settings-tabs');
    this.tabButtons = new Map();
    if (!bar) return;
    bar.textContent = '';
    for (const t of SETTINGS_TABS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tab';
      b.id = `tab-${t.id}`;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-controls', `pane-${t.id}`);
      b.textContent = t.label;
      b.addEventListener('click', () => this.showTab(t.id));
      // Arrow keys walk the tabs, as a tablist should.
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const tabs = SETTINGS_TABS.filter((x) => !this.tabButtons.get(x.id).hidden);
        const i = tabs.findIndex((x) => x.id === this.tab);
        const n = tabs.length;
        const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n].id;
        this.showTab(next);
        this.tabButtons.get(next)?.focus();
      });
      $(`pane-${t.id}`)?.setAttribute('aria-labelledby', b.id);
      bar.appendChild(b);
      this.tabButtons.set(t.id, b);
    }
    this.showTab(this.tab ?? 'gameplay');
  }

  // ---------------------------------------------------------- value rows

  _buildRows() {
    this.paints = new Map();
    for (const [tab, rows] of Object.entries(ROWS)) {
      const pane = $(`pane-${tab}`);
      if (!pane) continue;
      pane.textContent = '';
      for (const row of rows) pane.appendChild(this._row(row));
    }
  }

  _row(row) {
    const spec = SETTINGS[row.key];
    const el = document.createElement('div');
    el.className = 'set-row';
    const id = `set-${row.key.replace(/\W+/g, '-')}`;

    const label = document.createElement('label');
    label.className = 'set-label';
    label.htmlFor = id;
    const b = document.createElement('b');
    b.textContent = row.label;
    const small = document.createElement('small');
    small.textContent = row.hint ?? '';
    label.append(b, small);

    const ctl = document.createElement('div');
    ctl.className = 'set-ctl';

    if (spec.kind === 'number') {
      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'range';
      input.id = id;
      input.min = spec.min; input.max = spec.max; input.step = spec.step;
      const out = document.createElement('output');
      out.className = 'set-val';
      out.htmlFor = id;
      input.addEventListener('input', () => setSetting(row.key, input.value));
      ctl.append(input, out);
      this.paints.set(row.key, (v) => {
        input.value = v;
        const f = ((v - spec.min) / (spec.max - spec.min)) * 100;
        input.style.setProperty('--fill', `${f}%`);
        out.textContent = row.fmt ? row.fmt(v) : String(v);
        input.setAttribute('aria-valuetext', out.textContent);
      });
    } else if (spec.kind === 'switch') {
      const wrap = document.createElement('label');
      wrap.className = 'toggle';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = id;
      input.setAttribute('role', 'switch');
      const track = document.createElement('span');
      track.className = 'toggle-track';
      track.setAttribute('aria-hidden', 'true');
      wrap.append(input, track);
      input.addEventListener('change', () => setSetting(row.key, input.checked ? '1' : '0'));
      ctl.append(wrap);
      this.paints.set(row.key, (v) => { input.checked = v === '1'; });
    } else {
      const seg = document.createElement('div');
      seg.className = 'seg';
      seg.id = id;
      seg.setAttribute('role', 'radiogroup');
      seg.setAttribute('aria-label', row.label);
      const buttons = spec.values.map((value) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'radio');
        btn.dataset.value = value;
        btn.textContent = row.names?.[value] ?? value.toUpperCase();
        btn.addEventListener('click', () => setSetting(row.key, value));
        btn.addEventListener('keydown', (e) => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
          e.preventDefault();
          const i = spec.values.indexOf(getSetting(row.key));
          const n = spec.values.length;
          const next = spec.values[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n];
          setSetting(row.key, next);
          buttons[spec.values.indexOf(next)].focus();
        });
        seg.appendChild(btn);
        return btn;
      });
      label.htmlFor = '';
      ctl.append(seg);
      this.paints.set(row.key, (v) => {
        for (const btn of buttons) {
          const on = btn.dataset.value === v;
          btn.setAttribute('aria-checked', String(on));
          btn.tabIndex = on ? 0 : -1;
        }
      });
    }

    el.append(label, ctl);
    return el;
  }

  _paint(k, v) { this.paints?.get(k)?.(v); }

  close() {
    this._stopListening();
    this.panel.classList.add('hidden');
    $(this.returnTo)?.classList.remove('hidden');
    this.onClose?.(this.returnTo);
  }

  _say(text, warn = false) {
    this.note.textContent = text;
    this.note.classList.toggle('warn', warn && !!text);
  }

  // ------------------------------------------------------------- rebinding

  _startListening(action, btn) {
    this._stopListening();
    this.listening = action;
    this.listeningBtn = btn;
    btn.classList.add('listening');
    btn.textContent = 'PRESS ANY';
    this._say('Press a key or mouse button, or ESC to cancel.');
  }

  _stopListening() {
    if (this.listeningBtn) {
      this.listeningBtn.classList.remove('listening');
      this.listeningBtn = null;
    }
    this.listening = null;
  }

  _capture(code) {
    const action = this.listening;
    if (code === 'Escape') { this._stopListening(); this._build(); this._say('Cancelled.'); return; }
    if (isReserved(code)) {
      this._say(`${keyLabel(code)} is reserved by the browser — pick another.`, true);
      return;
    }
    const displaced = actionFor(code);
    const res = setBinding(action, code);
    this._stopListening();
    if (!res.ok) { this._build(); this._say('That key cannot be used.', true); return; }
    // _build() is driven by the change listener; only the message is left.
    if (displaced && displaced !== action) {
      const name = ACTIONS.find((a) => a.id === displaced)?.label ?? displaced;
      this._say(`${keyLabel(code)} taken from "${name}", which is now unbound.`, true);
    } else {
      this._say(`Bound to ${keyLabel(code)}.`);
    }
  }

  // ----------------------------------------------------------------- render

  _build() {
    this.list.textContent = '';
    let group = null;

    for (const a of ACTIONS) {
      if (a.group !== group) {
        group = a.group;
        const h = document.createElement('div');
        h.className = 'bind-group';
        h.textContent = group;
        this.list.appendChild(h);
      }

      const row = document.createElement('div');
      row.className = 'bind-row';

      const lbl = document.createElement('div');
      lbl.className = 'lbl';
      lbl.textContent = a.label;

      const code = key(a.id);
      const btn = document.createElement('button');
      btn.className = 'bind-key' + (code ? '' : ' unbound');
      btn.textContent = code ? keyLabel(code) : 'UNBOUND';
      btn.title = code || 'not bound';
      btn.addEventListener('click', () => this._startListening(a.id, btn));

      row.append(lbl, btn);
      this.list.appendChild(row);
    }

    const h = document.createElement('div');
    h.className = 'bind-group';
    h.textContent = 'FIXED';
    this.list.appendChild(h);
    for (const [label, desc] of FIXED) {
      const row = document.createElement('div');
      row.className = 'bind-row fixed';
      const lbl = document.createElement('div');
      lbl.className = 'lbl';
      lbl.textContent = desc;
      const btn = document.createElement('div');
      btn.className = 'bind-key';
      btn.textContent = label;
      row.append(lbl, btn);
      this.list.appendChild(row);
    }
  }
}
