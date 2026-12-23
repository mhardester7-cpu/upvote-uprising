// Touch controls.
//
// The game is built around pointer lock: mouse look, WASD, and a fistful of
// letter keys. None of that exists on a phone -- pointer lock is not grantable
// on a touch device at all (Safari has no requestPointerLock, Chrome rejects
// it), and before this module the result was a permanent "CLICK TO RESUME
// LOOKING" with every tap swallowed by the relock handler.
//
// Rather than teach the rest of the game about touch, this synthesises the
// input the game already reads. The stick writes an analog vector the player
// picks up, the look zone accumulates into the same mouse deltas
// consumeLook() drains, and every button pushes the key or mouse button its
// keyboard equivalent would. Nothing downstream -- weapons, streaks, the
// armoury, the net session -- needs to know a finger is driving.
//
// Pointer Events rather than Touch Events, for two reasons: pointerId makes
// simultaneous stick + look + fire trivial to track, and calling
// preventDefault() on pointerdown suppresses the compatibility mouse events a
// mobile browser would otherwise fire afterwards -- without that, one tap on
// FIRE would arrive twice, once as a touch and once as a synthetic click.

import { key as boundKey, actionLabel, mouseButtonOf } from './bindings.js';

// -------------------------------------------------------------- fullscreen

const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;

/**
 * Whether this browser will put an arbitrary element fullscreen.
 *
 * False on iPhone Safari, which exposes the Fullscreen API on <video> only --
 * there is no way for a page to hide Safari's chrome on an iPhone. The answer
 * there is Add to Home Screen, which the apple-mobile-web-app meta tags in
 * index.html turn into a standalone window with no browser bar at all.
 */
export function fullscreenAvailable() {
  const d = document.documentElement;
  return !!(d.requestFullscreen || d.webkitRequestFullscreen);
}

export function isFullscreen() { return !!fsEl(); }

/** True when already running without browser chrome (installed to the home screen). */
export function isStandalone() {
  return matchMedia('(display-mode: standalone)').matches
    || matchMedia('(display-mode: fullscreen)').matches
    || navigator.standalone === true;      // iOS
}

/**
 * Go fullscreen, and turn the phone landscape if the browser allows it.
 *
 * MUST be called from inside a user gesture -- the same rule pointer lock
 * follows -- so this hangs off a real tap, never off a game event. Both
 * promises are swallowed: a rejection here is a browser saying no, not a bug,
 * and an unhandled one would surface as a console error on a path that is
 * merely unavailable.
 */
export async function enterFullscreen() {
  const d = document.documentElement;
  try {
    const p = d.requestFullscreen ? d.requestFullscreen({ navigationUI: 'hide' })
      : d.webkitRequestFullscreen?.();
    if (p) await p;
  } catch { /* browser declined */ }
  // Orientation lock only works while fullscreen, and only on Android; iOS
  // throws. Landscape is what an FPS wants, but never at the cost of an error.
  try { await screen.orientation?.lock?.('landscape'); } catch { /* not supported */ }
}

export function exitFullscreen() {
  try {
    screen.orientation?.unlock?.();
  } catch { /* not supported */ }
  try {
    if (document.exitFullscreen) document.exitFullscreen();
    else document.webkitExitFullscreen?.();
  } catch { /* not supported */ }
}

/** Toggle, for a button the player can hit either way. */
export function toggleFullscreen() {
  if (isFullscreen()) exitFullscreen();
  else return enterFullscreen();
  return Promise.resolve();
}

// ------------------------------------------------------------- gesture lock

let gesturesLocked = false;

const VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';

/** How far the page itself is pinch-zoomed (1 = not at all). */
export function pageZoom() { return globalThis.visualViewport?.scale || 1; }

/**
 * Put a zoomed page back to 1:1.
 *
 * iOS can still zoom a page before our listeners exist, when a field takes
 * focus, or through its accessibility zoom. Rewriting the viewport tag makes
 * WebKit re-clamp the scale to maximum-scale.
 */
