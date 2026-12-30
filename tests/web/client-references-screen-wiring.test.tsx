// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import {
  buttonNamed,
  holdList,
  list,
  loseCompletion,
  missingPart,
  offline,
  pdf,
  press,
  reference,
  refusal,
  refusedStart,
  resumeFile,
  selectFile,
  world,
} from './client-references-screen-world.ts';
import { referenceDraftKey } from '../../apps/web/src/session/token.ts';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { MAX_REFERENCE_BYTES } from '../../apps/web/src/screens/brand-voice/references/upload.ts';
import { mount, settle } from '../surfaces/mount.tsx';

it.each([
  ['MEDIA_STORE_OFF', 'start', 'Uploads are not available yet.'],
  ['UPLOADS_PAUSED', 'start', 'Uploads are paused. Your files so far are safe.'],
  ['SCOPE_NOT_GRANTED', 'start', "You don't have permission to upload reference files."],
  ['CLIENT_ARCHIVED', 'start', 'This client is archived.'],
  ['NOT_FOUND', 'start', 'The upload or its client could not be found.'],
  ['NOT_FOUND', 'replay', 'The upload or its client could not be found.'],
] as const)('explains %s at %s without offering a retry', async (code, step, message) => {
  const replay = step === 'replay';
  const { api, page, refresh } = await refusedStart(code, replay);
  expect(api.list).toHaveBeenCalledTimes(refresh ? 2 : 1);
  expect(page.text()).toContain(message);
  if (refresh) await refresh(list());
  expect(page.text()).toContain('No reference files yet.');
  expect(page.text()).toContain(reference.originalName);
  expect(page.text()).toContain(message);
  expect(page.text()).not.toContain(code);
  expect(page.text()).not.toMatch(/interrupted|retry|operator|Check pending files/iu);
  expect(api.start).toHaveBeenCalledTimes(replay ? 2 : 1);
  expect(buttonNamed(page, 'Upload')).toBeUndefined();
  expect(api.parts).not.toHaveBeenCalled();
  await selectFile(page, pdf('another.pdf'));
  expect(page.text()).not.toContain(message);
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', false);
  await press(page, 'Upload');
  const calls = vi.mocked(api.start).mock.calls;
  expect(calls).toHaveLength(replay ? 3 : 2);
  expect(calls.at(-1)?.[1]).not.toBe(calls[0]?.[1]);
  await press(page, 'Clear file');
  expect(page.text()).not.toContain('another.pdf');
  expect(page.text()).not.toContain(message);
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
});

it.each(['Finish', 'Upload'])(
  'keeps the other action idle while %s is in flight',
  async (first) => {
    const { api, props } = world(true, 'pending');
    let answer: (() => void) | undefined;
    const waiting = new Promise<typeof offline>((resolve) => {
      answer = () => resolve(offline);
    });
    vi.mocked(api[first === 'Finish' ? 'complete' : 'parts']).mockReturnValueOnce(waiting);
    const page = await mount(<ReferencesScreen {...props} />);
    await resumeFile(page);
    await press(page, first);
    const other = first === 'Finish' ? 'Upload' : 'Finish';
    expect(buttonNamed(page, other)).toHaveProperty('disabled', true);
    await act(() => answer?.());
    expect(buttonNamed(page, other)).toHaveProperty('disabled', false);
    expect(api.complete).toHaveBeenCalledTimes(first === 'Finish' ? 1 : 0);
  },
);

it.each(['Finish', 'Upload'])(
  'stops both controls after replaying %s until the list confirms the result',
  async (first) => {
    const { api, props } = world(true, 'pending');
    vi.mocked(api.complete).mockResolvedValueOnce(offline);
    const page = await mount(<ReferencesScreen {...props} />);
    await resumeFile(page);
    await press(page, first);
    const refresh = holdList(api);
    await press(page, first === 'Finish' ? 'Upload' : 'Finish');
    expect(page.text()).not.toMatch(/Finish|Resume upload|Retry upload|Download|Ready/u);
    expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
    await refresh(list(reference));
    expect(page.find('[data-reference]')?.textContent).toContain('Ready');
    expect(api.complete).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.complete).mock.calls[1]).toEqual(vi.mocked(api.complete).mock.calls[0]);
    expect(api.parts).toHaveBeenCalledTimes(first === 'Finish' ? 0 : 1);
  },
);

