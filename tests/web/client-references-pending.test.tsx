// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import {
  buttonNamed,
  holdList,
  list,
  listedRetry,
  loseCompletion,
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
import { mount } from '../surfaces/mount.tsx';

it.each([
  { action: 'new', code: 'TYPE_MISMATCH' },
  { action: 'new', code: 'UPLOAD_MISMATCH' },
  { action: 'new', code: 'REFERENCE_SCAN_FAILED' },
  { action: 'resume', code: 'UPLOAD_MISMATCH' },
  { action: 'resume', code: 'UPLOAD_GONE' },
  { action: 'Finish', code: 'REFERENCE_SCAN_FAILED' },
] as const)(
  'offers removal after $code on $action instead of retrying',
  async ({ action, code }) => {
    const { api, props } = world(true, 'pending');
    if (action === 'new') vi.mocked(api.list).mockResolvedValueOnce(list());
    vi.mocked(api.complete).mockResolvedValue({ ...refusal, code });
    const page = await mount(<ReferencesScreen {...props} />);
    if (action === 'resume') await press(page, 'Resume upload');
    if (action !== 'Finish') await selectFile(page, pdf());
    await press(page, action === 'Finish' ? 'Finish' : 'Upload');
    const card = page.find('[data-reference]');
    expect(card?.textContent).toContain('Pending');
    expect(card?.textContent).toContain('Remove this pending file and upload a new copy.');
    expect(page.text()).not.toContain(code);
    expect(page.text()).not.toMatch(
      /operator|not available yet|interrupted|retry|Resume upload|Finish|Download/iu,
    );
    expect(api.complete).toHaveBeenCalledOnce();
    expect(api.remove).not.toHaveBeenCalled();
    await press(page, 'Remove');
    vi.mocked(api.list).mockResolvedValue(list());
    await press(page, 'Remove file');
    expect(api.remove).toHaveBeenCalledExactlyOnceWith(reference.referenceId, expect.any(String));
    expect(page.find('[data-reference]')).toBeNull();
    expect(page.text()).not.toContain('Remove this pending file');
  },
);

it('keeps each refused file unavailable while a third file can still resume', async () => {
  const { api: uploads, props: screen } = world(true);
  const [a, b, c] = [pendingFile('a'), pendingFile('b'), pendingFile('c')];
  vi.mocked(uploads.list).mockResolvedValue(list(a, b, c));
  vi.mocked(uploads.complete).mockResolvedValue({ ...refusal, code: 'REFERENCE_SCAN_UNAVAILABLE' });
  const page = await mount(<ReferencesScreen {...screen} />);
  await page.click('[data-reference="a"] [data-reference-finish] button');
  await page.click('[data-reference="b"] [data-reference-finish] button');
  expect(vi.mocked(uploads.complete).mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
  await page.render(<ReferencesScreen {...screen} />);
  for (const id of ['a', 'b']) {
    const card = page.find(`[data-reference="${id}"]`);
    expect(card?.textContent).toContain('Uploads are not available yet.');
    expect(card?.textContent).not.toMatch(/Finish|Resume upload|Retry/u);
    expect(card?.querySelector('[data-reference-remove] button')).toHaveProperty('disabled', false);
  }
  expect(page.find('[data-reference="c"]')?.textContent).toContain('Finish');
  await press(page, 'Resume upload');
  expect(page.text()).toContain('Resume c.pdf');
  await press(page, 'Cancel resume');
  vi.mocked(uploads.list).mockResolvedValue(list(c, b));
  await page.click('[data-reference="a"] [data-reference-remove] button');
  await press(page, 'Remove file');
  expect(uploads.remove).toHaveBeenCalledWith('a', expect.any(String));
  expect(page.find('[data-reference="a"]')).toBeNull();
  expect(page.find('[data-reference="b"]')?.textContent).not.toMatch(/Finish|Resume upload/u);
});

it.each(['Finish', 'Upload'])(
  'recovers a lost %s reply from the other visible control',
  async (first) => {
    const { api: uploads, props: screen } = world(true);
    const put = loseCompletion(uploads, true, 'offline');
    const page = await mount(<ReferencesScreen {...screen} />);
    await resumeFile(page);
    await press(page, first);
    expect(uploads.complete).toHaveBeenCalledOnce();
    await press(page, first === 'Finish' ? 'Upload' : 'Finish');
    expect(uploads.parts).toHaveBeenCalledTimes(first === 'Finish' ? 0 : 1);
    const calls = vi.mocked(uploads.complete).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(put).not.toHaveBeenCalled();
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  },
);

it('clears a matching resume after a lost Finish but allows a fresh pick of the same file', async () => {
  const { api, props } = world(true);
  loseCompletion(api, true, 'offline');
  const page = await mount(<ReferencesScreen {...props} />);
  await press(page, 'Finish');
  await resumeFile(page);
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  await press(page, 'Upload');
  expect(api.start).not.toHaveBeenCalled();
  expect(api.parts).not.toHaveBeenCalled();
  expect(api.complete).toHaveBeenCalledOnce();
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
  vi.mocked(api.start).mockResolvedValueOnce(offline);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  expect(api.start).toHaveBeenCalledOnce();
});

it.each([
  { via: 'Upload', action: 'Cancel resume' },
  { via: 'Upload', action: 'clear' },
  { via: 'Upload', action: 'replace' },
  { via: 'Finish', action: 'Cancel resume' },
  { via: 'Finish', action: 'replace' },
])(
  'checks a lost $via reply once on $action during resume without repeating the upload',
  async ({ via, action }) => {
    const { api, props } = world(true);
    const put = loseCompletion(api, true, 'offline');
    const page = await mount(<ReferencesScreen {...props} />);
    await resumeFile(page);
    await press(page, via);
    expect(page.text()).toContain(via === 'Upload' ? 'The upload was interrupted.' : 'Try again.');
    expect(page.text()).not.toContain('Ready');
    const replacement = pdf('replacement.pdf');
    const refresh = action === 'replace' ? holdList(api) : null;
    if (action === 'Cancel resume') await press(page, action);
    else await selectFile(page, action === 'clear' ? null : replacement);
    expect(api.list).toHaveBeenCalledTimes(2);
    if (refresh) {
      expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', true);
      expect(page.text()).not.toMatch(/Ready|Download/u);
      await refresh(offline);
      await press(page, 'Try again');
      expect(api.list).toHaveBeenCalledTimes(3);
    }
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
    expect(page.text()).not.toMatch(/Retry upload|Cancel resume|interrupted|Pending|Finish/u);
    expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', action !== 'replace');
    if (action === 'replace')
      expect(page.find('input[type="file"]')).toHaveProperty('files.0', replacement);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.parts).toHaveBeenCalledTimes(via === 'Upload' ? 1 : 0);
    expect(api.complete).toHaveBeenCalledOnce();
    expect(put).not.toHaveBeenCalled();
  },
);

