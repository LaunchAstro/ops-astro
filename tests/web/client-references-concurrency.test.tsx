// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import {
  buttonNamed,
  delay,
  heldPart,
  holdList,
  list,
  listedRetry,
  missingPart,
  newlyListed,
  offline,
  pdf,
  pendingFile,
  press,
  reference,
  refusal,
  resumeDuringRemoval,
  resumeFile,
  selectFile,
  started,
  world,
} from './client-references-screen-world.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { mount } from '../surfaces/mount.tsx';
const pending = { ...reference, status: 'pending' } as const;
const other = pendingFile('other');

it.each(['Upload', 'Finish'] as const)(
  'shows Ready after a lost %s reply and Cancel resume during a removal refresh',
  async (action) => {
    const { page, api, put, removed } = await resumeDuringRemoval(action);
    await press(page, 'Cancel resume');
    await removed(list(pending));
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
    expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.parts).toHaveBeenCalledTimes(action === 'Upload' ? 1 : 0);
    expect(api.complete).toHaveBeenCalledExactlyOnceWith(reference.referenceId, expect.any(String));
    expect(put).toHaveBeenCalledTimes(action === 'Upload' ? 1 : 0);
  },
);

it.each(['parts', 'complete'] as const)(
  'recovers a lost %s reply on replacement even if an older removal list arrives late',
  async (step) => {
    const { api, props } = world(true, 'pending');
    vi.mocked(api.list).mockResolvedValueOnce(list(other));
    const start = delay(started(reference.referenceId));
    vi.mocked(api.start).mockReturnValueOnce(start.reply);
    vi.mocked(api[step]).mockResolvedValueOnce(offline);
    const page = await mount(<ReferencesScreen {...props} />);
    await selectFile(page, pdf());
    await press(page, 'Upload');
    const removed = holdList(api);
    await press(page, 'Remove');
    await press(page, 'Remove file');
    expect(api.list).toHaveBeenCalledTimes(2);
    await start.send();
    expect(api.parts).toHaveBeenCalledOnce();
    await removed(list());
    expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
    await selectFile(page, pdf('replacement.pdf'));
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(page.find('[data-reference]')?.textContent).toContain(pending.originalName);
    expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', false);
    expect(page.text()).toContain('replacement.pdf');
    expect(api.start).toHaveBeenCalledOnce();
    if (step === 'complete') {
      vi.mocked(api.list).mockResolvedValue(list(reference));
      await press(page, 'Finish');
      const completions = vi.mocked(api.complete).mock.calls;
      expect(completions).toHaveLength(2);
      expect(completions[1]).toEqual(completions[0]);
      expect(page.text()).toContain('replacement.pdf');
    }
  },
);

it('keeps the panel uploading when another card offers Resume and allows an independent Finish', async () => {
  const { api, props } = world(true);
  vi.mocked(api.list).mockResolvedValueOnce(list(other));
  const parts = delay(offline);
  vi.mocked(api.parts).mockReturnValueOnce(parts.reply);
  const page = await mount(<ReferencesScreen {...props} />);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  await press(page, 'Resume upload');
  expect(page.text()).not.toContain('Resume other.pdf');
  expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', true);
  vi.mocked(api.list).mockResolvedValue(list({ ...other, status: 'ready' }, pending));
  await press(page, 'Finish');
  expect(api.complete).toHaveBeenCalledExactlyOnceWith('other', expect.any(String));
  await parts.send();
  expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
  expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', false);
});

it.each(['parts', 'start'] as const)(
  'protects a newly listed card through a lost %s reply and retry',
  async (step) => {
    const { api, page } = await newlyListed(step);
    vi.mocked(api.list).mockResolvedValue(list(reference));
    const parts = delay(heldPart);
    vi.mocked(api.parts).mockReturnValueOnce(parts.reply);
    await selectFile(page, pdf());
    await press(page, 'Retry original upload');
    expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', true);
    await parts.send();
    const starts = vi.mocked(api.start).mock.calls;
    expect(starts).toHaveLength(step === 'start' ? 2 : 1);
    if (step === 'start') expect(starts[1]).toEqual(starts[0]);
    expect(api.complete).toHaveBeenCalledOnce();
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  },
);