export function resetPageZoom() {
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta) return;
  meta.setAttribute('content', VIEWPORT.replace('maximum-scale=1', 'maximum-scale=1.001'));
  requestAnimationFrame(() => meta.setAttribute('content', VIEWPORT));
  window.scrollTo(0, 0);
}

/**
 * Stop the page itself zooming and scrolling under the controls.
 *
 * `user-scalable=no` in the viewport meta is not enough: iOS Safari has
 * deliberately ignored it since iOS 10, so a two-finger aim pinch-zooms the
 * whole page and the HUD ends up half off-screen. Safari's own non-standard
 * gesture events are the only hook that stops it, and double-tap zoom needs
 * the CSS touch-action rule in base.css alongside this.
 *
 * The lock must never be a trap. If the page is already zoomed, blocking the
 * pinch would block the way back out too, so gestures are let through until
 * the scale is 1 again -- and resetPageZoom() gets it there without them.
 */
export function lockGestures() {
  if (gesturesLocked) return;
  gesturesLocked = true;
  const zoomed = () => pageZoom() > 1.01;
  const stop = (e) => { if (!zoomed()) e.preventDefault(); };
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(t, stop, { passive: false });
  }
  document.addEventListener('touchmove', (e) => {
    if (!e.cancelable) return;
    // Two fingers is an aim-plus-move, never a page gesture -- block it even
    // over a panel, since nothing in this game wants a pinch.
    if (e.touches.length > 1) { stop(e); return; }
    // One finger over a menu or the armoury has to keep scrolling: the shop
    // list is taller than a phone in landscape, and killing its scroll would
    // trade a zoom bug for an unreachable bottom half of the armoury.
    if (e.target instanceof Element && e.target.closest('#overlay')) return;
    // Anywhere else, a drag is aim or stick -- so no pull-to-refresh and no
    // rubber-band showing the page edges mid-fight.
    e.preventDefault();
  }, { passive: false });

  let timer = 0;
  const heal = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (zoomed()) resetPageZoom(); }, 250);
  };
  globalThis.visualViewport?.addEventListener('resize', heal);
  // The keyboard scrolls the page to show the field and does not always put
  // it back, leaving the whole game shifted up.
  document.addEventListener('focusout', () => { window.scrollTo(0, 0); heal(); });
  heal();
}

// ------------------------------------------------------------ prompt naming

let touchPrompts = false;

/** Switch player-facing prompts over to naming buttons instead of keys. */
export function useTouchPrompts(on) { touchPrompts = on; }

const BTN_NAME = { interact: 'USE', reload: 'RELOAD', snap: 'SNAP', armoury: 'ARM' };

/**
 * What to call a control in text the player reads, given an action.
 *
 * On touch it names the on-screen button: "PRESS E" is worse than useless on a
 * phone, the same class of mistake as the relock prompt that sent players here
 * in the first place. On a keyboard it names whatever is currently *bound*, so
 * rebinding reload to T changes the HUD hint to "PRESS T" with no string
 * anywhere needing to be updated by hand.
 */
export function ctrl(action) {
  if (touchPrompts) {
    if (BTN_NAME[action]) return BTN_NAME[action];
    // Weapon slots have no on-screen button of their own -- the weapon list is
    // tapped directly -- so name them by number rather than leaking the action
    // id into the HUD as "slot13".
    const slot = /^slot(\d+)$/.exec(action);
    return slot ? slot[1] : action;
  }
  return actionLabel(action);
}

/** "PRESS" for a key, "TAP" for a button. */
export function pressWord() { return touchPrompts ? 'TAP' : 'PRESS'; }

/**
 * Best-effort pointer capture.
 *
 * Keeps a drag or a held button attached to the element it started on even if
 * the thumb slides off, which matters most for FIRE. It throws if the pointer
 * is not active, so it is never allowed to be load-bearing: callers do their
 * input work first and call this afterwards.
 */
