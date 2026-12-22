// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import * as fixtures from './client-references-screen-world.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { mount } from '../surfaces/mount.tsx';
const { buttonNamed, delay, holdList, press, resumeFile, selectFile, world } = fixtures;
const { list, missingPart, offline, pdf, pendingFile, reference, refusal, started } = fixtures;
const other = pendingFile('other');
const pending = { ...reference, status: 'pending' } as const;
const { referenceId } = reference;
const replies = ['lost', 'late loss', 'late OK', 'new loss', 'new OK'];
it.each(replies)('allows the next file after Ready (%s)', async (end) => {
  const { api, props } = world(true);
  const fresh = end.startsWith('new');
  vi.mocked(api.list).mockResolvedValueOnce(fresh ? list(other) : list(pending, other));
  const completion = delay(end.endsWith('OK') ? ({ ok: true, value: {} } as const) : offline);
  vi.mocked(api.complete).mockReturnValueOnce(completion.reply);
  const page = await mount(<ReferencesScreen {...props} />);
  await (fresh ? selectFile(page, pdf()) : resumeFile(page));
  await press(page, 'Upload');
  expect(api.complete).toHaveBeenCalledExactlyOnceWith(referenceId, expect.any(String));
  await page.click('[data-reference="other"] [data-reference-remove] button');
  await press(page, 'Remove file');
  expect(page.find(`[data-reference="${referenceId}"]`)?.textContent).toContain('Ready');
  if (end === 'lost') await completion.send();
  expect(page.find('input[type="file"]')).toHaveProperty('disabled', false);
  await selectFile(page, pdf('next.pdf'));
  if (end !== 'lost') await completion.send();
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
  expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
  expect(api.complete).toHaveBeenCalledOnce();
});

it.each([
  { action: 'Resume', step: 'parts', end: 'ready', code: 'UPLOAD_NOT_OPEN' },
  { action: 'Resume', step: 'parts', end: 'removed', code: 'UPLOAD_NOT_OPEN' },
  { action: 'Resume', step: 'complete', end: 'removed', code: 'UPLOAD_NOT_OPEN' },
  { action: 'Finish', step: 'complete', end: 'ready', code: 'UPLOAD_NOT_OPEN' },
  { action: 'Finish', step: 'complete', end: 'removed', code: 'UPLOAD_NOT_OPEN' },
  { action: 'Resume', step: 'parts', end: 'removed', code: 'SCOPE_NOT_GRANTED' },
  { action: 'Resume', step: 'complete', end: 'removed', code: 'NOT_FOUND' },
  { action: 'Finish', step: 'complete', end: 'removed', code: 'SCOPE_NOT_GRANTED' },
  { action: 'Finish', step: 'complete', end: 'removed', code: 'NOT_FOUND' },
] as const)(
  'shows the file as $end when $action receives $code at $step',
  async ({ action, step, end, code }) => {
    const { api, props } = world(true, 'pending');
    vi.mocked(api[step]).mockResolvedValue({ ...refusal, code });
    const page = await mount(<ReferencesScreen {...props} />);
    if (action === 'Resume') await resumeFile(page);
    vi.mocked(api.list).mockResolvedValue(end === 'ready' ? list(reference) : list());
    await press(page, action === 'Resume' ? 'Upload' : 'Finish');
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.signRead).not.toHaveBeenCalled();
    expect(api.parts).toHaveBeenCalledTimes(action === 'Resume' ? 1 : 0);
    expect(api.complete).toHaveBeenCalledTimes(step === 'complete' ? 1 : 0);
    expect(page.text()).not.toMatch(/Retry|Try again|interrupted|Pending|Finish|Resume/iu);
    expect(page.text()).not.toContain(code);
    expect(page.text()).not.toContain('Operator detail');
    expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
    if (end === 'ready') {
      expect(page.find('[data-reference]')?.textContent).toContain('Ready');
      expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
    } else {
      expect(page.text()).toContain('No reference files yet.');
      expect(page.find('[data-reference]')).toBeNull();
      expect(buttonNamed(page, 'Download')).toBeUndefined();
    }
  },
);

