// HUD. Everything here is DOM -- overlaying text on a canvas is more legible
// and far cheaper than drawing it in WebGL.
//
// Values are cached before writing so a 60fps loop does not thrash layout with
// identical assignments. The few things that genuinely move every frame (the
// streak meter, the reload bar, the revive ring, the damage arcs) are written as
// transforms, opacities or a single custom property, never as layout.

import { ctrl, pressWord } from '../engine/touch.js';
import { tierOf } from '../combat/weapons.js';
import { readPreference } from './preferences.js';

const $ = (id) => document.getElementById(id);

/** How many recent attackers can be drawn around the crosshair at once. */
const DAMAGE_ARCS = 4;
/** Seconds a directional arc stays on screen. */
const DAMAGE_ARC_LIFE = 1.1;
/** Health represented by one segment of the health bar. */
const HP_PER_SEGMENT = 25;

export const HUD_SCALE_MIN = 0.8;
export const HUD_SCALE_MAX = 1.25;

/** `uu.hudScale` as a number the stylesheet can use, clamped to the contract. */
export function clampHudScale(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(HUD_SCALE_MAX, Math.max(HUD_SCALE_MIN, n));
}

/**
 * Where a world-space direction sits around the crosshair, for the damage arcs.
 *
 * @param yaw    the player's yaw; looking down -Z at yaw 0, as Player does
 * @param dx,dz  world vector from the player toward the source
 * @returns radians: 0 dead ahead, +PI/2 to the right, PI behind
 */
export function hitBearing(yaw, dx, dz) {
  const fwd = -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
  const right = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
  return Math.atan2(right, fwd);
}

/**
 * Key labels reach innerHTML, and a rebind can put any character in one --
 * including the angle brackets sitting next to the bracket keys the late
 * weapon slots use by default.
 */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ------------------------------------------------------------ prompt parsing

/**
 * A token that names a control rather than a thing in the world: "E", "W/S",
 * "SPACE", "L SHIFT", "A/D OR MOUSE", "LEFT CLICK", "USE". Every word of a
 * control is short -- which is what separates "SPACE — LAND" from
 * "MYSTERY BOX — NEED 300 COINS" and "STARLING — APPROACH TO BOARD".
 */
function isControl(text) {
  const t = text.trim();
  if (!t || t.length > 16) return false;
  return t.split(/\s+/).every((w) => w.length <= 6 && !/[a-z]/.test(w));
}

/**
 * Split one prompt line into what the player presses and what it does.
 *
 * The prompt strings are the game's own copy -- several of them are quoted
 * word for word in COMMUNITY_CHANGES.md -- so they are parsed here, not
 * rewritten at their sources. Every part keeps its original text, and joining
 * the parts' text gives back the original string exactly.
 *
 * @returns {Array<{type:'key'|'text'|'sep', text:string, gap?:boolean}>}
 */
export function parsePrompt(text) {
  if (!text) return [];
  // "PRESS E — LABEL" / "TAP USE — LABEL": the common case.
  const press = /^(PRESS|TAP)\s+(.+?)\s+—\s+(.+)$/.exec(text);
  if (press && isControl(press[2])) {
    const keyAt = text.indexOf(press[2], press[1].length);
    const labelAt = text.length - press[3].length;
    return [
      { type: 'sep', text: text.slice(0, keyAt) },
      { type: 'key', text: press[2] },
      { type: 'sep', text: text.slice(keyAt + press[2].length, labelAt) },
      { type: 'text', text: press[3] },
    ];
  }
  // Control hints with several pairs: "W — LAUNCH   |   E — EXIT SHIP",
  // "W / S — CLIMB · SPACE — JUMP OFF". Split on the separators, then accept
  // the split only if every piece is a "KEY — ACTION" pair.
  const pieces = text.split(/(\s+\|\s+|\s{3,}|\s·\s(?=[^·]{1,16}\s—\s))/);
  const parts = [];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (i % 2 === 1) { parts.push({ type: 'sep', text: piece, gap: true }); continue; }
    const pair = /^(.+?)(\s+—\s+)(.+)$/.exec(piece);
    if (!pair || !isControl(pair[1])) return [{ type: 'text', text }];
    parts.push({ type: 'key', text: pair[1] }, { type: 'sep', text: pair[2] },
      { type: 'text', text: pair[3] });
  }
  return parts;
}

/**
 * Coins in a label: "(950)" is a price, "NEED 300 COINS" a shortfall and
 * "FREE" a door that costs nothing. Returned as runs so the label can be drawn
 * with those words highlighted without changing a character of it.
 *
 * @returns {Array<{text:string, kind?:'price'|'need'|'free', amount?:number}>}
 */
export function priceRuns(label) {
  const runs = [];
  const re = /\((\d[\d,]*)\)|NEED \d[\d,]* (?:MORE )?COINS|\bFREE\b/g;
  let last = 0;
  let m;
  while ((m = re.exec(label))) {
    if (m.index > last) runs.push({ text: label.slice(last, m.index) });
    const kind = m[1] ? 'price' : m[0] === 'FREE' ? 'free' : 'need';
    runs.push({ text: m[0], kind, amount: m[1] ? Number(m[1].replace(/,/g, '')) : 0 });
    last = m.index + m[0].length;
  }
  if (last < label.length) runs.push({ text: label.slice(last) });
  return runs;
}

/** What kind of moment an announcement is, so it can be staged to match. */
export function announceKind(text) {
  if (/^WAVE \d+ CLEAR/.test(text)) return 'clear';
  if (/^WAVE \d+\s+—\s+/.test(text)) return 'boss';
  if (/^WAVE \d+$/.test(text)) return 'wave';
  if (/ DOWN$/.test(text)) return 'clear';
  if (/YOU DIED|DOWNED|THE SNAIL CAUGHT YOU/.test(text)) return 'bad';
  return '';
}

function reducedMotionPreferred() {
  if (readPreference('uu.reducedMotion', '0') === '1') return true;
  try { return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true; }
  catch { return false; }
}