function capture(el, pointerId) {
  try { el.setPointerCapture?.(pointerId); } catch { /* not worth a frame */ }
}

/** Look sensitivity relative to the mouse, per pixel dragged. */
const LOOK_SCALE = 2.4;

/**
 * Swipe acceleration: a slow drag is damped for fine aim, a flick is boosted
 * so turning round does not take three swipes.
 * @param {number} speed CSS pixels per millisecond
 */
export function lookGain(speed) {
  return Math.min(1.7, 0.8 + Math.max(0, speed) * 0.45);
}

/** Radius in CSS pixels at which the movement stick reads full deflection. */
const STICK_RADIUS = 52;

/** Travel below this is a resting thumb, not a step. */
const STICK_DEADZONE = 0.12;

/** Stick deflection past which a forward push counts as a sprint. */
const SPRINT_AT = 0.88;

/** Push this many radii up and let go, and the run carries on by itself. */
const SPRINT_LOCK_AT = 1.75;

/** Raw stick offset (in radii) to a movement vector and sprint state. */
export function readStick(dx, dy) {
  const len = Math.hypot(dx, dy);
  if (len < STICK_DEADZONE) return { x: 0, z: 0, sprint: false, lock: false };
  const k = len > 1 ? 1 / len : 1;
  const x = dx * k, z = dy * k;
  // Sprint is a full forward push rather than a separate button: it matches
  // what the stick is already saying.
  const sprint = len > SPRINT_AT && z < -0.5;
  return { x, z, sprint, lock: sprint && dy < -SPRINT_LOCK_AT && Math.abs(dx) < 1 };
}

/**
 * Whether to drive the game with touch controls.
 *
 * Capability, not device: coarse pointer *and* no hover is the pair that means
 * "finger". A touchscreen laptop reports maxTouchPoints > 0 while still having
 * a real mouse, so testing that alone would hand a desktop player a thumb
 * stick. `?touch=1` and `?touch=0` force it either way, which is the only
 * practical way to exercise this on a desktop browser.
 */
export function touchAvailable() {
  const forced = new URLSearchParams(location.search).get('touch');
  if (forced === '1') return true;
  if (forced === '0') return false;
  const coarse = matchMedia('(pointer: coarse)').matches;
  const noHover = matchMedia('(hover: none)').matches;
  return coarse && noHover;
}

/**
 * Buttons, by data-action.
 *
 * `hold` stays down until the finger lifts, because the game reads it with
 * isDown/isMouseDown -- automatic fire and jump both need continuous state.
 * `tap` is edge triggered through wasPressed. `call` has no binding to
 * synthesise and calls straight out. `look` buttons double as a look surface:
 * a phone has two thumbs, and this is what lets the right one shoot, jump or
 * raise the sights and keep turning without lifting.
 *
 * Bound entries name an *action*, not a key, and resolve through bindings.js at
 * press time, so rebinding on a keyboard cannot break a touch button.
 */
const BUTTONS = {
  fire: { kind: 'hold', action: 'fire', look: true },
  ads: { kind: 'aim', action: 'ads', look: true },
  jump: { kind: 'hold', action: 'jump', look: true },
  reload: { kind: 'tap', action: 'reload' },
  interact: { kind: 'tap', action: 'interact' },
  snap: { kind: 'tap', action: 'snap' },
  armoury: { kind: 'tap', action: 'armoury' },
  // Not lastWeapon: that flips between two guns, which on a phone -- with no
  // number row -- left everything else you had found out of reach.
  swap: { kind: 'call', fn: 'onSwap' },
  pause: { kind: 'call', fn: 'onPause' },
  fullscreen: { kind: 'call', fn: 'onFullscreen' },
};

