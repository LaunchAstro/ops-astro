// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The new-task draft draws every labelled field from one component, so the
// grid's pairs, the selects and the description cannot drift apart. Each label
// still names its own control. The name, at the top, has no label of its own.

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
    expect(drafts).toEqual(expect.arrayContaining(['DraftFields.tsx', 'DraftSelect.tsx']));
    const holders = drafts.filter((name) => LABEL.test(readFileSync(`${SCREENS}${name}`, 'utf8')));
    expect(holders).toStrictEqual([SHARED]);
  });

  it('every draft label names a control in the draft, in a grid pair or a whole-width field', async () => {
    const { view } = await draft();
    const labels = view.all('label.tf__k');
    const named = labels.map((label) => label.getAttribute('for'));
    expect(named).toStrictEqual([
      'panel-draft-owner',
      'panel-draft-client',
      'panel-draft-due',
      'panel-draft-estimate',
      'panel-draft-category',
      'panel-draft-stage',
      'panel-draft-status',
      'panel-draft-page-link',
      'panel-draft-description',
    ]);
    for (const label of labels) {
      const id = label.getAttribute('for') ?? '';
      expect(view.find(`#${id}`), `label ${label.textContent ?? ''}`).not.toBeNull();
      expect(label.closest('.tf__row, .field')).not.toBeNull();
    }
    expect(view.find('label[for="panel-draft-owner"]')?.textContent).toBe('Assignee');
    expect(view.find('label[for="panel-draft-due"]')?.textContent).toBe('Due date');
    expect(view.find('label[for="panel-draft-description"]')?.closest('.field')).not.toBeNull();
    expect(view.find('label[for="panel-draft-name"]')).toBeNull();
    expect(view.find('#panel-draft-name')?.getAttribute('aria-label')).toBe('Task name');
  });
});
