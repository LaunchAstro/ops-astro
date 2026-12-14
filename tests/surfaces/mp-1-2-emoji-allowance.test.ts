// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { hasEmoji, REACTION_FILE } from './mp-1-2-emoji-allowance.ts';

const at = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

it('MP-1-2 the chat reaction allowance covers only its six emoji in its one file', () => {
  expect(hasEmoji(REACTION_FILE, readFileSync(REACTION_FILE, 'utf8'))).toBe(false);
  expect(hasEmoji(REACTION_FILE, "const CHOICES = ['👍', '🔥'];")).toBe(true);
  expect(hasEmoji(REACTION_FILE, "const bare = '❤';")).toBe(true);
  expect(hasEmoji(at('packages/ui/src/surfaces/ChatMessages.tsx'), '<span>👍</span>')).toBe(true);
  expect(hasEmoji(at('apps/web/src/screens/Chat.tsx'), "'🚀'")).toBe(true);
});
