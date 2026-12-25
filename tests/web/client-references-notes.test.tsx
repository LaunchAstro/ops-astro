// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { list, offline, reference, world } from './client-references-screen-world.ts';
import { FLOOR_MS } from '../../apps/web/src/data/live.ts';
import {
  ReferenceNotesFields,
  type ReferenceNotes,
} from '../../apps/web/src/screens/brand-voice/references/notes.tsx';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { mount, settle } from '../surfaces/mount.tsx';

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

it('a file the client adds reaches the open record on the fallback, and a failed read keeps nothing', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const { api, props } = world(false);
  const page = await mount(
    <BrandVoiceSection client={props.client} clientId={props.clientId} grantKey={props.grantKey} />,
  );
  try {
    await settle();
    await settle();
    const added = { ...reference, referenceId: 'added', originalName: 'added-later.pdf' };
    vi.mocked(api.list).mockResolvedValue(list(reference, added));
    await act(() => vi.advanceTimersByTimeAsync(FLOOR_MS));
    await settle();
    expect(page.find('[data-record-references]')?.textContent).toContain('added-later.pdf');
    vi.mocked(api.list).mockResolvedValue(offline);
    await act(() => vi.advanceTimersByTimeAsync(FLOOR_MS));
    await settle();
    expect(page.find('[data-record-references]')?.textContent).toContain('could not be read');
    expect(page.text()).not.toContain('added-later.pdf');
    expect(api.annotate).not.toHaveBeenCalled();
  } finally {
    await page.unmount();
    vi.useRealTimers();
  }
});