export class TouchControls {
  /**
   * @param {import('./input.js').Input} input the input system to drive
   * @param {HTMLElement} root the #touch container from index.html
   */
  constructor(input, root) {
    this.input = input;
    this.root = root;

    /** Hooks set by the game. */
    this.onPause = null;
    this.onSwap = null;
    /** A weapon chip was tapped: (slot number). */
    this.onSlot = null;
    /** Whether the held weapon has sights; if not, AIM is a plain press. */
    this.canAim = () => true;
    /** Runs inside the gesture, which the fullscreen API requires. */
    this.onFullscreen = () => toggleFullscreen();

    /** 'tap' latches the sights, 'hold' keeps them up while pressed. */
    this.aimMode = 'tap';

    this.visible = true;      // matches the class removed at the end of setup
    this.stickId = null;      // pointerId currently driving movement
    this.lookId = null;       // pointerId currently driving look
    this.stickOrigin = { x: 0, y: 0 };
    this.adsOn = false;
    this.sprintLocked = false;
    /** Last position and time of every pointer that is turning the view. */
    this.looks = new Map();
    /** pointerId -> { el, spec, code } for every button held right now. */
    this.held = new Map();

    this.pad = root.querySelector('[data-stick-pad]');
    this.nub = root.querySelector('[data-stick-nub]');
    this.hudRoot = document.getElementById('hud');
    this.buttons = {};
    for (const el of root.querySelectorAll('[data-action]')) {
      (this.buttons[el.dataset.action] ??= []).push(el);
      this._bindButton(el);
    }
    this._bindZone(root.querySelector('[data-zone="move"]'), 'stick');
    this._bindZone(root.querySelector('[data-zone="look"]'), 'look');

    // One set of window listeners for every finger. Element listeners go quiet
    // the moment a thumb slides off, or the element is hidden under it, and a
    // release that is never heard leaves a control stuck for good.
    window.addEventListener('pointermove', (e) => this._move(e));
    window.addEventListener('pointerup', (e) => this._end(e.pointerId));
    window.addEventListener('pointercancel', (e) => this._end(e.pointerId));
    // Whatever wipes the input state -- a blur, a pause -- has to let go of the
    // buttons too, or AIM stays lit with the sights down.
    input.onClear = () => this.releaseAll();

    lockGestures();

    // Only show the fullscreen button where it can do something. On an iPhone
    // it cannot, and Add to Home Screen is the answer there instead.
    const fs = root.querySelector('[data-action="fullscreen"]');
    if (fs && fullscreenAvailable() && !isStandalone()) fs.classList.remove('unavailable');

    root.classList.remove('hidden');
  }

  // --------------------------------------------------------- binding codes

  /** Push an action's current binding into the input. Returns the code. */
  _engage(action, edge) {
    const code = boundKey(action);
    const mb = mouseButtonOf(code);
    if (mb !== null) {
      this.input.mouseButtons.add(mb);
      if (edge) this.input.mousePressed.add(mb);
    } else if (code) {
      this.input.keys.add(code);
      if (edge) this.input.pressed.add(code);
    }
    return code;
  }

  /** Release exactly the code _engage returned, even if it was rebound since. */
  _disengage(code) {
    if (!code) return;
    // Two FIRE buttons share one binding: the other may still be held.
    for (const h of this.held.values()) if (h.code === code) return;
    const mb = mouseButtonOf(code);
    if (mb !== null) this.input.mouseButtons.delete(mb);
    else this.input.keys.delete(code);
  }

  // ------------------------------------------------------------------ zones

  _bindZone(el, which) {
    el?.addEventListener('pointerdown', (e) => {
      // Suppresses the synthetic mouse events that would otherwise follow.
      e.preventDefault();
      // The HUD sits beneath this layer, so its tappable parts are found by
      // position rather than by receiving the event.
      if (this._tapHud(e.clientX, e.clientY)) return;
      if (which === 'stick' && this.stickId === null) {
        this._unlockSprint();
        this.stickId = e.pointerId;
        // A floating origin -- wherever the thumb lands becomes centre -- is
        // far more forgiving than a fixed pad, because a thumb reaching for a
        // painted circle it cannot see never lands where it thinks it did.
        this.stickOrigin.x = e.clientX;
        this.stickOrigin.y = e.clientY;
        this._showPad(e.clientX, e.clientY);
        this._moveStick(e.clientX, e.clientY);
      } else if (which === 'look' && this.lookId === null) {
        this.lookId = e.pointerId;
        this._startLook(e);
      } else {
        return;
      }
      capture(el, e.pointerId);
    });
  }

