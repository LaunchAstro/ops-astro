// SPDX-License-Identifier: AGPL-3.0-only
//
// #3187: a start past an upload limit is told as one. The server keeps that refusal under the
// start's operation, so a retry of it would only repeat it: it is not offered as an interruption.
// The request quota, whose refusal is not kept, still is.

import { expect, it, vi } from 'vitest';
import {
  uploadMessages,
  uploadReference,
  type ReferenceUploads,
} from '../../apps/web/src/screens/brand-voice/references/upload.ts';

it.each([
  { names: ['mediaUploads', 'person'], outcome: 'limited' },
  { names: ['mediaUploads', 'business'], outcome: 'limited' },
  { names: ['requests', 'person'], outcome: 'interrupted' },
] as const)('answers $outcome when a start is refused for $names', async ({ names, outcome }) => {
  const api: ReferenceUploads = {
    start: vi.fn().mockResolvedValue({ refused: true, code: 'QUOTA_EXCEEDED', names, fixes: [] }),
    parts: vi.fn(),
    complete: vi.fn(),
  };
  const ended = await uploadReference({
    file: new File(['%PDF-1234567'], 'example.pdf', { type: 'application/pdf' }),
    api,
    attempt: { startId: 'start-a', completeId: 'complete-a' },
    fetch: vi.fn(),
    signal: new AbortController().signal,
    onProgress: () => {},
  });
  expect(ended).toBe(outcome);
  expect(api.parts).not.toHaveBeenCalled();
  expect(uploadMessages.limited).not.toMatch(/retry/iu);
});
