// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The new-task draft draws every labelled field from one
// component, so the time spent box, the selects, the long text boxes and the
// rest cannot drift apart. Each label still names its own control.

import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { draft } from './draft-support.tsx';

const SCREENS = 'apps/web/src/screens/task/';
const SHARED = 'DraftField.tsx';
const LABEL = /className="tf__k"/u;

afterEach(async () => {
  await unmountAll();
});

describe('the new-task draft draws its labelled fields from one component', () => {
  it('no draft file but the shared one holds the label markup', () => {
    const drafts = readdirSync(SCREENS).filter((name) => /^Draft.*\.tsx$/u.test(name));
    expect(drafts).toContain('DraftTimer.tsx');
    const holders = drafts.filter((name) => LABEL.test(readFileSync(`${SCREENS}${name}`, 'utf8')));
    expect(holders).toStrictEqual([SHARED]);
  });

  it('every draft label names a control in the draft, time spent included', async () => {
    const { view } = await draft();
    const labels = view.all('label.tf__k');
    const named = labels.map((label) => label.getAttribute('for'));
    expect(named).toEqual(
      expect.arrayContaining([
        'panel-draft-name',
        'panel-draft-stage',
        'panel-draft-description',
        'panel-draft-time',
        'panel-draft-note',
      ]),
    );
    for (const label of labels) {
      const id = label.getAttribute('for') ?? '';
      expect(view.find(`#${id}`), `label ${label.textContent ?? ''}`).not.toBeNull();
      expect(label.closest('.field')).not.toBeNull();
    }
    expect(view.find('label[for="panel-draft-time"]')?.textContent).toBe('Time spent');
  });
});