export class HUD {
  constructor() {
    this.el = {
      root: $('hud'),
      hpNum: $('hp-num'),
      hpMax: $('hp-max'),
      hpFill: $('hp-fill'),
      hpChip: $('hp-chip'),
      hpSegs: $('hp-segs'),
      vitals: $('vitals'),
      healfx: $('healfx'),
      ammoNum: $('ammo-num'),
      ammoName: $('ammo-name'),
      ammoBox: $('ammo-box'),
      reloadHint: $('reload-hint'),
      reloadBar: $('reload-bar'),
      reloadFill: $('reload-fill'),
      weapons: $('weapons'),
      crosshair: $('crosshair'),
      hitmarker: $('hitmarker'),
      dmgdir: $('dmgdir'),
      damage: $('damage'),
      lowhp: $('lowhp'),
      score: $('score-num'),
      coins: $('coin-num'),
      coinPop: $('coin-pop'),
      scorePop: $('score-pop'),
      bossbar: $('bossbar'),
      bossName: $('boss-name'),
      bossTag: $('boss-tag'),
      bossPct: $('boss-pct'),
      bossFill: $('boss-fill'),
      bossChip: $('boss-chip'),
      waveCard: $('wave-card'),
      waveNum: $('wave-num'),
      waveSub: $('wave-sub'),
      waveProg: $('wave-prog-fill'),
      feed: $('feed'),
      announce: $('announce'),
      trackers: $('trackers'),
      scope: $('scope'),
      bsight: $('bsight'),
      holo: $('holo'),
      reddot: $('reddot'),
      laserdot: $('laserdot'),
      thermal: $('thermal'),
      gems: $('gems'),
      snapHint: $('snap-hint'),
      chestmarks: $('chestmarks'),
      downmarks: $('downmarks'),
      revive: $('revive'),
      rvTitle: $('rv-title'),
      rvSub: $('rv-sub'),
      rvFill: $('rv-fill'),
      roomtag: $('roomtag'),
      roomtagCode: $('roomtag-code'),
      roomtagPlayers: $('roomtag-players'),
      team: $('team'),
      ffa: $('ffa'),
      ffaRows: $('ffa-rows'),
      ffaTarget: $('ffa-target'),
      prompt: $('prompt'),
      effects: $('effects'),
      waypoint: $('waypoint'),
      wpArrow: $('wp-arrow'),
      wpLabel: $('wp-label'),
      streak: $('streak'),
      streakCount: $('streak-count'),
      streakName: $('streak-name'),
      streakFill: $('streak-fill'),
      streakBuffs: $('streak-buffs'),
      travel: $('travelhud'),
      fps: $('fps'),
    };
    this.trackerEls = [];
    this.chestEls = [];
    this.downEls = [];
    this.fxEls = [];
    this.teamEls = [];

    this._cache = {};
    this.hitmarkerTimer = 0;
    this.damageTimer = 0;
    this.announceTimer = 0;
    this.healTimer = 0;
    this.feedItems = [];
    this._lastHp = null;
    this._lastCoins = null;
    this._lastScore = null;
    this._breakMax = 0;
    this._coinsNow = 0;
    this._promptPriced = false;
    this._fps = { frames: 0, time: 0, on: false };
    this._reloadProgress = -1;

    this._buildDamageArcs();
    this._applySettings();
    this._listenForSettings();
  }

  show() { this.el.root.classList.remove('hidden'); }
  hide() { this.el.root.classList.add('hidden'); }

  _set(key, value, apply) {
    if (this._cache[key] === value) return;
    this._cache[key] = value;
    apply(value);
  }

  // ---------------------------------------------------------------- settings

  /** Read the HUD-owned settings once at start-up. */
  _applySettings() {
    this.setHudScale(readPreference('uu.hudScale', '1'));
    this.setShowFps(readPreference('uu.showFps', '0') === '1');
    this.setReducedMotion(reducedMotionPreferred());
  }

  /** Follow the settings screen live, through the shared `uu:settings` event. */
  _listenForSettings() {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    window.addEventListener('uu:settings', (event) => {
      const { key, value } = event?.detail ?? {};
      if (key === 'uu.hudScale') this.setHudScale(value);
      else if (key === 'uu.showFps') this.setShowFps(String(value) === '1' || value === true);
      else if (key === 'uu.reducedMotion') {
        this.setReducedMotion(String(value) === '1' || value === true || reducedMotionPreferred());
      }
    });
  }

  /** Scale every HUD cluster (not the crosshair or world markers). */
  setHudScale(value) {
    const scale = clampHudScale(value);
    this.hudScale = scale;
    // Set on :root: the stylesheet reads it from every HUD cluster.
    document.documentElement?.style?.setProperty('--hud-scale', String(scale));
  }

  setShowFps(on) {
    this._fps.on = !!on;
    this._fps.frames = 0;
    this._fps.time = 0;
    this.el.fps?.classList.toggle('hidden', !on);
  }

  setReducedMotion(on) {
    this.reducedMotion = !!on;
    document.documentElement?.classList?.toggle('hud-rm', !!on);
  }

  // ----------------------------------------------------------------- weapons

  /**
   * The carried weapons, each against the key that draws it.
   *
   * The label is the bound key rather than the slot number: past slot 10 the
   * two stop matching, and a list that says "13" next to a gun you draw with
   * "[" is worse than no hint at all.
   */
  buildWeaponList(weapons, activeIndex) {
    const labels = weapons.map((w) => ctrl('slot' + w.slot));
    const key = weapons.map((w) => w.def.id).join(',') + '|' + activeIndex
      + '|' + labels.join(',');
    this._set('weplist', key, () => {
      this.el.weapons.innerHTML = weapons.map((w, i) => {
        const tier = tierOf(w.def).id;
        return `<div class="wep tier-${tier}${i === activeIndex ? ' active' : ''}" data-slot="${w.slot}">` +
          `<span class="slot">${escapeHtml(labels[i])}</span>` +
          `<span class="wn">${escapeHtml(w.def.name)}</span></div>`;
      }).join('');
    });
  }

  // ------------------------------------------------------------------ vitals

