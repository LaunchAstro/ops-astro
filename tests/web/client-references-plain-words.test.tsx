// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A reference file's line and a refused file's notes in a reader's words, not the computer's (#4034).
import { expect, it, vi } from 'vitest';
import type { ReferenceSummary } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { ReferencesList } from '../../apps/web/src/screens/brand-voice/references/References.tsx';
import { mount } from '../surfaces/mount.tsx';
import { reference } from './client-references-screen-world.ts';

const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SLIDES = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const MB = 1024 * 1024;

const open = async (changes: Partial<ReferenceSummary>) =>
  await mount(
    <ReferencesList
      references={[{ ...reference, status: 'refused', refusal: 'virus', ...changes }]}
      api={{
        list: vi.fn(),
        start: vi.fn(),
        parts: vi.fn(),
        complete: vi.fn(),
        annotate: vi.fn(),
        signRead: vi.fn(),
        remove: vi.fn(),
      }}
      editable
      storage={sessionStorage}
      storageKey="plain-words"
      ownerKey="person-a"
      newOperationId={() => 'intent-a'}
      onChanged={vi.fn()}
    />,
  );

it.each([
  ['application/pdf', 2048, 'PDF · 2 KB'],
  ['image/jpeg', 1, 'Picture · 1 KB'],
  ['image/png', MB - 1, 'Picture · 1 MB'],
  ['image/webp', 1.5 * MB, 'Picture · 1.5 MB'],
  ['text/plain', 1023 * 1024, 'Text · 1023 KB'],
  ['text/markdown', MB, 'Text · 1 MB'],
  ['application/msword', 25 * MB, 'Word · 25 MB'],
  [WORD, 2048, 'Word · 2 KB'],
  ['application/vnd.ms-powerpoint', 2048, 'PowerPoint · 2 KB'],
  [SLIDES, 2048, 'PowerPoint · 2 KB'],
  ['application/x-newer', 2048, 'File · 2 KB'],
  ['constructor', 2048, 'File · 2 KB'],
])('a file of type %s and %i bytes reads as %s', async (type, byteCount, line) => {
  const page = await open({ type, byteCount });
  expect(page.host.textContent).toContain(`${line} · Not accepted`);
  expect(page.host.textContent).not.toMatch(/bytes|application\/|image\/|text\//u);
});

it.each([
  ['writing', 'keep', 'current', ['Writing', 'Keep', 'Current']],
  ['visual', 'partly', 'dated', ['Visual', 'Partly keep', 'Dated']],
  ['brand_asset', 'move_away', 'moved_on', ['Brand asset', 'Move away', 'Moved on']],
  ['other', 'unsure', 'unsure', ['Other', 'Unsure', 'Unsure']],
])('a refused file reads %s, %s and %s as the choices do', async (kind, direction, fit, words) => {
  const page = await open({ kind, direction, currentFit: fit });
  const shown = [...page.host.querySelectorAll('dd')].map((value) => value.textContent);
  expect(shown.slice(0, 3)).toEqual(words);
});
