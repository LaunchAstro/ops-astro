// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-1-2's one named exception to "no emoji glyph in the interface" (DECISIONS
// 50bb, Nathan, 14 Dec 2026): chat reactions keep their six emoji, and only in
// the reaction picker and counts. Any other emoji, there or anywhere else, fails.

import { fileURLToPath } from 'node:url';

export const REACTION_FILE = fileURLToPath(
  new URL('../../packages/ui/src/surfaces/ChatReactions.tsx', import.meta.url),
);
const REACTION_EMOJI = ['👍', '❤️', '😂', '🎉', '👀', '🚀'];

/** Whether `text`, read from `path`, holds an emoji glyph the allowance does not name. */
export function hasEmoji(path: string, text: string): boolean {
  const allowed = path === REACTION_FILE ? REACTION_EMOJI : [];
  const rest = allowed.reduce((left, emoji) => left.replaceAll(emoji, ''), text);
  return /\p{Extended_Pictographic}/u.test(rest);
}