  setHealth(hp, max) {
    const rounded = Math.max(0, Math.ceil(hp));
    const prev = this._lastHp;
    this._lastHp = hp;
    // A heal worth noticing: a nugget, a medkit, a wave-clear top-up. Regen
    // ticks are a fraction of a point a frame and stay quiet.
    if (prev !== null && hp - prev >= 4) this._healFlash();

    this._set('hp', rounded, (v) => { this.el.hpNum.textContent = v; });
    this._set('hpmax', max, (v) => {
      if (this.el.hpMax) this.el.hpMax.textContent = `/ ${Math.round(v)}`;
      // One segment per 25 health, so bought vitality is visible as more bar.
      this.el.hpSegs?.style.setProperty('--segs', String(Math.max(1, Math.round(v / HP_PER_SEGMENT))));
    });
    const pct = Math.max(0, Math.min(1, hp / max));
    this._set('hpfill', Math.round(pct * 200) / 2, (v) => {
      const prevFill = this._hpFillShown;
      this._hpFillShown = v;
      this.el.hpFill.style.transform = `scaleX(${v / 100})`;
      if (this.el.hpChip) {
        // The chip trail: on damage it holds where health was, then drains to
        // meet it; on a heal it jumps straight to the new value.
        this.el.hpChip.classList.toggle('instant', prevFill === undefined || v >= prevFill);
        this.el.hpChip.style.transform = `scaleX(${v / 100})`;
      }
      const state = v > 60 ? 'ok' : v > 30 ? 'mid' : 'low';
      this._set('hpstate', state, (s) => {
        this.el.vitals?.setAttribute('data-hp', s);
      });
    });
    const low = pct < 0.35 ? (0.35 - pct) / 0.35 * 0.9 : 0;
    this._set('lowhp', Math.round(low * 50) / 50, (v) => {
      this.el.lowhp.style.opacity = String(v);
      this.el.lowhp.classList.toggle('on', v > 0);
    });
  }

  _healFlash() {
    this.healTimer = 0.55;
    if (this.el.healfx) this.el.healfx.style.opacity = '1';
    this.el.vitals?.classList.add('healed');
  }

  /**
   * @param reloadProgress 0..1 while a reload is running
   */
  setAmmo(weapon, reloading, reloadProgress = 0) {
    const def = weapon.def;
    const tier = tierOf(def);
    this._set('ammoname', `${def.name}|${tier.id}`, () => {
      this.el.ammoName.textContent = def.name;
      // Every weapon is named in its rarity's colour, not just the top rung --
      // which is what makes the tier readable while you are holding the gun.
      this.el.ammoName.className = `tier-${tier.id}`;
    });

    // Melee has no magazine, so it shows a swing glyph instead of 1 / 0, which
    // would read as "almost out of pickaxe".
    const key = def.noAmmo ? 'melee' : `${weapon.ammo}/${weapon.reserve}`;
    this._set('ammo', key, () => {
      this.el.ammoNum.innerHTML = def.noAmmo
        ? '<small>MELEE</small>'
        : `${weapon.ammo}<small> / ${weapon.reserve}</small>`;
      this.el.ammoNum.classList.toggle('empty', !def.noAmmo && weapon.ammo === 0);
    });

    let hint = '';
    let blink = false;
    let state = '';
    if (def.noAmmo) hint = '';
    else if (reloading) { hint = 'RELOADING'; state = 'reloading'; }
    else if (weapon.ammo === 0 && weapon.reserve === 0) { hint = 'NO AMMO'; state = 'out'; }
    else if (weapon.ammo === 0) { hint = `${pressWord()} ${ctrl('reload')}`; blink = true; state = 'empty'; }
    else if (weapon.ammo <= weapon.magSize * 0.25) { hint = 'LOW AMMO'; blink = true; state = 'low'; }
    this._set('hint', hint + blink, () => {
      this.el.reloadHint.textContent = hint;
      this.el.reloadHint.classList.toggle('blink', blink);
    });
    this._set('ammostate', state, (s) => {
      this.el.ammoBox?.setAttribute('data-state', s);
    });

    // The reload bar fills every frame while a reload runs; one transform.
    const p = reloading ? Math.round(Math.max(0, Math.min(1, reloadProgress)) * 100) / 100 : -1;
    if (p !== this._reloadProgress && this.el.reloadFill) {
      const was = this._reloadProgress;
      this._reloadProgress = p;
      this.el.reloadFill.style.transform = `scaleX(${Math.max(0, p)})`;
      if ((was >= 0) !== (p >= 0)) this.el.reloadBar?.classList.toggle('on', p >= 0);
    }
  }

  /**
   * Open the crosshair to match the current cone.
   * Converts the spread half-angle into screen pixels using the projection,
   * so what you see is literally where bullets can go.
   */
  setSpread(halfAngle, fovRad, viewportHeight) {
    const px = Math.tan(halfAngle) / Math.tan(fovRad / 2) * (viewportHeight / 2);
    const gap = Math.max(3, Math.min(90, px));
    this._set('gap', Math.round(gap), (v) => {
      this.el.crosshair.style.setProperty('--gap', v + 'px');
      // A wide cone also reads as a softer, fainter cross, so "the gun is not
      // accurate right now" registers even without measuring the gap.
      this._set('chwide', v > 26, (w) => this.el.crosshair.classList.toggle('wide', w));
    });
  }

  /**
   * Show a pointer per remaining enemy so the last stragglers of a wave can
   * actually be found. On-screen enemies get a chevron above them; off-screen
   * ones get an arrow pinned to the edge of the view, rotated to point at them.
   *
   * @param marks [{x, y, angle, dist, edge}] in screen pixels
   */
  setTrackers(marks) {
    // Grow the element pool on demand; never shrink it, just hide the extras.
    while (this.trackerEls.length < marks.length) {
      const el = document.createElement('div');
      el.className = 'trk';
      el.innerHTML = '<div class="arrow"></div><div class="dist"></div>';
      this.el.trackers.appendChild(el);
      this.trackerEls.push(el);
    }
    for (let i = 0; i < this.trackerEls.length; i++) {
      const el = this.trackerEls[i];
      const m = marks[i];
      if (!m) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.className = 'trk ' + (m.edge ? 'edge' : 'onscreen');
      el.style.transform = `translate(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px) rotate(${m.angle.toFixed(3)}rad)`;
      if (!m.edge) {
        const dist = el.querySelector('.dist');
        dist.textContent = `${Math.round(m.dist)}m`;
        // Counter-rotate the label out of the parent's rotation. The whole marker
        // spins so the arrow can point at the target, and an on-screen chevron
        // points *down* -- a half turn -- which was rendering every distance the
        // player could actually see upside down.
        dist.style.transform = `translateX(-50%) rotate(${(-m.angle).toFixed(3)}rad)`;
      }
    }
  }

