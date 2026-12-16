// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { afterEach, assert, expect, it } from 'vitest';
import { DETAIL } from '../visual/made-up-rows.ts';
import { KEY, panel, serving } from './panel-fields-support.tsx';
import { page, unmountAll } from './perspective-support.tsx';
import { found } from './task-page-stub.tsx';

afterEach(unmountAll);

const sheets = ['2-controls-and-marks.css', '5-task.css', '5-task-panel.css']
  .map((sheet) => readFileSync(`packages/ui/src/styles/${sheet}`, 'utf8'))
  .join('\n');

it.each(['page', 'panel'])(
  'an open subtask on the task %s has a visible 18 px bordered checkbox with a pointer cursor',
  async (host) => {
    const task = { steps: DETAIL.steps };
    const view = host === 'page' ? await page(KEY, found(task)) : await panel(serving(task).client);
    const style = document.createElement('style');
    // jsdom drops the border shorthand when its colour is a custom property.
    style.textContent = sheets.replaceAll('var(--border-strong)', 'currentColor');
    view.host.append(style);

    const tick = view.find('[data-step] [role="checkbox"][aria-checked="false"]');
    assert.isNotNull(tick);
    const box = getComputedStyle(tick);
    expect([box.width || box.inlineSize, box.height || box.blockSize]).toEqual(['18px', '18px']);
    expect(box.display).not.toBe('none');
    expect(box.visibility).toBe('visible');
    expect(box.opacity).not.toBe('0');
    expect(box.borderWidth).toBe('1px');
    expect(box.borderStyle).toBe('solid');
    expect(box.pointerEvents).not.toBe('none');
    expect(box.cursor).toBe('pointer');
    expect(box.background).toBe(host === 'page' ? 'var(--surface)' : 'var(--paper)');
  },
);