it.each([
  { panel: 'resume', action: 'Finish', closed: 'complete', lost: null },
  { panel: 'resume', action: 'Upload', closed: 'parts', lost: null },
  { panel: 'new', action: 'Upload', closed: 'parts', lost: null },
  { panel: 'resume', action: 'Finish', closed: 'complete', lost: 'parts' },
  { panel: 'new', action: 'Retry upload', closed: 'start', lost: 'start' },
] as const)(
  'keeps the $panel selection and only retries the list when $closed reports a closed upload with lost=$lost',
  async ({ panel, action, closed, lost }) => {
    const { api, props } = world(true, 'pending');
    const fresh = panel === 'new';
    if (fresh) vi.mocked(api.list).mockResolvedValueOnce(list());
    const page = await mount(<ReferencesScreen {...props} />);
    if (!fresh) await press(page, 'Resume upload');
    const file = pdf();
    await selectFile(page, file);
    if (lost) {
      vi.mocked(api[lost]).mockResolvedValueOnce(offline);
      await press(page, 'Upload');
      expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
    }
    const refresh = holdList(api);
    vi.mocked(api.list).mockResolvedValue(list());
    vi.mocked(api[closed]).mockResolvedValue({ ...refusal, code: 'UPLOAD_NOT_OPEN' });
    await press(page, action);
    expect(api.list).toHaveBeenCalledTimes(2);
    const enabled = page.all('button:enabled').map((button) => button.textContent);
    for (const label of ['Finish', 'Resume upload', 'Upload', 'Retry upload'])
      expect(enabled).not.toContain(label);
    await refresh(offline);
    expect(page.text()).toContain('The reference files could not be read.');
    expect(page.find('input[type="file"]')).toHaveProperty('files.0', file);
    expect(page.text()).not.toMatch(
      /Ready|Download|Retry upload|interrupted|No reference files yet/u,
    );
    await press(page, 'Try again');
    expect(page.text()).toContain('No reference files yet.');
    expect(page.text()).not.toContain(file.name);
    expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(api.start).toHaveBeenCalledTimes(lost === 'start' ? 2 : fresh ? 1 : 0);
    if (lost === 'start')
      expect(vi.mocked(api.start).mock.calls[1]).toEqual(vi.mocked(api.start).mock.calls[0]);
    expect(api.parts).toHaveBeenCalledTimes(closed === 'parts' || lost === 'parts' ? 1 : 0);
    expect(api.complete).toHaveBeenCalledTimes(closed === 'complete' ? 1 : 0);
  },
);

