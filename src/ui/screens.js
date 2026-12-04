// Keyboard behaviour shared by every overlay screen.
//
// Panels are shown and hidden by toggling `hidden` from many places (main.js,
// settings, account), so rather than route every one of them through a
// manager this watches the overlay: when a panel appears it gets focus on its
// `[data-autofocus]` control, and Escape presses the visible panel's
// `[data-back]` button. Enter needs nothing: every action is a real <button>.

/** The panels a player can be looking at, most specific first. */
function visiblePanels(overlay) {
  return [...overlay.querySelectorAll(':scope > .panel:not(.hidden)')];
}

/** Whether focus should move into a panel that just appeared. */
function shouldAutofocus(doc) {
  // On a touch screen focusing a text field raises the keyboard over the
  // screen the player is trying to read.
  return !doc.body.classList.contains('touch');
}

export function focusPanel(panel, doc = document) {
  if (!panel || !shouldAutofocus(doc)) return;
  const target = [...panel.querySelectorAll('[data-autofocus]')]
    .find((el) => el.offsetParent !== null && !el.disabled)
    // A screen of choices lands on the current one (the selected tab or card).
    ?? [...panel.querySelectorAll('[aria-selected="true"], [aria-checked="true"]')]
      .find((el) => el.offsetParent !== null)
    ?? panel.querySelector('button:not([disabled]):not([hidden]):not([data-back]), input:not([disabled])')
    ?? panel.querySelector('button:not([disabled]):not([hidden])');
  if (!target) return;
  // A text field is only worth focusing when it is empty: a returning player
  // with a remembered name wants the buttons, not a caret.
  if (target.tagName === 'INPUT' && target.type !== 'checkbox' && target.value) {
    panel.querySelector('button:not([disabled]):not([hidden]):not([data-back])')?.focus({ preventScroll: true });
    return;
  }
  target.focus({ preventScroll: true });
}

/**
 * @param overlay the #overlay element
 * @param hooks   { isActive(): bool, onEscape(panel): bool } -- onEscape may
 *                claim an Escape for a panel without a back button (pause).
 */
export function initScreens(overlay, hooks = {}, doc = document) {
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      const el = r.target;
      if (el.parentElement !== overlay || !el.classList.contains('panel')) continue;
      const was = (r.oldValue ?? '').split(/\s+/).includes('hidden');
      // The release card is a companion, never the place focus should land.
      if (was && !el.classList.contains('hidden') && el.id !== 'panel-patchnotes') {
        // After the frame, so the panel is laid out and focusable.
        requestAnimationFrame(() => focusPanel(el, doc));
      }
    }
  });
  observer.observe(overlay, {
    subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true,
  });

  doc.defaultView.addEventListener('keydown', (e) => {
    // Not `defaultPrevented`: the game's input handler cancels every key that
    // lands on the page body, and on touch (or after a click on empty space)
    // that is where focus sits. The release card is filtered out below.
    if (e.key !== 'Escape') return;
    if (overlay.classList.contains('hidden')) return;
    if (hooks.isActive && !hooks.isActive()) return;
    const panels = visiblePanels(overlay);
    // The release card sits beside the menu and closes itself on Escape.
    const top = panels.filter((p) => p.id !== 'panel-patchnotes').pop();
    if (!top) return;
    if (hooks.onEscape?.(top, e)) { e.preventDefault(); return; }
    const back = top.querySelector('[data-back]');
    if (back && back.offsetParent !== null) {
      e.preventDefault();
      back.click();
    }
  });

  return () => observer.disconnect();
}

/** Copy text to the clipboard, with the selection fallback older Safari needs. */
export async function copyText(text, doc = document) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = doc.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      doc.body.appendChild(area);
      area.select();
      const ok = doc.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Wire every `[data-copy="<element id>"]` button under root. */
export function wireCopyButtons(root, doc = document) {
  for (const btn of root.querySelectorAll('[data-copy]')) {
    const label = btn.textContent;
    btn.addEventListener('click', async () => {
      const text = doc.getElementById(btn.dataset.copy)?.textContent?.trim();
      if (!text) return;
      const ok = await copyText(text, doc);
      btn.textContent = ok ? 'COPIED' : 'SELECT IT';
      btn.classList.toggle('copied', ok);
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.textContent = label;
        btn.classList.remove('copied');
      }, 1600);
    });
  }
}