it.each([
  { resume: false, lost: 'offline' },
  { resume: false, lost: 'throw' },
  { resume: true, lost: 'offline' },
  { resume: true, lost: 'throw' },
])('recovers a committed upload after $lost with resume=$resume', async ({ resume, lost }) => {
  const { api, props } = world(true);
  const put = loseCompletion(api, resume, lost);
  const page = await mount(<ReferencesScreen {...props} />);
  if (resume) await press(page, 'Resume upload');
  await selectFile(page, pdf());
  await press(page, 'Upload');
  expect(api.complete).toHaveBeenCalledOnce();
  expect(page.text()).toContain('The upload was interrupted.');
  await press(page, 'Retry upload');
  expect(api.parts).toHaveBeenCalledOnce();
  expect(api.complete).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.complete).mock.calls[1]).toEqual(vi.mocked(api.complete).mock.calls[0]);
  expect(api.start).toHaveBeenCalledTimes(resume ? 0 : 1);
  expect(put).toHaveBeenCalledTimes(resume ? 0 : 1);
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(page.find('[data-reference-download] button')).toHaveProperty('disabled', false);
  expect(page.text()).not.toMatch(/Retry upload|Cancel resume|interrupted/u);
});

it('recovers the ready list after a replay without sending the upload again', async () => {
  const { api, props } = world(true);
  const put = loseCompletion(api, false, 'offline');
  const page = await mount(<ReferencesScreen {...props} />);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  vi.mocked(api.list).mockResolvedValueOnce(offline);
  await press(page, 'Retry upload');
  expect(page.text()).toContain('The reference files could not be read.');
  expect(buttonNamed(page, 'Retry upload')).toBeUndefined();
  await press(page, 'Try again');
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.parts).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledOnce();
  expect(api.complete).toHaveBeenCalledTimes(2);
  expect(api.list).toHaveBeenCalledTimes(3);
});

it('sends a missing part and makes a new completion after a recorded refusal', async () => {
  const { api, props } = world(true);
  vi.mocked(api.list).mockResolvedValueOnce(list());
  const put = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', put);
  vi.mocked(api.parts).mockResolvedValue(missingPart);
  let rejected: string | undefined;
  vi.mocked(api.complete).mockImplementation((_, id) => {
    rejected ??= id;
    return Promise.resolve(
      id === rejected ? { ...refusal, code: 'UPLOAD_INCOMPLETE' } : { ok: true, value: {} },
    );
  });
  const page = await mount(<ReferencesScreen {...props} />);
  await selectFile(page, pdf());
  await press(page, 'Upload');
  expect(put).toHaveBeenCalledOnce();
  await press(page, 'Retry upload');
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.parts).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenCalledTimes(2);
  expect(api.complete).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.complete).mock.calls[1]?.[1]).not.toBe(rejected);
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
});

it.each(['start', 'parts', 'complete'] as const)('retries %s on the same attempt', async (step) => {
  const { api, props } = world(true, 'pending');
  const operation = vi.mocked(api[step]);
  operation.mockResolvedValueOnce(offline).mockResolvedValueOnce(offline);
  if (step !== 'complete') vi.mocked(api.list).mockResolvedValueOnce(list());
  const page = await mount(<ReferencesScreen {...props} />);
  vi.mocked(api.list).mockResolvedValue(offline);
  if (step === 'complete') {
    await resumeFile(page, pdf('another.pdf'));
    expect(page.text()).toContain('Choose the same file to resume this upload.');
    expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
    expect(api.parts).not.toHaveBeenCalled();
    vi.mocked(api.parts).mockResolvedValueOnce(offline);
  }
  await selectFile(page, pdf());
  await press(page, 'Upload');
  if (step === 'complete') {
    expect(api.complete).not.toHaveBeenCalled();
    await press(page, 'Retry upload');
    expect(api.parts).toHaveBeenCalledTimes(2);
    expect(api.complete).toHaveBeenCalledOnce();
  }
  expect(page.text()).toContain('The upload was interrupted.');
  await press(page, 'Retry upload');
  expect(operation).toHaveBeenCalledTimes(2);
  expect(operation.mock.calls[1]).toEqual(operation.mock.calls[0]);
  vi.mocked(api.list).mockResolvedValue(list(reference));
  await press(page, 'Retry upload');
  expect(operation).toHaveBeenCalledTimes(3);
  expect(operation.mock.calls[2]).toEqual(operation.mock.calls[0]);
  expect(api.start).toHaveBeenCalledTimes({ start: 3, parts: 1, complete: 0 }[step]);
  expect(api.parts).toHaveBeenCalledTimes({ start: 1, parts: 3, complete: 2 }[step]);
  expect(page.find('[data-reference]')?.textContent).toContain('Ready');
  expect(buttonNamed(page, 'Cancel resume')).toBeUndefined();
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
});