it.each([
  ['Ready', 'success'],
  ['Uploads are not available yet.', 'MEDIA_STORE_OFF'],
  ['Uploads are not available yet.', 'REFERENCE_SCAN_UNAVAILABLE'],
  ['Remove this pending file and upload a new copy.', 'REFERENCE_SCAN_FAILED'],
] as const)(
  'keeps "%s" after %s when the lost start identifies the file',
  async (message, code) => {
    const { api, page } = await newlyListed('start');
    if (code === 'success') vi.mocked(api.list).mockResolvedValue(list(reference));
    else vi.mocked(api.complete).mockResolvedValueOnce({ ...refusal, code });
    await press(page, 'Finish');
    expect(page.find('[data-reference]')?.textContent).toContain(message);
    expect(page.text()).not.toMatch(/Retry upload|interrupted/u);
    expect(api.start).toHaveBeenCalledOnce();
    await press(page, 'Check and resume');
    const starts = vi.mocked(api.start).mock.calls;
    expect(starts).toHaveLength(2);
    expect(starts[1]).toEqual(starts[0]);
    expect(api.parts).not.toHaveBeenCalled();
    expect(api.complete).toHaveBeenCalledOnce();
    expect(page.text()).toContain(message);
    expect(page.text()).not.toMatch(
      /interrupted|Retry upload|Check and resume|Leave file pending/u,
    );
  },
);

it('continues a lost start when a refused card with the same name has a different ID', async () => {
  const { api, page } = await newlyListed('start');
  vi.mocked(api.complete).mockResolvedValueOnce({ ...refusal, code: 'REFERENCE_SCAN_UNAVAILABLE' });
  await press(page, 'Finish');
  vi.mocked(api.start).mockResolvedValueOnce(started('new'));
  vi.mocked(api.list).mockResolvedValue(list(pending, { ...reference, referenceId: 'new' }));
  await press(page, 'Check and resume');
  expect(api.parts).toHaveBeenCalledExactlyOnceWith('new');
  expect(api.complete).toHaveBeenLastCalledWith('new', expect.any(String));
  expect(page.find('[data-reference="new"]')?.textContent).toContain('Ready');
  expect(page.text()).toContain('Upload unavailable');
});

it.each(['before', 'during'])(
  'replays a Finish reply lost %s start recovery without sending parts',
  async (timing) => {
    const { api, page } = await newlyListed('start');
    const lost = delay(offline);
    vi.mocked(api.complete).mockReturnValueOnce(lost.reply);
    await press(page, 'Finish');
    vi.mocked(api.list).mockResolvedValue(list(reference));
    if (timing === 'during') {
      await press(page, 'Retry upload');
      expect(api.complete).toHaveBeenCalledOnce();
    }
    await lost.send();
    await press(page, 'Retry upload');
    const calls = vi.mocked(api.complete).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(api.parts).not.toHaveBeenCalled();
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  },
);

it('refreshes a lost completion when switching from a listed retry to another card', async () => {
  const second = pendingFile('second');
  const { uploads, page, put } = await listedRetry(second);
  vi.mocked(uploads.complete).mockResolvedValueOnce(offline);
  await press(page, 'Retry upload');
  vi.mocked(uploads.list).mockResolvedValue(list(reference, second));
  await press(page, 'Resume upload');
  expect(page.text()).toContain('Resume second.pdf');
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(buttonNamed(page, 'Download')).toHaveProperty('disabled', false);
  expect(uploads.list).toHaveBeenCalledTimes(3);
  expect(uploads.start).toHaveBeenCalledOnce();
  expect(uploads.complete).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledOnce();
});

it.each(['ready', 'pending'] as const)(
  'explains a refused removal when the file stays %s',
  async (status) => {
    const { api, props } = world(true, status);
    vi.mocked(api.remove).mockResolvedValueOnce({ ...refusal, code: 'SCOPE_NOT_GRANTED' });
    const page = await mount(<ReferencesScreen {...props} />);
    await press(page, 'Remove');
    await press(page, 'Remove file');
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.remove).toHaveBeenCalledOnce();
    expect(page.find('[data-reference-confirm]')).toBeNull();
    expect(page.find('[data-reference]')?.textContent).toContain(
      "You don't have permission to remove this file.",
    );
    expect(page.text()).not.toMatch(/SCOPE_NOT_GRANTED|Operator detail/u);
    const action = status === 'ready' ? 'Download' : 'Finish';
    expect(buttonNamed(page, action)).toHaveProperty('disabled', false);
  },
);

