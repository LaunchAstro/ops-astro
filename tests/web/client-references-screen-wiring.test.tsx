// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { pathOf } from '../../packages/core-wire/src/index.ts';
import { questionnaireView } from '../../packages/core-commands/src/reads/questionnaire-read.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { referenceDraftKey } from '../../apps/web/src/session/token.ts';
import { BrandVoiceSection } from '../../apps/web/src/screens/clients/brand-voice-section.tsx';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import {
  referencesApi,
  type ReferencesApi,
  type ReferenceSummary,
} from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { MAX_REFERENCE_BYTES } from '../../apps/web/src/screens/brand-voice/references/upload.ts';
import { mount, settle } from '../surfaces/mount.tsx';

// The backend port is a stand-in here; these cases prove the mounted wiring, not API acceptance.
vi.mock('../../apps/web/src/screens/brand-voice/references/api.ts', async (original) => ({
  ...(await original<typeof import('../../apps/web/src/screens/brand-voice/references/api.ts')>()),
  referencesApi: vi.fn(),
}));

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const reference: ReferenceSummary = {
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

function world(writes: boolean) {
  const api: ReferencesApi = {
    list: vi
      .fn()
      .mockResolvedValue({ ok: true, value: { clientId: CLIENT, references: [reference] } }),
    start: vi.fn(),
    parts: vi.fn(),
    complete: vi.fn(),
    annotate: vi.fn().mockResolvedValue({ ok: true, value: {} }),
    signRead: vi.fn().mockResolvedValue({ unavailable: true, because: 'offline' }),
    remove: vi.fn(),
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
  vi.useRealTimers();
  sessionStorage.clear();
  vi.clearAllMocks();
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
  const input = page.find('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('No upload input');
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([new Uint8Array(file.bytes)], file.name, { type: file.type })],
  });
  await act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(page.text()).toContain(file.message);
  const upload = page.find('input[type="file"]')?.closest('.card')?.querySelector('button');
  expect(upload).toBeInstanceOf(HTMLButtonElement);
  expect((upload as HTMLButtonElement).disabled).toBe(true);
  expect(api.start).not.toHaveBeenCalled();
  expect(api.parts).not.toHaveBeenCalled();
  expect(api.complete).not.toHaveBeenCalled();
});

it('offers the card Retry notes button only after a failed save and retries the kept intent', async () => {
  vi.useFakeTimers();
  const { api, props } = world(true);
  vi.mocked(api.annotate)
    .mockResolvedValueOnce({ unavailable: true, because: 'offline' })
    .mockResolvedValue({ ok: true, value: {} });
  const page = await mount(<ReferencesScreen {...props} />);
  await settle();
  expect(page.text()).not.toContain('Retry notes');
  await page.type('textarea', 'Keep concrete examples');
  await act(() => vi.advanceTimersByTimeAsync(649));
  expect(api.annotate).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(page.text()).toContain('Not saved');
  expect(sessionStorage.getItem(referenceDraftKey('alpha'))).toContain('Keep concrete examples');
  const retry = page.all('button').find((button) => button.textContent === 'Retry notes');
  if (!(retry instanceof HTMLButtonElement)) throw new Error('No Retry notes button');
  await act(() => retry.click());
  expect(api.annotate).toHaveBeenCalledTimes(2);
  const calls = vi.mocked(api.annotate).mock.calls;
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0]?.slice(0, 3)).toEqual([reference.referenceId, 'likes', 'Keep concrete examples']);
  expect(page.text()).not.toContain('Retry notes');
  expect(page.text()).toContain('Saved');
});