it.each([
  { step: 'parts', action: 'replace' },
  { step: 'parts', action: 'clear' },
  { step: 'parts', action: 'replace offline' },
  { step: 'parts', action: 'Leave file pending' },
  { step: 'start', action: 'replace' },
  { step: 'start', action: 'clear' },
  { step: 'start', action: 'Check pending files' },
] as const)(
  'shows the pending file after $action following a lost $step reply',
  async ({ step, action }) => {
    const { api, props } = world(true, 'pending');
    vi.mocked(api.list).mockResolvedValueOnce(list());
    vi.mocked(api[step]).mockResolvedValueOnce(offline);
    const page = await mount(<ReferencesScreen {...props} />);
    await selectFile(page, pdf());
    await press(page, 'Upload');
    expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
    expect(page.find('[data-reference]')).toBeNull();
    const replacement = action.startsWith('replace') ? pdf('replacement.pdf') : null;
    const refresh = action === 'replace offline' ? holdList(api) : null;
    if (replacement || action === 'clear') await selectFile(page, replacement);
    else await press(page, action);
    expect(api.list).toHaveBeenCalledTimes(2);
    if (refresh) {
      expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
      await refresh(offline);
      expect(page.find('input[type="file"]')).toHaveProperty('files.0', replacement);
      await press(page, 'Try again');
      expect(api.list).toHaveBeenCalledTimes(3);
    }
    expect(page.find('[data-reference]')?.textContent).toContain('Pending');
    expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', false);
    expect(buttonNamed(page, 'Retry upload')).toBeUndefined();
    expect(api.start).toHaveBeenCalledOnce();
    expect(api.parts).toHaveBeenCalledTimes(step === 'parts' ? 1 : 0);
    vi.mocked(api.list).mockResolvedValue(list());
    await press(page, 'Remove');
    await press(page, 'Remove file');
    expect(api.complete).not.toHaveBeenCalled();
    expect(api.remove).toHaveBeenCalledWith(reference.referenceId, expect.any(String));
    expect(page.find('[data-reference]')).toBeNull();
    expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', !replacement);
    if (!replacement) return;
    expect(page.text()).toContain(replacement.name);
    const next = { ...reference, referenceId: 'new', originalName: replacement.name };
    vi.mocked(api.start).mockResolvedValue(started(next.referenceId));
    vi.mocked(api.list).mockResolvedValue(list(next));
    await press(page, 'Upload');
    const starts = vi.mocked(api.start).mock.calls;
    expect(starts).toHaveLength(2);
    expect(starts[1]?.[0].originalName).toBe(replacement.name);
    expect(starts[1]?.[1]).not.toBe(starts[0]?.[1]);
    expect(api.parts).toHaveBeenCalledTimes(step === 'parts' ? 2 : 1);
    expect(api.complete).toHaveBeenCalledExactlyOnceWith('new', expect.any(String));
    expect(page.find('[data-reference="new"]')?.textContent).toContain('Ready');
  },
);

it('keeps a lost completion ID when the client replaces the file then finishes from its card', async () => {
  const { api, props } = world(true, 'pending');
  const put = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', put);
  vi.mocked(api.list).mockResolvedValueOnce(list());
  vi.mocked(api.parts).mockResolvedValue(missingPart);
  vi.mocked(api.complete).mockResolvedValueOnce(offline);
  const page = await mount(<ReferencesScreen {...props} />);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  expect(api.complete).toHaveBeenCalledOnce();
  await selectFile(page, pdf('replacement.pdf'));
  vi.mocked(api.list).mockResolvedValue(list(reference));
  await press(page, 'Finish');
  const calls = vi.mocked(api.complete).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.parts).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledOnce();
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(page.text()).toContain('replacement.pdf');
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
});

it.each(['start', 'parts'] as const)(
  'shows the pending file when switching cards after losing $0',
  async (step) => {
    const { api, props } = world(true);
    vi.mocked(api.list).mockResolvedValueOnce(list(other)).mockResolvedValue(list(other, pending));
    vi.mocked(api[step]).mockResolvedValueOnce(offline);
    const page = await mount(<ReferencesScreen {...props} />);
    await selectFile(page, pdf());
    await press(page, 'Upload');
    expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
    await press(page, 'Resume upload');
    expect(page.text()).toContain('Resume other.pdf');
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(page.find(`[data-reference="${referenceId}"]`)?.textContent).toContain('Pending');
    expect(api.start).toHaveBeenCalledOnce();
    expect(api.parts).toHaveBeenCalledTimes(step === 'parts' ? 1 : 0);
    expect(api.complete).not.toHaveBeenCalled();
  },
);