it.each(['Retry original upload', 'Use selected file'])(
  'lets the client choose %s for two different files with the same name and size',
  async (choice) => {
    const { api, props } = world(true, 'pending');
    const put = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    vi.stubGlobal('fetch', put);
    vi.mocked(api.list).mockResolvedValueOnce(list());
    vi.mocked(api.parts).mockResolvedValueOnce(offline).mockResolvedValue(missingPart);
    const page = await mount(<ReferencesScreen {...props} />);
    await selectFile(page, pdf());
    await press(page, 'Upload');
    const { originalName, type } = reference;
    const replacement = new File(['%PDF-7654321'], originalName, { type });
    await selectFile(page, replacement);
    expect(buttonNamed(page, 'Upload')).toBeUndefined();
    expect(page.text()).toContain('same name');
    expect(api.start).toHaveBeenCalledOnce();
    const replace = choice === 'Use selected file';
    if (replace) {
      await press(page, choice);
      expect(page.find('[data-reference]')?.textContent).toContain('Pending');
      expect(api.start).toHaveBeenCalledOnce();
      vi.mocked(api.start).mockResolvedValue(started('new'));
    }
    const id = replace ? 'new' : reference.referenceId;
    vi.mocked(api.list).mockResolvedValue(
      replace ? list(pending, { ...reference, referenceId: id }) : list(reference),
    );
    await press(page, replace ? 'Upload' : choice);
    expect(api.start).toHaveBeenCalledTimes(replace ? 2 : 1);
    expect(api.complete).toHaveBeenCalledExactlyOnceWith(id, expect.any(String));
    expect(api.remove).not.toHaveBeenCalled();
    const body = put.mock.calls[0]?.[1]?.body;
    if (!(body instanceof ArrayBuffer)) throw new Error('Expected the uploaded file part');
    const expected = replace ? '%PDF-7654321' : '%PDF-1234567';
    expect([...new Uint8Array(body)]).toEqual([...new TextEncoder().encode(expected)]);
  },
);

it('replaces an earlier interruption with the Finish refusal until the pending file succeeds', async () => {
  const { uploads, page } = await listedRetry();
  vi.mocked(uploads.complete).mockResolvedValueOnce({ ...refusal, code: 'SCOPE_NOT_GRANTED' });
  await press(page, 'Finish');
  expect(page.text()).toContain("You don't have permission to upload reference files.");
  expect(page.text()).not.toContain('interrupted');
  vi.mocked(uploads.list).mockResolvedValue(list(reference));
  await press(page, 'Retry upload');
  expect(page.text()).not.toContain('permission');
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(uploads.start).toHaveBeenCalledOnce();
});

it.each(['Finish', 'Resume', 'New'])(
  'explains a refused %s and lets the client retry when the list still shows Pending',
  async (action) => {
    const { api, props } = world(true, 'pending');
    if (action === 'New') vi.mocked(api.list).mockResolvedValueOnce(list());
    const write = action === 'Resume' ? api.parts : api.complete;
    vi.mocked(write).mockResolvedValueOnce({ ...refusal, code: 'SCOPE_NOT_GRANTED' });
    const page = await mount(<ReferencesScreen {...props} />);
    if (action === 'Resume') await resumeFile(page);
    if (action === 'New') await selectFile(page, pdf());
    const reread = holdList(api);
    await press(page, action === 'Finish' ? 'Finish' : 'Upload');
    expect(page.find('[data-reference-finish] button:enabled')).toBeNull();
    await reread(list(pending));
    expect(page.text()).toContain("You don't have permission to upload reference files.");
    expect(page.text()).not.toMatch(/interrupted|SCOPE_NOT_GRANTED|Operator detail/u);
    expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', false);
    expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', false);
    expect(write).toHaveBeenCalledOnce();
    vi.mocked(api.list).mockResolvedValue(list(reference));
    await press(page, action === 'Finish' ? 'Finish' : 'Retry upload');
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
    expect(page.text()).not.toContain('permission');
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(api.start).toHaveBeenCalledTimes(action === 'New' ? 1 : 0);
    expect(write).toHaveBeenCalledTimes(2);
    const finishes = vi.mocked(api.complete).mock.calls;
    if (action !== 'Resume') expect(finishes[1]?.[1]).not.toBe(finishes[0]?.[1]);
  },
);