  /** Weapon chips and the action prompt. Returns true when one took the tap. */
  _tapHud(x, y) {
    const hit = (el, pad) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && x >= r.left - pad && x <= r.right + pad
        && y >= r.top - pad && y <= r.bottom + pad;
    };
    for (const chip of this.hudRoot?.querySelectorAll('.wep[data-slot]') ?? []) {
      if (hit(chip, 3)) { this.onSlot?.(Number(chip.dataset.slot)); return true; }
    }
    const prompt = this.promptAction && document.getElementById('prompt');
    if (prompt && hit(prompt, 6)) {
      const code = this._engage(this.promptAction, true);
      this._disengage(code);
      return true;
    }
    return false;
  }

  _startLook(e) {
    this.looks.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
  }

  _move(e) {
    if (e.pointerId === this.stickId) {
      this._moveStick(e.clientX, e.clientY);
      return;
    }
    const last = this.looks.get(e.pointerId);
    if (!last) return;
    // Straight into the accumulators consumeLook() drains, so touch look runs
    // through the same sensitivity and ADS scaling as the mouse.
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    const ms = Math.max(4, e.timeStamp - last.t);
    const k = LOOK_SCALE * lookGain(Math.hypot(dx, dy) / ms);
    this.input.mouseDX += dx * k;
    this.input.mouseDY += dy * k;
    last.x = e.clientX; last.y = e.clientY; last.t = e.timeStamp;
  }

  _end(id) {
    this.looks.delete(id);
    if (id === this.lookId) this.lookId = null;
    if (id === this.stickId) {
      this.stickId = null;
      if (this.sprintLocked) this._holdSprint();
      else this._releaseStick();
    }
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    if (![...this.held.values()].some((o) => o.el === h.el)) h.el.classList.remove('down');
    if (h.spec.kind === 'aim') {
      if (this.aimMode === 'hold') this.setAim(false);
      if (h.code) this._disengage(h.code);
    } else {
      this._disengage(h.code);
    }
  }

  // ------------------------------------------------------------------ stick

  _showPad(x, y) {
    if (!this.pad) return;
    this.pad.style.left = `${x}px`;
    this.pad.style.top = `${y}px`;
    this.pad.classList.add('live');
  }

  _moveStick(x, y) {
    const rx = (x - this.stickOrigin.x) / STICK_RADIUS;
    const ry = (y - this.stickOrigin.y) / STICK_RADIUS;
    const s = readStick(rx, ry);
    // Screen down is +y and the player's forward is -z, so dy maps to z as is.
    this.input.moveAxis = { x: s.x, z: s.z };
    this._sprint(s.sprint);
    this.sprintLocked = s.lock;
    this.pad?.classList.toggle('sprint', s.sprint);
    this.pad?.classList.toggle('locked', s.lock);
    const len = Math.max(1, Math.hypot(rx, ry));
    this._setNub((rx / len) * STICK_RADIUS, (ry / len) * STICK_RADIUS);
  }

  _setNub(x, y) {
    if (this.nub) this.nub.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  }

  _sprint(on) {
    const code = boundKey('sprint');
    if (!code) return;
    if (on) this.input.keys.add(code); else this.input.keys.delete(code);
  }

  /** The thumb has gone but the run goes on, straight ahead. */
  _holdSprint() {
    this.input.moveAxis = { x: 0, z: -1 };
    this._sprint(true);
    this._restPad();
    this.pad?.classList.add('sprint', 'locked');
    this._setNub(0, -STICK_RADIUS);
  }

  _unlockSprint() {
    if (!this.sprintLocked) return;
    this.sprintLocked = false;
    this._releaseStick();
  }

  /** Back to the painted rest position, which the stylesheet owns. */
  _restPad() {
    if (!this.pad) return;
    this.pad.style.left = this.pad.style.top = '';
    this.pad.classList.remove('live');
  }

  _releaseStick() {
    this.sprintLocked = false;
    this.input.moveAxis = null;
    this._sprint(false);
    this._restPad();
    this.pad?.classList.remove('sprint', 'locked');
    this._setNub(0, 0);
  }

  // ---------------------------------------------------------------- buttons

  _bindButton(el) {
    const spec = BUTTONS[el.dataset.action];
    if (!spec) return;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // A press we never heard the end of must not leave the button dead.
      this._end(e.pointerId);
      el.classList.add('down');
      const h = { el, spec, code: null };
      if (spec.look) this._startLook(e);
      if (spec.kind === 'call') {
        this[spec.fn]?.();
      } else if (spec.kind === 'aim') {
        // The portal gun has no sights; its AIM is the second portal, which
        // the game reads as a press.
        if (!this.canAim()) h.code = this._engage(spec.action, true);
        else this.setAim(this.aimMode === 'hold' ? true : !this.adsOn);
      } else {
        if (el.dataset.action === 'reload') this.setAim(false);
        h.code = this._engage(spec.action, true);
      }
      this.held.set(e.pointerId, h);
      // Last, and never load-bearing: it throws if the pointer is not active.
      capture(el, e.pointerId);
    });
  }

  /** Raise or lower the sights, and keep the button's light honest. */
  setAim(on) {
    if (on === this.adsOn) return;
    this.adsOn = on;
    if (on) this._adsCode = this._engage('ads', false);
    else { this._disengage(this._adsCode); this._adsCode = null; }
    for (const el of this.buttons.ads ?? []) el.classList.toggle('latched', on);
  }

  /** Let go of everything: pause, death, blur, a menu opening. */
  releaseAll() {
    const ids = [...this.held.keys()];
    this.sprintLocked = false;
    for (const id of ids) this._end(id);
    this.stickId = this.lookId = null;
    this.looks.clear();
    this._releaseStick();
    this.setAim(false);
  }

  /**
   * Light the buttons that do something right now and tuck away the ones that
   * cannot. Called every frame; touches the DOM only on a change.
   *
   * @param {{prompt:string, armoury:boolean, snap:boolean, aim:boolean}} c
   */
  setContext(c) {
    const p = c.prompt ?? '';
    this.promptAction = p.startsWith(`TAP ${BTN_NAME.interact} `) ? 'interact'
      : p.startsWith(`TAP ${BTN_NAME.armoury} `) ? 'armoury' : null;
    const key = `${this.promptAction}|${c.armoury}|${c.snap}`;
    if (key === this._context) return;
    this._context = key;
    const set = (id, cls, on) => {
      for (const el of this.buttons[id] ?? []) el.classList.toggle(cls, on);
    };
    set('interact', 'ready', this.promptAction === 'interact');
    set('armoury', 'away', !c.armoury);
    set('snap', 'away', !c.snap);
  }

  /** Apply the TOUCH settings. */
  configure({ aimMode, size, leftFire } = {}) {
    if (aimMode) { this.setAim(false); this.aimMode = aimMode; }
    if (size) this.root.style.setProperty('--ts', String(size));
    if (leftFire !== undefined) this.root.classList.toggle('no-left-fire', !leftFire);
  }

  /**
   * Show the pad and buttons only while a round is actually being played.
   * Called every frame, so it early-returns on no change.
   */
  setVisible(on) {
    if (on === this.visible) return;
    this.visible = on;
    this.root.classList.toggle('hidden', !on);
    if (!on) this.releaseAll();
  }
}