  /**
   * Drive the sight overlays from the aim-down-sights ramp (0..1).
   *
   * Exactly one overlay is ever lit; the rest are held at zero rather than
   * hidden, so switching weapons mid-aim cross-fades instead of popping.
   *
   * @param sight 'iron' | 'scope' | 'bazooka' | 'holo' | 'reddot' | 'laser'
   *   | 'thermal' -- which overlay this weapon's optic uses
   * @param variant optional overlay skin, e.g. the laser rifle's cyan holo
   */
  setAds(t, sight, variant = '') {
    this._set('ads', `${sight}|${variant}|${Math.round(t * 20)}`, () => {
      const lit = {
        scope: this.el.scope,
        bazooka: this.el.bsight,
        thermal: this.el.thermal,
      };
      for (const [kind, el] of Object.entries(lit)) {
        if (!el) continue;
        const on = sight === kind ? t : 0;
        el.style.opacity = String(on);
        // Stop painting entirely at zero. opacity:0 still composites, and the
        // thermal carries a full-screen backdrop-filter -- a real per-frame GPU
        // cost that would otherwise be paid on every frame of every weapon that
        // is not the railgun. visibility flips only at the ends of the ramp, so
        // the cross-fade is untouched.
        el.style.visibility = on > 0 ? 'visible' : 'hidden';
      }
      // Some optics come in more than one colour -- the laser rifle runs a cyan
      // holo where the SMG runs green.
      if (this.el.holo) this.el.holo.classList.toggle('cyan', variant === 'cyan');

      // ADS uses the weapon model's real sight picture, or a true scoped HUD
      // view for magnified optics. The normal hip-fire crosshair must not stay
      // painted over either one.
      this.el.crosshair.style.opacity = String(Math.max(0, 1 - t * 2.2));
    });
  }

  /**
   * The free-for-all scoreboard, sorted by kills.
   *
   * @param rows [{name, kills, alive, respawn, me}] -- already resolved by the
   *   caller, because the HUD has no business knowing what a session is
   * @param target kills needed to win, or 0 to hide the board entirely
   */
  setFFA(rows, target) {
    const on = target > 0;
    this._set('ffaon', on, () => this.el.ffa.classList.toggle('hidden', !on));
    if (!on) return;

    this._set('ffatarget', target, (v) => { this.el.ffaTarget.textContent = v; });
    const sorted = rows.slice().sort((a, b) => b.kills - a.kills);
    // A dead player's row counts them back in, so you know how long you have
    // before they are a problem again.
    const key = sorted.map((r) =>
      `${r.name}:${r.kills}:${r.alive ? 1 : 0}:${Math.ceil(r.respawn || 0)}`).join('|');
    this._set('ffarows', key, () => {
      this.el.ffaRows.textContent = '';
      for (const r of sorted) {
        const div = document.createElement('div');
        div.className = 'ffa-row' + (r.me ? ' me' : '') + (r.alive ? '' : ' dead');
        const name = document.createElement('span');
        name.textContent = r.alive ? r.name : `${r.name} (${Math.ceil(r.respawn || 0)}s)`;
        const kills = document.createElement('span');
        kills.className = 'k';
        kills.textContent = r.kills;
        div.append(name, kills);
        this.el.ffaRows.appendChild(div);
      }
    });
  }

  /**
   * The co-op squad panel: everyone else in the room.
   *
   * @param rows [{name, health, maxHealth, alive, down, bleed}] -- empty in
   *   solo and free-for-all, which hides the panel
   */
  setTeam(rows) {
    const team = this.el.team;
    if (!team) return;
    const on = rows.length > 0;
    this._set('teamon', on, (v) => team.classList.toggle('hidden', !v));
    if (!on) return;

    while (this.teamEls.length < rows.length) {
      const el = document.createElement('div');
      el.className = 'mate';
      el.innerHTML = '<div class="mate-top"><span class="mate-name"></span>' +
        '<span class="mate-state"></span></div>' +
        '<div class="mate-bar"><div class="mate-fill"></div></div>';
      team.appendChild(el);
      this.teamEls.push({
        el,
        name: el.querySelector('.mate-name'),
        state: el.querySelector('.mate-state'),
        fill: el.querySelector('.mate-fill'),
        key: null,
      });
    }
    for (let i = 0; i < this.teamEls.length; i++) {
      const node = this.teamEls[i];
      const r = rows[i];
      if (!r) {
        if (node.key !== '') { node.el.style.display = 'none'; node.key = ''; }
        continue;
      }
      const max = r.maxHealth || 100;
      const hp = Math.max(0, Math.min(1, (r.health ?? max) / max));
      const status = !r.alive ? 'dead' : r.down ? 'down' : hp < 0.35 ? 'low' : 'ok';
      const stateText = status === 'dead' ? 'OUT'
        : status === 'down' ? `DOWN ${Math.max(0, Math.ceil(r.bleed || 0))}s` : '';
      const key = `${r.name}|${Math.round(hp * 50)}|${status}|${stateText}`;
      if (key === node.key) continue;
      node.key = key;
      node.el.style.display = '';
      node.el.className = `mate ${status}`;
      node.name.textContent = r.name;
      node.state.textContent = stateText;
      node.fill.style.transform = `scaleX(${status === 'down' || status === 'dead' ? 0 : hp})`;
    }
  }

  /** Kill streak counter, decay meter and the buffs it is currently granting. */
  setStreak(streak) {
    const on = streak.count > 0;
    this._set('streakon', on + '|' + streak.frozen, () => {
      this.el.streak.classList.toggle('on', on);
      this.el.streak.classList.toggle('frozen', streak.frozen);
    });
    if (!on) return;

    const tier = streak.tier;
    this._set('streakn', streak.count + '|' + tier.name, () => {
      this.el.streakCount.textContent = 'x' + streak.count;
      this.el.streakName.textContent = streak.frozen ? `${tier.name} — HELD`.trim() : tier.name;
      this.el.streak.style.setProperty('--sc', tier.color);
      this._bump(this.el.streakCount);

      const parts = [];
      if (tier.damage > 1) parts.push(`DMG +${Math.round((tier.damage - 1) * 100)}%`);
      if (tier.fireRate > 1) parts.push(`ROF +${Math.round((tier.fireRate - 1) * 100)}%`);
      if (tier.speed > 1) parts.push(`SPD +${Math.round((tier.speed - 1) * 100)}%`);
      this.el.streakBuffs.innerHTML = parts.map((p) => `<span>${p}</span>`).join('');
    });

    // The meter animates every frame, so it bypasses the cache -- but it is a
    // transform, which never touches layout.
    this.el.streakFill.style.transform =
      `scaleX(${Math.max(0, Math.min(1, streak.fraction)).toFixed(3)})`;
  }

