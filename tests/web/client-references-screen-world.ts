// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { act, createElement } from 'react';
import { afterEach, expect, vi } from 'vitest';
import { pathOf } from '../../packages/core-wire/src/index.ts';
import { questionnaireView } from '../../packages/core-commands/src/reads/questionnaire-read.ts';
import { OperationsClient, type WireRefusal } from '../../apps/web/src/operations/client.ts';
import {
  referencesApi,
  type ReferencesApi,
  type ReferenceSummary,
} from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';

// The backend port is a stand-in here; these cases prove the mounted wiring, not API acceptance.
vi.mock('../../apps/web/src/screens/brand-voice/references/api.ts', async (original) => ({
  ...(await original<typeof import('../../apps/web/src/screens/brand-voice/references/api.ts')>()),
  referencesApi: vi.fn(),
}));

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
export const reference: ReferenceSummary = {
  referenceId: 'made-up-reference',
  clientId: CLIENT,
  originalName: 'made-up-example.pdf',
  type: 'application/pdf',
  byteCount: 12,
  status: 'ready',
  uploadedBy: 'made-up-person',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Plain language',
  dislikes: '',
  desiredChanges: '',
};

export const pendingFile = (referenceId: string): ReferenceSummary => ({
  ...reference,
  referenceId,
  originalName: `${referenceId}.pdf`,
  status: 'pending',
});

const questionnaire = questionnaireView({
  clientId: CLIENT,
  archived: false,
  version: 'made-up-release',
  recordId: 'made-up-record',
  revision: 1,
  answers: {},
  earlier: [],
  unmapped: [],
});

export const list = (...references: ReferenceSummary[]) =>
  ({ ok: true, value: { clientId: CLIENT, uploads: 'open', references } }) as const;
export const refusal = { refused: true, names: [], fixes: ['Operator detail'] } as const;
export const storeOff = { ...refusal, code: 'MEDIA_STORE_OFF' } as const;
export const offline = { unavailable: true, because: 'offline' } as const;

export function holdList(api: ReferencesApi) {
  type Answer = Awaited<ReturnType<ReferencesApi['list']>>;
  let reply: ((answer: Answer) => void) | undefined;
  const reading = new Promise<Answer>((resolve) => {
    reply = resolve;
  });
  vi.mocked(api.list).mockReturnValueOnce(reading);
  return (answer: Answer) => act(() => Promise.resolve(reply?.(answer)));
}

export const started = (referenceId: string) =>
  ({ ok: true, value: { referenceId, partBytes: reference.byteCount } }) as const;
export const heldPart = {
  ok: true,
  value: {
    partBytes: reference.byteCount,
    held: [{ partNumber: 1, byteCount: reference.byteCount }],
    signed: [],
  },
} as const;

export function world(writes: boolean, status: ReferenceSummary['status'] = 'ready') {
  const api: ReferencesApi = {
    list: vi.fn().mockResolvedValue(list({ ...reference, status })),
    start: vi.fn().mockResolvedValue(started(reference.referenceId)),
    parts: vi.fn().mockResolvedValue(heldPart),
    complete: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    annotate: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    signRead: vi.fn().mockResolvedValue(offline),
    remove: vi.fn().mockResolvedValue({ ok: true, value: {} }),
  };
  vi.mocked(referencesApi).mockReturnValue(api);
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    sessionId: 'made-up-session',
    fetch: (input) => {
      const address = String(input);
      if (address.endsWith(pathOf('session.capabilities')))
        return Promise.resolve(
          Response.json({
            grants: [{ collection: 'questionnaire', action: writes ? 'write' : 'read' }],
          }),
        );
      if (address.endsWith(pathOf('questionnaire.get')))
        return Promise.resolve(Response.json(questionnaire));
      throw new Error(`Unexpected read: ${address}`);
    },
  });
  return {
    api,
    props: { client, clientId: CLIENT, grantKey: 'alpha:made-up-reader', storage: sessionStorage },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
  vi.clearAllMocks();
});

export const pdf = (name = reference.originalName) =>
  new File(['%PDF-1234567'], name, { type: reference.type });
const digest = () => Promise.resolve(new ArrayBuffer(32));