it.each([
  { action: 'Upload', step: 'parts', code: 'MEDIA_STORE_OFF' },
  { action: 'Upload', step: 'complete', code: 'REFERENCE_SCAN_UNAVAILABLE' },
  { action: 'Resume upload', step: 'parts', code: 'MEDIA_STORE_OFF' },
  { action: 'Resume upload', step: 'complete', code: 'REFERENCE_SCAN_UNAVAILABLE' },
  { action: 'Finish', step: 'complete', code: 'REFERENCE_SCAN_UNAVAILABLE' },
] as const)(
  'stops $action on $code at $step and removes the file only with storage available',
  async ({ action, step, code }) => {
    const { api, props } = world(true, 'pending');
    if (action === 'Upload') vi.mocked(api.list).mockResolvedValueOnce(list());
    vi.mocked(api[step]).mockResolvedValue({ ...refusal, code });
    if (code === 'MEDIA_STORE_OFF') vi.mocked(api.remove).mockResolvedValue({ ...refusal, code });
    const page = await mount(<ReferencesScreen {...props} />);
    if (action !== 'Upload') await press(page, 'Resume upload');
    await selectFile(page, pdf());
    await press(page, action === 'Finish' ? 'Finish' : 'Upload');
    expect(api[step]).toHaveBeenCalledOnce();
    expect(page.text()).toContain('Uploads are not available yet.');
    expect(page.text()).not.toMatch(/interrupted|retry|try again|operator|Resume upload|Finish/iu);
    expect(buttonNamed(page, 'Upload')).toBeUndefined();
    if (action === 'Finish') {
      await press(page, 'Clear file');
      expect(page.text()).not.toContain('Uploads are not available yet.');
    }
    if (action === 'Resume upload' && step === 'parts') await press(page, 'Cancel resume');
    if (code === 'MEDIA_STORE_OFF') {
      await press(page, 'Remove');
      await press(page, 'Remove file');
      expect(api.remove).toHaveBeenCalledOnce();
      expect(page.find('[data-reference]')?.textContent).toContain('Pending');
      expect(page.text()).toContain('File not removed.');
      expect(page.text()).toContain('File storage is unavailable.');
      expect(page.text()).not.toMatch(
        /retry|try again|operator|MEDIA_STORE_OFF|Finish|Resume upload/iu,
      );
      expect(api.list).toHaveBeenCalledTimes(action === 'Upload' ? 2 : 1);
      // Storage returns. The server still replays the first removal's recorded refusal.
      const refusedId = vi.mocked(api.remove).mock.calls[0]?.[1];
      vi.mocked(api.remove).mockImplementation((_, id) =>
        Promise.resolve(id === refusedId ? { ...refusal, code } : { ok: true, value: {} }),
      );
    }
    await press(page, 'Remove');
    vi.mocked(api.list).mockResolvedValue(list());
    await press(page, 'Remove file');
    expect(api.remove).toHaveBeenCalledWith(reference.referenceId, expect.any(String));
    expect(api.remove).toHaveBeenCalledTimes(code === 'MEDIA_STORE_OFF' ? 2 : 1);
    expect(page.find('[data-reference]')).toBeNull();
    expect(buttonNamed(page, 'Cancel resume')).toBeUndefined();
  },
);

it('retries a lost removal with its original ID and leaves other files usable when storage is off', async () => {
  const { api, props } = world(true);
  vi.mocked(api.list).mockResolvedValue(list(reference, other));
  vi.mocked(api.remove)
    .mockResolvedValueOnce(offline)
    .mockResolvedValue({ ...refusal, code: 'MEDIA_STORE_OFF' });
  const page = await mount(<ReferencesScreen {...props} />);
  await page.type('textarea', 'Keep the opening paragraph');
  await press(page, 'Remove');
  await press(page, 'Remove file');
  expect(page.text()).toContain('Try again.');
  await press(page, 'Remove file');
  const calls = vi.mocked(api.remove).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(page.text()).toContain('File not removed.');
  expect(page.text()).not.toContain('Retry the notes');
  expect(page.find('textarea')).toHaveProperty('value', 'Keep the opening paragraph');
  expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', false);
  expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', false);
  expect(api.list).toHaveBeenCalledOnce();
});
