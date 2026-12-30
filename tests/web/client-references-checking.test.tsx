// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The References page while a file is being checked (#4004): what each state says and lets a person
// do, how the page hears that a check is over, and what it says while uploads are off or paused.
// The backend port is a stand-in; what the API answers is proven in `client-references-*` under
// tests/records.
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// First, as it puts the stand-in port in place before the screen is loaded.
import {
  buttonNamed,
  list,
  offline,
  pdf,
  pendingFile,
  press,
  reference,
  refusal,
  resumeFile,
  selectFile,
  world,
} from './client-references-screen-world.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import type { ReferenceSummary } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { mount } from '../surfaces/mount.tsx';

const NOW = new Date('2026-12-26T03:00:00Z');
const minutesAgo = (minutes: number): string =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();
const waiting: ReferenceSummary = {
  ...reference,
  status: 'waiting',
  waitingSince: minutesAgo(1),
};
const refusedFor = (why: string): ReferenceSummary => ({
  ...reference,
  status: 'refused',
  refusal: why,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

async function open(...files: ReferenceSummary[]) {
  const { api, props } = world(true);
  vi.mocked(api.list).mockResolvedValue(list(...files));
  const page = await mount(<ReferencesScreen {...props} />);
  return { api, page, props };
}

const NOT_WHOLE = "The file didn't arrive whole. Please upload it again.";
it.each([
  ['virus', "This file didn't pass the virus check and was not kept."],
  ['unreadable', "We couldn't check this file. If it has a password, remove it and upload again."],
  ['mismatch', NOT_WHOLE],
  ['missing', NOT_WHOLE],
  ['a newer reason', "This file can't be used. Please upload it again."],
])(
  'says why a file was refused as %s, and offers to remove it or choose another',
  async (why, words) => {
    const { page } = await open(refusedFor(why));
    const card = page.find('[data-reference]');
    expect(card?.textContent).toContain(words);
    expect(card?.textContent).not.toMatch(/Download|Finish|Resume upload|Being checked/u);
    expect(card?.querySelector('textarea, select')).toBeNull();
    expect(buttonNamed(page, 'Remove')).toHaveProperty('disabled', false);
    await press(page, 'Choose another file');
    expect(document.activeElement).toBe(page.find('input[type="file"]'));
  },
);

it('says a waiting file is being checked, with its notes and removal, and no download', async () => {
  const { page } = await open(waiting);
  const card = page.find('[data-reference]');
  expect(card?.textContent).toContain(
    "Being checked for viruses. You can carry on; we'll show it here when it's ready.",
  );
  expect(card?.textContent).not.toMatch(/Download|Finish|Resume upload|Choose another/u);
  expect(card?.querySelector('textarea')).not.toBeNull();
  expect(buttonNamed(page, 'Remove')).toHaveProperty('disabled', false);
  // Another file can be uploaded meanwhile.
  await selectFile(page, pdf('another.pdf'));
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
});

it.each([
  [59, 'Being checked for viruses.'],
  [60, 'The check is taking longer than usual. Your file is safe.'],
])('after %i minutes says: %s', async (minutes, words) => {
  const { page } = await open({ ...waiting, waitingSince: minutesAgo(minutes) });
  expect(page.find('[data-reference-check]')?.textContent).toContain(words);
});

it('lists a file in a state it does not know beside the others, and only lets it be removed', async () => {
  const { page } = await open({ ...reference, referenceId: 'new', status: 'unknown' }, reference);
  const card = page.find('[data-reference="new"]');
  expect(card?.textContent).toContain('Reload this page');
  expect(card?.querySelectorAll('button')).toHaveLength(1);
  expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
});

it('asks again every 10 seconds for two minutes, then on the fallback, until the file is ready', async () => {
  const { api, page } = await open(waiting);
  expect(api.list).toHaveBeenCalledTimes(1);
  await wait(9_999);
  expect(api.list).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(api.list).toHaveBeenCalledTimes(2);
  await wait(110_000);
  expect(api.list).toHaveBeenCalledTimes(13);
  // The page's own fallback asks every 30 seconds (#4200), so the minute has nothing to add.
  await wait(59_999);
  expect(api.list).toHaveBeenCalledTimes(14);
  vi.mocked(api.list).mockResolvedValue(list(reference));
  await wait(1);
  expect(api.list).toHaveBeenCalledTimes(15);
  expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
  expect(page.find('[data-reference-check]')).toBeNull();
  // Nothing waits any more, so the fallback alone asks.
  await wait(600_000);
  expect(api.list).toHaveBeenCalledTimes(35);
});

it('asks on the 30 second fallback alone while no file waits', async () => {
  const { api } = await open(reference, pendingFile('other'), refusedFor('virus'));
  await wait(29_999);
  expect(api.list).toHaveBeenCalledOnce();
  await wait(1);
  expect(api.list).toHaveBeenCalledTimes(2);
  await wait(60_000);
  expect(api.list).toHaveBeenCalledTimes(4);
});

it('asks soon again when another file begins to wait', async () => {
  const { api } = await open(waiting);
  await wait(180_000);
  vi.mocked(api.list).mockResolvedValue(list(waiting, { ...waiting, referenceId: 'second' }));
  await wait(60_000);
  const asked = vi.mocked(api.list).mock.calls.length;
  await wait(10_000);
  expect(api.list).toHaveBeenCalledTimes(asked + 1);
});

it('keeps the list, a confirmation and a chosen file through an ask that got no answer', async () => {
  const { api, page } = await open(waiting);
  await selectFile(page, pdf('chosen.pdf'));
  await press(page, 'Remove');
  vi.mocked(api.list)
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce({ ...refusal, code: 'QUOTA_EXCEEDED' })
    .mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await wait(30_000);
  expect(api.list).toHaveBeenCalledTimes(4);
  expect(page.find('[data-reference-check]')).not.toBeNull();
  expect(page.find('[aria-label="Confirm removal"]')).not.toBeNull();
  expect(page.text()).toContain('chosen.pdf');
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
});

it('takes the list away when the right to it has ended', async () => {
  const { api, page } = await open(waiting);
  vi.mocked(api.list).mockResolvedValue({ ...refusal, code: 'SCOPE_NOT_GRANTED' });
  await wait(10_000);
  expect(page.find('[data-reference]')).toBeNull();
  expect(page.find('[data-outcome="denied"]')).not.toBeNull();
});

it('drops an answer that a note saved meanwhile has overtaken', async () => {
  const { api, page } = await open(waiting);
  let answer: ((value: ReturnType<typeof list>) => void) | undefined;
  vi.mocked(api.list).mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await wait(10_000);
  await page.type('textarea', 'A later note');
  await wait(650);
  expect(api.annotate).toHaveBeenCalledOnce();
  await act(async () => {
    answer?.(list(waiting));
    await Promise.resolve();
  });
  expect(page.find('textarea')).toHaveProperty('value', 'A later note');
  // The next ask is after the save, and is drawn.
  vi.mocked(api.list).mockResolvedValue(list({ ...reference, likes: 'A later note' }));
  await wait(10_000);
  expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
});

it.each([
  ['off', 'Uploads are not available yet.'],
  ['paused', 'Uploads are paused. Your files so far are safe.'],
] as const)('uploads %s: offers no file to choose and keeps the files', async (uploads, words) => {
  const { api, props } = world(true);
  const files = [reference, pendingFile('begun'), refusedFor('virus')].map((file, at) =>
    Object.assign({}, file, { referenceId: `file-${String(at)}` }),
  );
  vi.mocked(api.list).mockResolvedValue({
    ok: true,
    value: { clientId: reference.clientId, uploads, references: files },
  });
  const page = await mount(<ReferencesScreen {...props} />);
  expect(page.text()).toContain(words);
  expect(page.find('input[type="file"]')).toBeNull();
  expect(page.text()).not.toMatch(/Choose a file|Choose another file/u);
  expect(page.all('[data-reference]')).toHaveLength(3);
  expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', false);
  // Off signs no link; a pause lets an upload that was begun go on.
  expect(buttonNamed(page, 'Resume upload') === undefined).toBe(uploads === 'off');
  if (uploads === 'paused') {
    await press(page, 'Resume upload');
    expect(page.find('input[type="file"]')).not.toBeNull();
  }
});

it('starts again under a new operation after the store refused a start', async () => {
  const { api, page } = await open();
  await selectFile(page, pdf());
  vi.mocked(api.start).mockResolvedValueOnce({ ...refusal, code: 'STORE_REFUSED' });
  await press(page, 'Upload');
  vi.mocked(api.list).mockResolvedValue(list(waiting));
  await press(page, 'Retry upload');
  const ids = vi.mocked(api.start).mock.calls.map(([, id]) => id);
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
  expect(page.find('[data-reference-check]')).not.toBeNull();
});

it.each([
  ['goes on to the check', true],
  ['says to upload it again', false],
])('resuming an upload the store no longer knows %s, as the finish finds it', async (_, there) => {
  const { api, page } = await open({ ...reference, status: 'pending' });
  vi.mocked(api.parts).mockResolvedValue({ ...refusal, code: 'UPLOAD_GONE' });
  if (!there) vi.mocked(api.complete).mockResolvedValue({ ...refusal, code: 'UPLOAD_GONE' });
  await resumeFile(page);
  if (there) vi.mocked(api.list).mockResolvedValue(list(waiting));
  await press(page, 'Upload');
  expect(api.complete).toHaveBeenCalledOnce();
  expect(page.find('[data-reference-check]') !== null).toBe(there);
  expect(page.text().includes('Remove this pending file and upload a new copy.')).toBe(!there);
});

it('says so when a ready file cannot be opened any more', async () => {
  const { api, page } = await open(reference);
  vi.mocked(api.signRead).mockResolvedValue({ ...refusal, code: 'REFERENCE_NOT_READY' });
  await press(page, 'Download');
  expect(page.text()).toContain("This file can't be opened now. We've been told.");
  // Checked again since: the state says it, and the older words go.
  vi.mocked(api.list).mockResolvedValue(list(waiting));
  await press(page, 'Download');
  expect(page.text()).not.toContain("can't be opened now");
  expect(page.find('[data-reference-check]')).not.toBeNull();
});