  /** Build the five gem slots once, in stone order. */
  buildGems(stoneDefs) {
    this.el.gems.innerHTML = stoneDefs.map((s) =>
      `<div class="gem" data-id="${s.id}" style="--c:#${s.color.toString(16).padStart(6, '0')}"></div>`
    ).join('');
  }

  /**
   * @param collected Set of collected stone ids
   * @param state 'armed' (usable now), 'ready' (all five, but not hurt enough)
   *              or '' (still collecting)
   */
  setGauntlet(collected, state) {
    this._set('gems', [...collected].sort().join(','), () => {
      for (const el of this.el.gems.children) {
        el.classList.toggle('on', collected.has(el.dataset.id));
      }
      this.el.gems.parentElement?.classList.toggle('some', collected.size > 0);
    });

    const text = state === 'armed' ? `${pressWord()} ${ctrl('snap')} TO SNAP`
      : state === 'ready' ? 'GAUNTLET READY — BELOW 50% HP'
      : collected.size > 0 ? `INFINITY STONES ${collected.size}/5` : '';
    this._set('snaphint', text, () => {
      this.el.snapHint.textContent = text;
      this.el.snapHint.classList.toggle('ready', state === 'armed');
    });
  }

  /**
   * Diamonds over the nearest unopened chests.
   *
   * Without these a chest is effectively invisible: the arena is 160 blocks
   * across, fog closes in at 85, and there are only a handful of them.
   *
   * @param marks [{x, y, dist}] in screen pixels
   */
  setChestMarks(marks) {
    while (this.chestEls.length < marks.length) {
      const el = document.createElement('div');
      el.className = 'cmk';
      el.innerHTML = '<div class="box"></div><div class="d"></div>';
      this.el.chestmarks.appendChild(el);
      this.chestEls.push({ el, dist: el.querySelector('.d') });
    }
    for (let i = 0; i < this.chestEls.length; i++) {
      const node = this.chestEls[i];
      const m = marks[i];
      if (!m) { node.el.style.display = 'none'; continue; }
      node.el.style.display = 'block';
      node.el.style.transform = `translate(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px)`;
      node.dist.textContent = `${Math.round(m.dist)}m`;
    }
  }

  /**
   * The co-op room code, parked under the wave counter for the whole session.
   *
   * @param code    room code, or null/'' in single player
   * @param players how many are in the room
   */
  setRoom(code, players = 1) {
    this._set('room', `${code ?? ''}|${players}`, () => {
      const on = !!code;
      this.el.roomtag.classList.toggle('on', on);
      // Co-op shares one coin pot; the HUD says so wherever coins are shown.
      this.el.root.classList.toggle('coop', on);
      document.getElementById('shop')?.classList?.toggle('coop', on);
      if (!on) return;
      this.el.roomtagCode.textContent = `ROOM ${code}`;
      this.el.roomtagPlayers.textContent =
        players > 1 ? `${players} PLAYERS` : 'WAITING FOR A FRIEND';
    });
  }

  /**
   * Markers over teammates who are bleeding out.
   *
   * @param marks [{x, y, angle, dist, edge, name, secs}] in screen pixels
   */
  setDownMarks(marks) {
    while (this.downEls.length < marks.length) {
      const el = document.createElement('div');
      el.className = 'dmk';
      el.innerHTML = '<div class="ico"></div><div class="txt"></div>';
      this.el.downmarks.appendChild(el);
      this.downEls.push({ el, txt: el.querySelector('.txt') });
    }
    for (let i = 0; i < this.downEls.length; i++) {
      const node = this.downEls[i];
      const m = marks[i];
      if (!m) { node.el.style.display = 'none'; continue; }
      node.el.style.display = 'block';
      node.el.style.transform = `translate(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px)`;
      node.txt.textContent = `${m.name} DOWN · ${Math.round(m.dist)}m`;
    }
  }

  /**
   * The revive banner: your own bleed-out clock, or the pick-up you are
   * currently performing.
   *
   * @param info {title, sub, progress 0..1, bleed} or null to hide
   */
  setRevive(info) {
    this._set('reviveon', !!info, (on) => {
      this.el.revive.classList.toggle('on', on);
    });
    if (!info) return;
    this._set('revivetxt', `${info.title}|${info.sub}|${!!info.bleed}`, () => {
      this.el.rvTitle.textContent = info.title;
      this.el.rvSub.textContent = info.sub;
      this.el.revive.classList.toggle('bleed', !!info.bleed);
    });
    // The ring moves every frame; quantised so most frames write nothing.
    const p = Math.round(Math.max(0, Math.min(1, info.progress)) * 200) / 200;
    this._set('revivep', p, (v) => {
      this.el.revive.style.setProperty('--p', String(v));
      this.el.rvFill.style.transform = `scaleX(${v})`;
    });
  }

  /**
   * Contextual prompt under the crosshair, drawn as key-cap chips plus the
   * label. Empty string hides it. The label text is never altered: the parts
   * are laid out from the original string, and the visually hidden "PRESS " /
   * " — " separators keep the element's text identical to it.
   */
  setPrompt(text) {
    this._set('prompt', text, (v) => {
      const el = this.el.prompt;
      el.textContent = '';
      el.classList.toggle('on', v !== '');
      if (!v) { this._promptPriced = false; return; }
      const parts = parsePrompt(v);
      let priced = false;
      for (const part of parts) {
        if (part.type === 'key') {
          const kbd = document.createElement('kbd');
          kbd.className = 'kc' + (part.text.length > 2 ? ' wide' : '');
          kbd.textContent = part.text;
          el.appendChild(kbd);
        } else if (part.type === 'sep') {
          const s = document.createElement('span');
          s.className = part.gap ? 'pgap' : 'sr';
          s.textContent = part.text;
          el.appendChild(s);
        } else {
          const label = document.createElement('span');
          label.className = 'pl';
          for (const run of priceRuns(part.text)) {
            if (!run.kind) { label.append(run.text); continue; }
            const span = document.createElement('span');
            span.className = `pp ${run.kind}`;
            if (run.kind === 'price') {
              priced = true;
              span.dataset.amount = String(run.amount);
              span.classList.toggle('short', run.amount > this._coinsNow);
            }
            span.textContent = run.text;
            label.appendChild(span);
          }
          el.appendChild(label);
        }
      }
      el.classList.toggle('keyed', parts.some((p) => p.type === 'key'));
      el.classList.toggle('rolling', /^—.*—$/.test(v));
      el.classList.toggle('warn', /^CLICK TO RESUME/.test(v));
      this._promptPriced = priced;
    });
  }

