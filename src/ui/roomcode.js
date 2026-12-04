// Room-code entry for the co-op screen: tidy what the player types, and say
// plainly what is wrong with a code before a round trip to the server does.

import { ROOM_CODE_LENGTH, normalizeRoomCode } from '../net/protocol.js';

/** Glyphs the server never issues, because they read alike aloud or on screen. */
const AMBIGUOUS = /[01IO]/;

/** Upper-case and strip anything that could never be part of a code. */
export function cleanRoomCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}

/**
 * Validate a typed code.
 * @returns {{ ok: true, code: string } | { ok: false, message: string }}
 */
export function checkRoomCode(value) {
  const code = normalizeRoomCode(cleanRoomCode(value));
  if (!code) return { ok: false, message: 'Type the six-character code from whoever is hosting, or host a game yourself.' };
  if (code.length < ROOM_CODE_LENGTH) {
    return { ok: false, message: `Room codes are ${ROOM_CODE_LENGTH} characters — that one has ${code.length}.` };
  }
  if (AMBIGUOUS.test(code)) {
    return { ok: false, message: 'Codes never use O, I, 0 or 1. Check for a look-alike letter or number.' };
  }
  return { ok: true, code };
}