it.each(['SCOPE_NOT_GRANTED', 'NOT_FOUND'] as const)('withdraws files on %s', async (code) => {
  const { api, props } = world(true, 'pending');
  const denied = { ...refusal, code };
  const missing = code === 'NOT_FOUND';
  const action = missing ? api.start : api.complete;
  vi.mocked(action).mockResolvedValue(denied);
  const page = await mount(<ReferencesScreen {...props} />);
  vi.mocked(api.list).mockResolvedValue(denied);
  if (missing) await selectFile(page, pdf('new.pdf'));
  await press(page, missing ? 'Upload' : 'Finish');
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(action).toHaveBeenCalledOnce();
  expect(page.find('[data-outcome="denied"]')).not.toBeNull();
  expect(page.find('[data-reference], input[type="file"]')).toBeNull();
  expect(page.text()).not.toMatch(/operator|SCOPE_NOT_GRANTED|NOT_FOUND|No reference files/iu);
});

it('mounts the teammate screen with Download and no file or note editing without the write key', async () => {
  const { api, props } = world(false);
  const page = await mount(<ReferencesScreen {...props} />);
  await settle();
  expect(
    page.all('input, textarea, select, [data-reference-remove], [data-reference-finish]'),
  ).toHaveLength(0);
  expect(page.text()).toContain('Preview.');
  expect(page.text()).toContain(reference.originalName);
  expect(page.text()).toContain(reference.likes);
  await page.click('[data-reference-download] button');
  expect(api.signRead).toHaveBeenCalledWith(reference.referenceId);
  expect(api.start).not.toHaveBeenCalled();
  expect(api.annotate).not.toHaveBeenCalled();
});

it('mounts the record brand-voice section with read-only reference notes and Download', async () => {
  const { api, props } = world(false);
  const page = await mount(
    <BrandVoiceSection client={props.client} clientId={props.clientId} grantKey={props.grantKey} />,
  );
  await settle();
  await settle();
  const section = page.find('[data-brand-voice] [data-record-references]');
  expect(section).not.toBeNull();
  expect(section?.textContent).toContain(reference.originalName);
  expect(section?.textContent).toContain(reference.likes);
  expect(
    section?.querySelectorAll('input, textarea, select, [data-reference-remove]'),
  ).toHaveLength(0);
  await page.click('[data-record-references] [data-reference-download] button');
  expect(api.signRead).toHaveBeenCalledWith(reference.referenceId);
  expect(api.annotate).not.toHaveBeenCalled();
});

it.each([
  { name: 'refused.exe', type: 'application/x-msdownload', bytes: 1, message: 'not supported' },
  {
    name: 'large.pdf',
    type: 'application/pdf',
    bytes: MAX_REFERENCE_BYTES + 1,
    message: 'larger than 25 MB',
  },
])('names the refusal for $name and disables Upload before any upload call', async (file) => {
  const { api, props } = world(true);
  const page = await mount(<ReferencesScreen {...props} />);
  await settle();
  await selectFile(page, new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
  expect(page.text()).toContain(file.message);
  expect(buttonNamed(page, 'Upload')).toHaveProperty('disabled', true);
  expect(api.start).not.toHaveBeenCalled();
  expect(api.parts).not.toHaveBeenCalled();
  expect(api.complete).not.toHaveBeenCalled();
});

it('offers the card Retry notes button only after a failed save and retries the kept intent', async () => {
  vi.useFakeTimers();
  const { api, props } = world(true);
  vi.mocked(api.annotate).mockResolvedValueOnce(offline);
  const page = await mount(<ReferencesScreen {...props} />);
  await settle();
  expect(page.text()).not.toContain('Retry notes');
  await page.type('textarea', 'Keep concrete examples');
  await act(() => vi.advanceTimersByTimeAsync(649));
  expect(api.annotate).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(page.text()).toContain('Not saved');
  expect(sessionStorage.getItem(referenceDraftKey('alpha'))).toContain('Keep concrete examples');
  await press(page, 'Retry notes');
  expect(api.annotate).toHaveBeenCalledTimes(2);
  const calls = vi.mocked(api.annotate).mock.calls;
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0]?.slice(0, 3)).toEqual([reference.referenceId, 'likes', 'Keep concrete examples']);
  expect(page.text()).not.toContain('Retry notes');
  expect(page.text()).toContain('Saved');
});