  /** Re-check a prompt's price against the pot when the pot moves. */
  _refreshPromptPrice() {
    if (!this._promptPriced) return;
    for (const span of this.el.prompt.querySelectorAll('.pp.price')) {
      span.classList.toggle('short', Number(span.dataset.amount) > this._coinsNow);
    }
  }

  /**
   * Active potion perks with their countdowns.
   *
   * The list is rebuilt only when the set of perks changes; the timers and
   * meters are written every frame, which is cheap because they touch two
   * cached nodes each rather than re-querying the DOM.
   *
   * @param list [{def, time}] soonest to expire first
   */
  setEffects(all) {
    // Capped so a lucky run of chests cannot grow the column into the weapon
    // list. The soonest to expire are the ones worth watching anyway.
    const list = all.slice(0, 5);
    const key = list.map((e) => e.def.id).join(',');
    this._set('fx', key, () => {
      this.el.effects.innerHTML = list.map((e) => {
        const c = '#' + e.def.color.toString(16).padStart(6, '0');
        return `<div class="fx" style="--c:${c}">` +
          `<div class="fx-top"><span class="fx-name">${escapeHtml(e.def.name)}</span>` +
          `<span class="fx-time"></span></div>` +
          `<div class="fx-blurb">${escapeHtml(e.def.blurb ?? '')}</div>` +
          `<div class="fx-bar"><div class="fx-fill"></div></div></div>`;
      }).join('');
      this.fxEls = [...this.el.effects.children].map((el) => ({
        el,
        time: el.querySelector('.fx-time'),
        fill: el.querySelector('.fx-fill'),
        lastSecs: -1,
        lastExp: null,
      }));
    });

    for (let i = 0; i < this.fxEls.length; i++) {
      const node = this.fxEls[i];
      const e = list[i];
      if (!e) continue;
      const secs = Math.ceil(e.time);
      if (secs !== node.lastSecs) { node.lastSecs = secs; node.time.textContent = secs + 'S'; }
      node.fill.style.transform =
        `scaleX(${Math.max(0, Math.min(1, e.time / e.def.duration)).toFixed(3)})`;
      // Flash the last few seconds, so a perk about to drop is not a surprise
      // mid-fight.
      const expiring = e.time < 4;
      if (expiring !== node.lastExp) { node.lastExp = expiring; node.el.classList.toggle('expiring', expiring); }
    }
  }

  /**
   * Marker pointing at whatever a treasure map revealed. Same projection maths
   * as the enemy trackers, but it persists until the stone is collected.
   *
   * @param mark {x, y, angle, dist, edge, color, label} or null to clear
   */
  setWaypoint(mark) {
    if (!mark) {
      this._set('wpon', false, () => { this.el.waypoint.style.display = 'none'; });
      return;
    }
    this._set('wpon', true, () => { this.el.waypoint.style.display = 'block'; });
    this._set('wpcolor', mark.color, (v) => {
      this.el.waypoint.style.setProperty('--c', v);
    });
    this._set('wpedge', !!mark.edge, (v) => this.el.waypoint.classList.toggle('edge', v));
    this.el.waypoint.style.transform =
      `translate(${mark.x.toFixed(1)}px, ${mark.y.toFixed(1)}px)`;
    this.el.wpArrow.style.transform = `rotate(${mark.angle.toFixed(3)}rad)`;
    this._set('wplabel', `${mark.label}  ${Math.round(mark.dist)}m`, (v) => {
      this.el.wpLabel.textContent = v;
    });
  }

  // --------------------------------------------------------- combat feedback

  /**
   * @param kill     the hit finished something -- red, bigger, with a burst
   * @param headshot the hit landed on a head -- gold rather than white
   */
  hitmarker(kill, headshot = false) {
    this.hitmarkerTimer = kill ? 0.36 : 0.16;
    const hm = this.el.hitmarker;
    hm.classList.toggle('kill', !!kill);
    hm.classList.toggle('head', !!headshot);
    hm.style.opacity = '1';
    if (kill) this._replay(hm, 'killpop');
    else hm.classList.remove('killpop');
  }

  damageFlash(amount) {
    this.damageTimer = 0.45;
    this.el.damage.style.opacity = String(Math.min(0.95, 0.28 + amount / 55));
  }

  _buildDamageArcs() {
    this.dmgArcs = [];
    const root = this.el.dmgdir;
    if (!root) return;
    for (let i = 0; i < DAMAGE_ARCS; i++) {
      const el = document.createElement('i');
      el.className = 'dd';
      el.style.opacity = '0';
      root.appendChild(el);
      this.dmgArcs.push({ el, life: 0, strength: 1, angle: 0 });
    }
  }

  /**
   * Point an arc around the crosshair at whoever just hurt us.
   *
   * @param angle  radians, 0 = straight ahead, positive = clockwise (right)
   * @param amount damage taken, which sets how bold the arc is
   */
  damageDirection(angle, amount = 10) {
    if (!this.dmgArcs?.length || !Number.isFinite(angle)) return;
    // Reuse an arc already pointing roughly the same way, so a zombie chewing
    // on you does not stack four arcs on one spot.
    let slot = this.dmgArcs.find((a) => a.life > 0 && Math.abs(
      Math.atan2(Math.sin(a.angle - angle), Math.cos(a.angle - angle))) < 0.35);
    if (!slot) {
      slot = this.dmgArcs.reduce((best, a) => (a.life < best.life ? a : best), this.dmgArcs[0]);
    }
    slot.angle = angle;
    slot.life = DAMAGE_ARC_LIFE;
    slot.strength = Math.min(1, 0.55 + amount / 40);
    slot.el.style.transform = `rotate(${angle.toFixed(3)}rad)`;
    slot.el.style.opacity = slot.strength.toFixed(2);
  }

