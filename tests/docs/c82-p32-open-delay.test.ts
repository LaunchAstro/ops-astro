// SPDX-License-Identifier: AGPL-3.0-only
//
// #1968: P-32 in the design system's public edition says what the task name
// does (MP-5-9, #1850): a single click opens the task after the name's own
// open delay, and a second click inside it renames in place. The delay is read
// from ProjectName.tsx, so the copy and the code cannot drift apart again.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('#1968 P-32 says the task name open delay and the second click', () => {
  it('P-32 names ProjectName.tsx OPEN_DELAY_MS and a second click renaming', () => {
    const delay = /const OPEN_DELAY_MS = (\d+);/u.exec(
      read('packages/ui/src/surfaces/ProjectName.tsx'),
    )?.[1];
    expect(delay).toBe('500');
    const row = read('docs/design-system/PLACEHOLDERS.md')
      .split('\n')
      .find((line) => line.startsWith('| `P-32` '));
    expect(row).toContain(`Single click opens the task in the dock after ${delay}ms;`);
    expect(row).toContain('a second click inside that time (a double-click, however slow)');
    expect(row).toContain('renames in place instead');
  });
});
