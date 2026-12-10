// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  ReferenceNotesFields,
  type ReferenceNotes,
} from '../../apps/web/src/screens/brand-voice/references/notes.tsx';
import { mount } from '../surfaces/mount.tsx';

const notes: ReferenceNotes = {
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Plain language',
  dislikes: 'Long sentences',
  desiredChanges: 'Shorten the introduction',
};

describe('Reference notes', () => {
  it('draws three shared dropdowns and three labelled boxes', async () => {
    const edits: unknown[] = [];
    const page = await mount(
      <ReferenceNotesFields
        notes={notes}
        disabled={false}
        onChange={(field, value) => edits.push([field, value])}
      />,
    );
    expect(page.all('.sel__btn')).toHaveLength(3);
    expect(page.all('textarea')).toHaveLength(3);
    expect(page.text()).toContain('Current fit');
    await page.type('textarea', 'Warm language');
    expect(edits).toEqual([['likes', 'Warm language']]);
  });

  it('disables every note in a teammate preview', async () => {
    const page = await mount(
      <ReferenceNotesFields
        notes={notes}
        disabled
        onChange={() => {
          throw new Error('preview wrote');
        }}
      />,
    );
    expect(page.all('button:disabled')).toHaveLength(3);
    expect(page.all('textarea:disabled')).toHaveLength(3);
    expect(page.text()).toContain('Shorten the introduction');
  });
});