it('keeps a refused resume blocked when the selection changes or clears', async () => {
  const { api: uploads, props: screen } = world(true, 'pending');
  vi.mocked(uploads.complete).mockResolvedValueOnce({
    ...refusal,
    code: 'REFERENCE_SCAN_UNAVAILABLE',
  });
  const page = await mount(<ReferencesScreen {...screen} />);
  await resumeFile(page);
  await press(page, 'Finish');
  await press(page, 'Clear file');
  expect(page.text()).not.toMatch(/Finish|Resume upload|Retry upload/u);
  expect(buttonNamed(page, 'Remove')).toHaveProperty('disabled', false);
  await selectFile(page, pdf('different.pdf'));
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
  const next = { ...reference, referenceId: 'other', originalName: 'different.pdf' };
  vi.mocked(uploads.start).mockResolvedValueOnce({
    ok: true,
    value: { referenceId: next.referenceId, partBytes: next.byteCount },
  });
  vi.mocked(uploads.list).mockResolvedValue(list(next, { ...reference, status: 'pending' }));
  await press(page, 'Upload');
  expect(uploads.complete).toHaveBeenLastCalledWith('other', expect.any(String));
  expect(page.find('[data-reference="other"]')?.textContent).toContain('Ready');
  expect(page.text()).not.toMatch(/Finish|Resume upload|Retry upload/u);
  await page.render(<ReferencesScreen {...screen} grantKey="alpha:another-reader" />);
  expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', false);
});

it('checks a listed retry after a lost completion and keeps the replacement selected', async () => {
  const { uploads, page, put } = await listedRetry();
  vi.mocked(uploads.complete).mockResolvedValueOnce(offline);
  await press(page, 'Retry upload');
  expect(page.find('[data-reference]')?.textContent).toContain('Pending');
  vi.mocked(uploads.list).mockResolvedValue(list(reference));
  const replacement = pdf('replacement.pdf');
  await selectFile(page, replacement);
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(uploads.list).toHaveBeenCalledTimes(3);
  expect(page.find('input[type="file"]')).toHaveProperty('files.0', replacement);
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
  expect(uploads.complete).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledOnce();
});

it('withdraws the panel retry when Finish refuses the same newly listed upload', async () => {
  const { uploads, page } = await listedRetry();
  vi.mocked(uploads.complete).mockResolvedValueOnce({
    ...refusal,
    code: 'REFERENCE_SCAN_UNAVAILABLE',
  });
  await press(page, 'Finish');
  expect(page.text()).toContain('Uploads are not available yet.');
  expect(page.text()).not.toMatch(/interrupted|retry|Finish|Resume upload|Leave file pending/iu);
  expect(buttonNamed(page, 'Clear file')).toHaveProperty('disabled', false);
  await selectFile(page, pdf('different.pdf'));
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
  expect(page.find('[data-reference]')?.textContent).not.toMatch(/Finish|Resume upload/u);
});

