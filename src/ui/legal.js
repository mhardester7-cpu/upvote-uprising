// One explicit, versioned acknowledgement before the player can start a game,
// create an account, join a room, or send room/chat data. The anonymous live
// headcount is basic service telemetry disclosed in the policy and starts on
// page load. Bumping POLICY_VERSION asks returning players to accept materially
// changed terms again instead of silently treating old acceptance as agreement
// to a new policy.

export const POLICY_VERSION = '2026-08-27-play-counter';
export const CONSENT_KEY = `deadfall.legal.${POLICY_VERSION}`;

function browserStorage() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.getItem('__probe__');
      return localStorage;
    }
  } catch { /* use an in-memory acknowledgement for this page load */ }
  return null;
}

export function hasLegalConsent(storage = browserStorage()) {
  try { return storage?.getItem(CONSENT_KEY) === 'accepted'; }
  catch { return false; }
}

export function saveLegalConsent(accepted, storage = browserStorage()) {
  try {
    if (accepted) storage?.setItem(CONSENT_KEY, 'accepted');
    else storage?.removeItem(CONSENT_KEY);
  } catch { /* storage-disabled visitors may still accept for this page load */ }
  return !!accepted;
}

/**
 * The consent checkbox on the main menu.
 *
 * Play, host and join stay enabled so the menu never looks broken before the
 * player has done anything; instead each of them asks `require()` first. An
 * unticked box then explains itself in place and takes focus, rather than the
 * old permanent red warning and greyed-out buttons.
 */
export class LegalGate {
  constructor(checkbox, note, card = null, storage = browserStorage()) {
    this.checkbox = checkbox;
    this.note = note;
    this.card = card;
    this.storage = storage;
    this.sessionAccepted = hasLegalConsent(storage);
    this.attention = false;

    if (checkbox) {
      checkbox.checked = this.sessionAccepted;
      checkbox.addEventListener('change', () => {
        this.sessionAccepted = saveLegalConsent(checkbox.checked, this.storage);
        this.refresh();
      });
    }
    this.refresh();
  }

  get accepted() { return this.sessionAccepted; }

  /**
   * True when the player may go ahead. Otherwise point at the checkbox and
   * say why, and return false so the caller does nothing.
   */
  require() {
    if (this.accepted) return true;
    this.attention = true;
    // Restart the nudge animation even when it is already showing.
    this.card?.classList.remove('attention');
    void this.card?.offsetWidth;
    this.refresh();
    this.card?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    this.checkbox?.focus({ preventScroll: true });
    return false;
  }

  refresh() {
    const accepted = this.accepted;
    this.card?.classList.toggle('attention', this.attention && !accepted);
    this.card?.classList.toggle('accepted', accepted);
    if (this.note) {
      this.note.textContent = accepted
        ? (this.attention ? 'Thanks — you are good to go.' : '')
        : (this.attention
          ? 'Tick the box above to start playing. It is needed once, before your first game.'
          : '');
      this.note.classList.toggle('ok', accepted);
    }
  }
}