export async function selectFile(page: Mounted, file: File | null) {
  vi.stubGlobal('crypto', { randomUUID, subtle: { digest } });
  const input = page.find('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('No upload input');
  Object.defineProperty(input, 'files', { configurable: true, value: file ? [file] : [] });
  await act(() => Promise.resolve(input.dispatchEvent(new Event('change', { bubbles: true }))));
}

export const buttonNamed = (page: Mounted, label: string) =>
  page.all('button').find((node) => node.textContent === label);

export async function press(page: Mounted, label: string) {
  const control = buttonNamed(page, label);
  if (!(control instanceof HTMLButtonElement)) throw new Error(`No ${label} button`);
  await act(() => Promise.resolve(control.click()));
}

export async function resumeFile(page: Mounted, file = pdf()) {
  await press(page, 'Resume upload');
  await selectFile(page, file);
}

const signedPart = {
  partNumber: 1,
  method: 'PUT',
  url: 'https://store.test/1',
  expiresAt: '2099-01-01T00:00:00Z',
} as const;

export const missingPart = {
  ok: true,
  value: { partBytes: reference.byteCount, held: [], signed: [signedPart] },
} as const;

export function loseCompletion(api: ReferencesApi, resume: boolean, lost: string) {
  const { referenceId, byteCount: partBytes } = reference;
  const pending = { ...reference, status: 'pending' } as const;
  let committed: string | undefined;
  const put = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal('fetch', put);
  vi.mocked(api.list)
    .mockResolvedValueOnce(resume ? list(pending) : list())
    .mockImplementation(() => Promise.resolve(list(committed ? reference : pending)));
  vi.mocked(api.parts).mockImplementation(() => {
    if (committed) return Promise.resolve({ ...refusal, code: 'UPLOAD_NOT_OPEN' });
    const held = resume ? [{ partNumber: 1, byteCount: partBytes }] : [];
    return Promise.resolve({ ok: true, value: { partBytes, held, signed: [signedPart] } });
  });
  vi.mocked(api.complete).mockImplementation((id, operationId) => {
    if (committed === operationId)
      return Promise.resolve({ ok: true, value: { detail: { referenceId, status: 'ready' } } });
    if (id !== referenceId || (!resume && put.mock.calls.length === 0))
      return Promise.resolve({ ...refusal, code: 'UPLOAD_INCOMPLETE' });
    committed = operationId;
    if (lost === 'throw') throw new TypeError('Connection dropped');
    return Promise.resolve(offline);
  });
  return put;
}

export function delay<T>(value: T) {
  let release: (() => void) | undefined;
  const reply = new Promise<T>((resolve) => {
    release = () => resolve(value);
  });
  return { reply, send: () => act(() => Promise.resolve(release?.())) };
}

export async function resumeDuringRemoval(action: 'Upload' | 'Finish') {
  const { api, props } = world(true, 'pending');
  const pending = { ...reference, status: 'pending' } as const;
  vi.mocked(api.list).mockResolvedValueOnce(list(pending, pendingFile('other')));
  const transfer = delay(new Response());
  const lost = delay(offline);
  const put = vi.fn().mockReturnValue(transfer.reply);
  vi.stubGlobal('fetch', put);
  vi.mocked(api.parts).mockResolvedValueOnce(missingPart);
  vi.mocked(api.complete).mockReturnValueOnce(lost.reply);
  const page = await mount(createElement(ReferencesScreen, props));
  await resumeFile(page);
  await press(page, action);
  expect(put).toHaveBeenCalledTimes(action === 'Upload' ? 1 : 0);
  expect(buttonNamed(page, 'Cancel resume')).toHaveProperty('disabled', true);
  const removed = holdList(api);
  await page.click('[data-reference="other"] [data-reference-remove] button');
  await press(page, 'Remove file');
  expect(api.remove).toHaveBeenCalledExactlyOnceWith('other', expect.any(String));
  expect(api.list).toHaveBeenCalledTimes(2);
  if (action === 'Upload') {
    expect(api.complete).not.toHaveBeenCalled();
    await transfer.send();
  }
  expect(api.complete).toHaveBeenCalledOnce();
  vi.mocked(api.list).mockResolvedValue(list(reference));
  await lost.send();
  expect(buttonNamed(page, 'Cancel resume')).toHaveProperty('disabled', false);
  expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', true);
  expect(buttonNamed(page, 'Resume upload')).toHaveProperty('disabled', true);
  return { page, api, put, removed };
}

export async function newlyListed(step: 'parts' | 'start') {
  const { api, props } = world(true, 'pending');
  vi.mocked(api.list).mockResolvedValueOnce(list(pendingFile('other')));
  const lost = delay(offline);
  vi.mocked(api[step]).mockReturnValueOnce(lost.reply);
  const page = await mount(createElement(ReferencesScreen, props));
  await selectFile(page, pdf());
  await press(page, 'Upload');
  await press(page, 'Remove');
  await press(page, 'Remove file');
  expect(api.remove).toHaveBeenCalledExactlyOnceWith('other', expect.any(String));
  expect(page.find('[data-reference]')?.textContent).toContain(reference.originalName);
  await press(page, 'Finish');
  expect(api.complete).not.toHaveBeenCalled();
  expect(buttonNamed(page, 'Remove')).toHaveProperty('disabled', true);
  await lost.send();
  expect(buttonNamed(page, 'Finish')).toHaveProperty('disabled', false);
  expect(buttonNamed(page, 'Remove')).toHaveProperty('disabled', false);
  return { api, page };
}

export async function listedRetry(...others: ReferenceSummary[]) {
  const { api: uploads, props: screen } = world(true, 'pending');
  vi.mocked(uploads.list)
    .mockResolvedValueOnce(list({ ...reference, referenceId: 'other' }, ...others))
    .mockResolvedValue(list(...others, { ...reference, status: 'pending' }));
  vi.mocked(uploads.parts).mockResolvedValueOnce(missingPart);
  const put = vi.fn().mockRejectedValue(new TypeError('Lost reply after storing the part'));
  vi.stubGlobal('fetch', put);
  const page = await mount(createElement(ReferencesScreen, screen));
  await selectFile(page, pdf());
  await press(page, 'Upload');
  expect(put).toHaveBeenCalledOnce();
  expect(buttonNamed(page, 'Retry upload')).toHaveProperty('disabled', false);
  await press(page, 'Remove');
  await press(page, 'Remove file');
  return { uploads, page, put };
}

export async function refusedStart(code: WireRefusal['code'], replay: boolean) {
  const { api, props } = world(true);
  vi.mocked(api.list).mockResolvedValue(list());
  vi.mocked(api.start).mockResolvedValue({ ...refusal, code });
  if (replay) vi.mocked(api.start).mockResolvedValueOnce(offline);
  const page = await mount(createElement(ReferencesScreen, props));
  await selectFile(page, pdf());
  const refresh = code === 'SCOPE_NOT_GRANTED' || code === 'NOT_FOUND' ? holdList(api) : null;
  await press(page, 'Upload');
  if (replay) {
    await press(page, 'Retry upload');
    expect(vi.mocked(api.start).mock.calls[1]).toEqual(vi.mocked(api.start).mock.calls[0]);
  }
  return { api, page, refresh };
}