it('keeps a newly refused file unavailable through a failed list refresh and recovery', async () => {
  const { api: uploads, props: screen } = world(true, 'pending');
  vi.mocked(uploads.list).mockResolvedValueOnce(list()).mockResolvedValueOnce(offline);
  vi.mocked(uploads.parts).mockResolvedValueOnce({ ...refusal, code: 'MEDIA_STORE_OFF' });
  const page = await mount(<ReferencesScreen {...screen} />);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  expect(page.find('[data-reference]')).toBeNull();
  await press(page, 'Try again');
  expect(page.find('[data-reference]')?.textContent).toContain('Upload unavailable');
  expect(page.text()).not.toMatch(/Finish|Resume upload|Retry upload/u);
  expect(buttonNamed(page, 'Remove')).toHaveProperty('disabled', false);
  expect(uploads.start).toHaveBeenCalledOnce();
  expect(uploads.parts).toHaveBeenCalledOnce();
});

it.each(['ready', 'removed'])('retires the fresh retry when a listed file is %s', async (end) => {
  const { uploads, page } = await listedRetry();
  expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
  vi.mocked(uploads.list).mockResolvedValue(end === 'ready' ? list(reference) : list());
  await press(page, end === 'ready' ? 'Finish' : 'Remove');
  if (end === 'removed') await press(page, 'Remove file');
  expect(page.text()).not.toMatch(/Retry upload|Leave file pending|interrupted/u);
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
  expect(uploads.start).toHaveBeenCalledOnce();
});

it('replays a lost Finish from a newly listed fresh retry', async () => {
  const { uploads, page, put } = await listedRetry();
  vi.mocked(uploads.complete).mockResolvedValueOnce(offline).mockResolvedValueOnce(offline);
  await press(page, 'Finish');
  vi.mocked(uploads.parts).mockResolvedValue({ ...refusal, code: 'UPLOAD_NOT_OPEN' });
  vi.mocked(uploads.list).mockResolvedValue(list(reference));
  await press(page, 'Retry upload');
  await press(page, 'Retry upload');
  expect(uploads.start).toHaveBeenCalledOnce();
  expect(uploads.parts).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledOnce();
  const calls = vi.mocked(uploads.complete).mock.calls;
  expect(calls).toHaveLength(3);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2]).toEqual(calls[0]);
  expect(page.text()).toContain('Ready');
});

it('keeps a panel refusal after cancellation and reconciles only the files that are still pending', async () => {
  const { api: uploads, props: screen } = world(true);
  const [a, b, c] = [pendingFile('a'), pendingFile('b'), pendingFile('c')];
  vi.mocked(uploads.list).mockResolvedValue(list(a, b, c));
  vi.mocked(uploads.complete)
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce({ ...refusal, code: 'UPLOAD_INCOMPLETE' })
    .mockResolvedValueOnce({ ...refusal, code: 'REFERENCE_SCAN_UNAVAILABLE' });
  vi.mocked(uploads.parts).mockResolvedValueOnce({ ...refusal, code: 'MEDIA_STORE_OFF' });
  const page = await mount(<ReferencesScreen {...screen} />);
  await press(page, 'Finish');
  expect(page.text()).toContain('Try again.');
  await resumeFile(page, pdf(a.originalName));
  await press(page, 'Upload');
  expect(uploads.parts).not.toHaveBeenCalled();
  await press(page, 'Retry upload');
  expect(uploads.parts).toHaveBeenCalledWith('a');
  await press(page, 'Cancel resume');
  await page.click('[data-reference="b"] [data-reference-finish] button');
  expect(page.text()).not.toMatch(/Try again|Retry/iu);
  expect(page.all('[data-reference-finish]')).toHaveLength(1);
  expect(page.all('[data-reference-remove]')).toHaveLength(3);
  vi.mocked(uploads.list).mockResolvedValue(list({ ...b, status: 'ready' }, a));
  await page.click('[data-reference="c"] [data-reference-remove] button');
  await press(page, 'Remove file');
  expect(page.find('[data-reference="b"]')?.textContent).toContain('Download');
  expect(page.find('[data-reference="b"]')?.textContent).not.toMatch(/unavailable|not available/iu);
  expect(page.find('[data-reference="a"]')?.textContent).toContain('Upload unavailable');
  expect(page.text()).not.toMatch(/Finish|Resume upload/u);
  vi.mocked(uploads.list).mockResolvedValue(list(b));
  await page.click('[data-reference="a"] [data-reference-remove] button');
  await press(page, 'Remove file');
  expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', false);
});
