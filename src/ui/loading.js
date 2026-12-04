// The loading screen: real progress with the loader's own stage names, and a
// rotating gameplay tip so a slow first load teaches something.
//
// Raw DOM on purpose: fatal() in main.js writes into the same elements when
// loading fails, and this module must not fight it -- once #loading carries
// the `fatal` class, tips stop.

/** Short, practical, and spoiler-free: none of the hidden things are named. */
export const LOADING_TIPS = [
  'Kills pay coins. Spend them on doors, chests and the mystery box.',
  'Between waves, open the armoury to upgrade the gun in your hands.',
  'Headshots deal bonus damage and count toward your accuracy.',
  'In co-op the party shares one coin pot. Stand by a downed partner to revive them.',
  'Sprint, jump and run along walls to get out of a corner.',
  'Chests are marked on the HUD. Open them for weapons and potions.',
  'The last few zombies of a wave get tracked on screen, so stragglers cannot hide.',
  'Settings has look sensitivity, field of view and volume, and you can rebind every key.',
  'The facility is bigger than it looks. Look closely: some things look back.',
  'Host a co-op room and read out the six-character code to bring friends in.',
];

const TIP_MS = 4800;

export class LoadingScreen {
  constructor(doc = document) {
    this.fill = doc.getElementById('loadfill');
    this.label = doc.getElementById('loading');
    this.pct = doc.getElementById('loadpct');
    this.tip = doc.getElementById('load-tip');
    this.tipText = doc.getElementById('load-tip-text');
    this.shown = -1;
    this.value = 0;
    this._order = shuffled(LOADING_TIPS.length);
    this._nextTip();
    this._timer = setInterval(() => this._nextTip(), TIP_MS);
  }

  /** Progress 0-1 and, optionally, the stage the loader has reached. */
  progress(p, stage) {
    if (this.failed) return;
    // Never run backwards: a stage that re-reports a lower figure would make
    // the bar stutter, which reads as a hang.
    this.value = Math.max(this.value, Math.min(1, Math.max(0, p)));
    const percent = Math.round(this.value * 100);
    if (this.fill) this.fill.style.width = `${percent}%`;
    if (this.pct) this.pct.textContent = `${percent}%`;
    if (stage && this.label) this.label.textContent = stage;
    this.label?.closest('[role="status"]')?.setAttribute('aria-valuenow', String(percent));
  }

  get failed() { return !!this.label?.classList.contains('fatal'); }

  /** The loader is finished; stop rotating. */
  done() {
    clearInterval(this._timer);
    this._timer = null;
  }

  _nextTip() {
    if (this.failed) { this.done(); return; }
    if (!this.tipText) return;
    this.shown = (this.shown + 1) % this._order.length;
    const text = LOADING_TIPS[this._order[this.shown]];
    if (!this.tip || !this.tipText.textContent) {
      this.tipText.textContent = text;
      return;
    }
    // Fade the old tip out, swap, fade in. Instant under reduced motion
    // because the CSS transition is removed there.
    this.tip.classList.add('fade');
    setTimeout(() => {
      this.tipText.textContent = text;
      this.tip.classList.remove('fade');
    }, 260);
  }
}

function shuffled(n) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