  // ----------------------------------------------------------------- economy

  setScore(n) {
    const prev = this._lastScore;
    this._set('score', n, (v) => {
      this.el.score.textContent = v;
      if (prev !== null && v > prev) this._pop(this.el.scorePop, `+${v - prev}`);
    });
    this._lastScore = n;
  }

  setCoins(n) {
    const prev = this._lastCoins;
    this._coinsNow = n;
    this._set('coins', n, (v) => {
      this.el.coins.textContent = v;
      if (prev !== null && v > prev) this._pop(this.el.coinPop, `+${v - prev}`);
      else if (prev !== null && v < prev) this._pop(this.el.coinPop, `−${prev - v}`, 'spend');
      this._refreshPromptPrice();
    });
    this._lastCoins = n;
  }

  /** Float a "+50" off a counter. One element per counter, restarted. */
  _pop(el, text, kind = '') {
    if (!el) return;
    el.textContent = text;
    el.className = 'econ-pop' + (kind ? ` ${kind}` : '');
    this._replay(el, 'go');
    this._bump(el.parentElement);
  }

  /**
   * Restart a one-shot CSS animation by re-adding its class.
   *
   * Reading offsetWidth to restart it is a forced reflow, but it only happens
   * on discrete events (a kill, a purchase, an announcement), never per frame.
   */
  _replay(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  _bump(el) { this._replay(el, 'bump'); }

  // ------------------------------------------------------------------ travel

  /** Compact travel/hazard readout, including temporary ground equipment. */
  setTravel(info) {
    if (!info) {
      this._set('travel', '', () => { this.el.travel.classList.remove('on'); });
      return;
    }
    const key = `${info.title}|${info.sub}`;
    this._set('travel', key, () => {
      const el = this.el.travel;
      el.textContent = '';
      const title = document.createElement('b');
      title.textContent = info.title;
      const sub = document.createElement('span');
      sub.textContent = info.sub;
      el.append(title, sub);
      // Tone follows what the readout is about: the snail is a threat, the
      // banana gear is a power-up, everything else is the ship's own telemetry.
      const tone = /SNAIL/.test(info.title) ? 'threat'
        : /BANANA/.test(info.title) ? 'banana' : 'ship';
      el.className = `on ${tone}`;
    });
  }

  /**
   * Show the boss bar, or hide it by passing null. Kept as one call so the
   * caller never has to remember to clear it when the boss dies.
   *
   * @param boss {name, health, maxHealth, enraged, miniboss}
   */
  setBoss(boss) {
    if (!boss) {
      this._set('bosson', false, () => {
        this.el.bossbar.classList.add('hidden');
        this.el.root.classList.remove('boss');
      });
      return;
    }
    this._set('bosson', true, () => {
      this.el.bossbar.classList.remove('hidden');
      this.el.root.classList.add('boss');
    });
    this._set('bossName', boss.name, (v) => { this.el.bossName.textContent = v; });
    this._set('bossTag', boss.miniboss ? 'MINI-BOSS' : 'BOSS', (v) => {
      if (this.el.bossTag) this.el.bossTag.textContent = v;
    });
    const frac = Math.max(0, Math.min(1, boss.health / boss.maxHealth));
    this._set('bossfill', Math.round(frac * 500) / 500, (v) => {
      this.el.bossFill.style.transform = `scaleX(${v})`;
      if (this.el.bossChip) this.el.bossChip.style.transform = `scaleX(${v})`;
      if (this.el.bossPct) this.el.bossPct.textContent = `${Math.ceil(v * 100)}%`;
      // Phase marks at two thirds and one third: the bar changes colour as
      // the fight crosses each, so progress reads without reading the number.
      const phase = v > 0.666 ? 1 : v > 0.333 ? 2 : 3;
      this._set('bossphase', phase, (p) => this.el.bossbar.setAttribute('data-phase', String(p)));
    });
    this._set('bossrage', !!boss.enraged, (v) => {
      this.el.bossFill.classList.toggle('enraged', v);
      this.el.bossbar.classList.toggle('enraged', v);
    });
  }

  // -------------------------------------------------------------------- wave

  /**
   * @param breakLeft seconds until the next wave, or 0 while one is running.
   *
   * The countdown replaces the kill tally during a break, because "0 / 0
   * ELIMINATED" is the least useful thing the HUD could say in the one window
   * where nothing is alive -- and before this the only place the timer appeared
   * was inside the armoury, so a player who never opened it got no warning at
   * all before the first wave walked in.
   *
   * @param leader FFA only: {name, kills, target}. A free-for-all has no waves,
   *   so the banner that would read "WAVE 1 INCOMING" over an empty arena shows
   *   who is winning instead.
   */
  setWave(wave, killed, total, breakLeft = 0, leader = null) {
    if (leader) {
      this._set('wave', `ffa|${leader.name}|${leader.kills}`, () => {
        this.el.waveNum.textContent = 'FREE FOR ALL';
        this.el.waveCard?.setAttribute('data-mode', 'ffa');
        this.el.waveCard?.setAttribute('data-left', '');
      });
      const sub = leader.kills > 0
        ? `${leader.name} LEADS ${leader.kills} / ${leader.target}`
        : `FIRST TO ${leader.target}`;
      this._set('wavesub', sub, () => {
        this.el.waveSub.textContent = sub;
        this.el.waveSub.classList.remove('countdown');
      });
      this._setWaveProgress(leader.target > 0 ? leader.kills / leader.target : 0);
      return;
    }
    const onBreak = breakLeft > 0;
    const next = Math.max(1, wave + (onBreak ? 1 : 0));
    this._set('wave', `${wave}|${onBreak}`, () => {
      this.el.waveNum.textContent = onBreak ? `WAVE ${next} INCOMING` : `WAVE ${wave}`;
      this.el.waveCard?.setAttribute('data-mode', onBreak ? 'break' : 'fight');
      this._breakMax = 0;
    });
    const sub = onBreak
      ? `${Math.ceil(breakLeft)}s`
      : `${killed} / ${total} ELIMINATED`;
    this._set('wavesub', sub, () => {
      this.el.waveSub.textContent = sub;
      this.el.waveSub.classList.toggle('countdown', onBreak);
      this.el.waveCard?.classList.toggle('urgent', onBreak && breakLeft <= 3.5);
    });
    // Enemies still standing, as a badge on the card: the number that says how
    // close the wave is to over.
    this._set('waveleft', onBreak ? '' : String(Math.max(0, total - killed)), (v) => {
      this.el.waveCard?.setAttribute('data-left', v);
    });
    if (onBreak) {
      // The break length is not passed in, so the longest value seen this
      // break stands in for it; the bar drains toward the next wave.
      this._breakMax = Math.max(this._breakMax, breakLeft);
      this._setWaveProgress(breakLeft / (this._breakMax || 1));
    } else {
      this._setWaveProgress(total > 0 ? killed / total : 0);
    }
  }

  _setWaveProgress(f) {
    if (!this.el.waveProg) return;
    this._set('waveprog', Math.round(Math.max(0, Math.min(1, f)) * 100) / 100, (v) => {
      this.el.waveProg.style.transform = `scaleX(${v})`;
    });
  }

  announce(text, duration = 2.2, color = '#ffcf4d') {
    const el = this.el.announce;
    if (!text) {
      el.textContent = '';
      el.style.opacity = '0';
      this.announceTimer = 0;
      return;
    }
    // "WAVE 3 CLEAR  +250": the bonus is drawn as a gold tag beneath.
    const bonus = /^(.*?)(\s{2,})(\+\d[\d,]*)$/.exec(text);
    el.textContent = '';
    const main = document.createElement('span');
    main.className = 'an-main';
    main.textContent = bonus ? bonus[1] : text;
    el.appendChild(main);
    if (bonus) {
      const gap = document.createElement('span');
      gap.className = 'sr';
      gap.textContent = bonus[2];
      const tag = document.createElement('span');
      tag.className = 'an-bonus';
      tag.textContent = bonus[3];
      el.append(gap, tag);
    }
    el.style.setProperty('--ac', color);
    el.setAttribute('data-kind', announceKind(text));
    el.style.opacity = '1';
    this._replay(el, 'go');
    this.announceTimer = duration;
  }

  addFeed(text, color = '#e8f0f2') {
    const div = document.createElement('div');
    div.className = 'fi';
    // A kill line ends in its score ("GRUNT +50"), and a headshot says so.
    if (/HEADSHOT/.test(text)) div.classList.add('hs');
    else if (/ \+\d+$/.test(text) || / ▸ /.test(text)) div.classList.add('kill');
    div.textContent = text;
    div.style.setProperty('--c', color);
    this.el.feed.appendChild(div);
    this.feedItems.push({ el: div, life: 4.5 });
    while (this.feedItems.length > 5) {
      const old = this.feedItems.shift();
      old.el.remove();
    }
  }

  update(dt) {
    if (this.hitmarkerTimer > 0) {
      this.hitmarkerTimer -= dt;
      if (this.hitmarkerTimer <= 0) this.el.hitmarker.style.opacity = '0';
      else this.el.hitmarker.style.opacity = String(Math.min(1, this.hitmarkerTimer * 6));
    }
    if (this.damageTimer > 0) {
      this.damageTimer -= dt;
      if (this.damageTimer <= 0) this.el.damage.style.opacity = '0';
    }
    if (this.healTimer > 0) {
      this.healTimer -= dt;
      if (this.healTimer <= 0) {
        if (this.el.healfx) this.el.healfx.style.opacity = '0';
        this.el.vitals?.classList.remove('healed');
      }
    }
    if (this.announceTimer > 0) {
      this.announceTimer -= dt;
      if (this.announceTimer <= 0) this.el.announce.style.opacity = '0';
      else if (this.announceTimer < 0.5) this.el.announce.style.opacity = String(this.announceTimer / 0.5);
    }
    if (this.dmgArcs) {
      for (const arc of this.dmgArcs) {
        if (arc.life <= 0) continue;
        arc.life -= dt;
        const k = Math.max(0, arc.life / DAMAGE_ARC_LIFE);
        // Hold full strength for the first third, then fade.
        arc.el.style.opacity = (arc.strength * Math.min(1, k * 1.5)).toFixed(2);
      }
    }
    for (let i = this.feedItems.length - 1; i >= 0; i--) {
      const it = this.feedItems[i];
      it.life -= dt;
      if (it.life <= 0) {
        it.el.remove();
        this.feedItems.splice(i, 1);
      } else if (it.life < 0.6) {
        it.el.style.opacity = String(it.life / 0.6);
      }
    }
    if (this._fps.on && this.el.fps) {
      this._fps.frames += 1;
      this._fps.time += dt;
      if (this._fps.time >= 0.5) {
        const fps = Math.round(this._fps.frames / this._fps.time);
        this._fps.frames = 0;
        this._fps.time = 0;
        this._set('fps', fps, (v) => {
          this.el.fps.textContent = `${v} FPS`;
          this.el.fps.setAttribute('data-tier', v >= 50 ? 'ok' : v >= 30 ? 'mid' : 'low');
        });
      }
    }
  }

  reset() {
    this._cache = {};
    this._lastHp = null;
    this._lastCoins = null;
    this._lastScore = null;
    this._hpFillShown = undefined;
    this._reloadProgress = -1;
    this.feedItems.forEach((f) => f.el.remove());
    this.feedItems = [];
    this.setTrackers([]);
    this.setChestMarks([]);
    this.setDownMarks([]);
    this.setEffects([]);
    this.setTeam([]);
    this.setWaypoint(null);
    this.setRevive(null);
    this.setPrompt('');
    this.el.damage.style.opacity = '0';
    this.el.announce.style.opacity = '0';
    this.el.hitmarker.style.opacity = '0';
    if (this.el.healfx) this.el.healfx.style.opacity = '0';
    this.el.reloadBar?.classList.remove('on');
    for (const arc of this.dmgArcs ?? []) { arc.life = 0; arc.el.style.opacity = '0'; }
    for (const el of [this.el.scope, this.el.bsight, this.el.holo,
                      this.el.reddot, this.el.laserdot, this.el.thermal]) {
      if (!el) continue;
      el.style.opacity = '0';
      el.style.visibility = 'hidden';
    }
    this.el.crosshair.style.opacity = '1';
    this.setTravel(null);
  }
}
