// SPDX-License-Identifier: AGPL-3.0-only
//
// The split task page's own sheet must not draw what the shared one hides
// (#3802): the manual log form is not on the page while the clock runs. Read
// as Chromium draws it, not from the attribute.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { drawnStyle } from './app-cascade.ts';

const SPLIT = readFileSync(
  join(import.meta.dirname, '../../apps/web/src/screens/task/task-split.css'),
  'utf8',
);

const form = (id: string, hidden: string) =>
  `<div class="ttime__logging" id="${id}" ${hidden}>Log time</div>`;

it('the log form is drawn when nothing runs and not when hidden, on the split page too', async () => {
  const html = `<style>${SPLIT}</style><div class="dsplit">${form('shown', '')}${form('split', 'hidden')}</div>${form('page', 'hidden')}`;
  const drawn = await drawnStyle(html, 'display', {
    shown: '#shown',
    split: '#split',
    page: '#page',
  });
  expect(drawn).toEqual({ shown: 'flex', split: 'none', page: 'none' });
}, 30_000);
