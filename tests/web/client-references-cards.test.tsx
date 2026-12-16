// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { pathOf } from '../../packages/core-wire/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
/* oxlint-disable max-lines-per-function -- related file-card behaviours share one describe block */
import { ReferencesList } from '../../apps/web/src/screens/brand-voice/references/References.tsx';
import type {
  ReferencesApi,
  ReferenceSummary,
} from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { mount } from '../surfaces/mount.tsx';
const row: ReferenceSummary = {
  referenceId: 'ref-a',
  clientId: 'client-a',
  originalName: 'example.pdf',
  type: 'application/pdf',
  byteCount: 12,
  status: 'ready',
  uploadedBy: 'person-a',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Plain language',
  dislikes: '',
  desiredChanges: '',
};
const api = (): ReferencesApi => ({
  list: vi.fn(),
  start: vi.fn(),
  parts: vi.fn(),
  complete: vi.fn(),
  annotate: vi.fn(),
  signRead: vi.fn().mockResolvedValue({ unavailable: true, because: 'offline' }),
  remove: vi.fn().mockResolvedValue({ ok: true, value: {} }),
});
const props = () => ({
  references: [row],
  api: api(),
  editable: true,
  storage: sessionStorage,
  storageKey: 'reference-cards',
  ownerKey: 'person-a',
  newOperationId: () => 'intent-a',
  onChanged: vi.fn(),
});

it.each(['write', 'read'])(
  'keeps ready files available beside an unfinished removal with %s access',
  async (action) => {
    const removing = {
      ...row,
      referenceId: 'ref-b',
      originalName: 'other.pdf',
      status: 'removing',
    };
    const removed: unknown[] = [];
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch: (url, init) => {
        const path = String(url);
        if (path.endsWith(pathOf('session.capabilities')))
          return Promise.resolve(
            Response.json({ grants: [{ collection: 'questionnaire', action }] }),
          );
        if (path.endsWith(pathOf('reference.list'))) {
          const references = removed.length === 0 ? [removing, row] : [row];
          return Promise.resolve(Response.json({ ok: true, clientId: row.clientId, references }));
        }
        if (!path.endsWith(pathOf('reference.remove'))) throw new Error('Unexpected operation');
        removed.push(JSON.parse(String(init?.body)));
        return Promise.resolve(Response.json({ detail: { removed: true } }));
      },
    });
    const page = await mount(
      <ReferencesScreen client={client} grantKey="reader" clientId={row.clientId} storage={null} />,
    );
    expect(page.find('[data-reference="ref-a"] [data-reference-download] button')).toBeTruthy();
    const card = page.find('[data-reference="ref-b"]');
    expect(card?.textContent).toContain('Removing');
    expect(
      card?.querySelector('textarea, select, [data-reference-download], [data-reference-finish]'),
    ).toBeNull();
    expect(card?.textContent).not.toContain('Resume upload');
    expect(card?.querySelectorAll('button')).toHaveLength(action === 'write' ? 1 : 0);
    if (action === 'write') {
      await page.click('[data-reference="ref-b"] [data-reference-remove] button');
      expect(removed).toHaveLength(0);
      await page.click('[data-reference-confirm] button');
      expect(removed).toEqual([{ referenceId: 'ref-b', operationId: expect.any(String) }]);
      expect(page.find('[data-reference="ref-b"]')).toBeNull();
      expect(page.find('[data-reference="ref-a"]')?.textContent).toContain('Ready');
    }
  },
);

async function finishDuringRecovery() {
  const a = { ...row, status: 'pending' } as const;
  const b = { ...row, referenceId: 'ref-b', originalName: 'other.pdf' };
  const list = (...references: ReferenceSummary[]) =>
    Response.json({ clientId: row.clientId, references });
  const reads = [list(a, b), new Response(null, { status: 503 }), list(a)];
  const read = vi.fn(() => Promise.resolve(reads.shift() ?? list(row)));
  let release: ((response: Response) => void) | undefined;
  const completion = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const finish = vi.fn(() => completion);
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (url) => {
      const path = String(url);
      if (path.endsWith(pathOf('session.capabilities')))
        return Promise.resolve(
          Response.json({ grants: [{ collection: 'questionnaire', action: 'write' }] }),
        );
      if (path.endsWith(pathOf('reference.list'))) return read();
      if (path.endsWith(pathOf('reference.remove'))) return Promise.resolve(Response.json({}));
      if (path.endsWith(pathOf('reference.upload_complete'))) return finish();
      throw new Error('Unexpected operation');
    },
  });
  const screen = { client, clientId: row.clientId, storage: null };
  const page = await mount(<ReferencesScreen {...screen} grantKey="reader" />);
  await page.click('[data-reference="ref-a"] [data-reference-finish] button');
  expect(finish).toHaveBeenCalledOnce();
  await page.click('[data-reference="ref-b"] [data-reference-remove] button');
  await page.click('[data-reference-confirm] button');
  expect(page.find('[data-reference]')).toBeNull();
  const reply = (body: unknown) => act(() => release?.(Response.json(body)));
  const changeReader = async () => {
    reads.push(list(a));
    await page.render(<ReferencesScreen {...screen} grantKey="another-reader" />);
  };
  return { page, reply, finish, changeReader, read };
}

it.each(['before', 'after'])('retains a Finish refusal %s list recovery', async (timing) => {
  const { page, reply, changeReader } = await finishDuringRecovery();
  const refusal = { refused: true, code: 'REFERENCE_SCAN_UNAVAILABLE' };
  if (timing === 'before') await reply(refusal);
  await page.click('[data-outcome="unavailable"] button');
  if (timing === 'after') {
    expect(page.find('[data-reference-finish] button')).toHaveProperty('disabled', true);
    await reply(refusal);
  }
  expect(page.find('[data-reference="ref-a"]')?.textContent).toContain('Upload unavailable');
  expect(page.text()).not.toMatch(/Finish|Resume upload|Retry/u);
  expect(page.find('[data-reference-remove] button')).toHaveProperty('disabled', false);
  await changeReader();
  expect(page.find('[data-reference-finish] button')).toHaveProperty('disabled', false);
});

it.each(['success', 'UPLOAD_NOT_OPEN'])('shows Ready for late Finish %s', async (outcome) => {
  const { page, reply, finish, read } = await finishDuringRecovery();
  await page.click('[data-outcome="unavailable"] button');
  expect(page.find('[data-reference-finish] button')).toHaveProperty('disabled', true);
  await reply(outcome === 'success' ? {} : { refused: true, code: outcome });
  expect(page.find('[data-reference="ref-a"]')?.textContent).toContain('Ready');
  expect(read).toHaveBeenCalledTimes(4);
  expect(page.find('[data-reference-download] button')).toHaveProperty('disabled', false);
  expect(page.text()).not.toMatch(/Pending|Finish|Resume upload/u);
  expect(finish).toHaveBeenCalledOnce();
});

it('ignores a late Finish after the reader changes', async () => {
  const { page, reply, changeReader, read } = await finishDuringRecovery();
  await changeReader();
  await reply({});
  expect(read).toHaveBeenCalledTimes(3);
  expect(page.find('[data-reference-finish] button')).toHaveProperty('disabled', false);
});

it.each([
  { operation: 'signRead', code: 'NOT_FOUND' },
  { operation: 'signRead', code: 'REFERENCE_NOT_READY' },
  { operation: 'remove', code: 'NOT_FOUND' },
  { operation: 'annotate', code: 'SCOPE_NOT_GRANTED' },
] as const)('checks the list once when $operation returns $code', async ({ operation, code }) => {
  const options = props();
  vi.mocked(options.api[operation]).mockResolvedValue({
    refused: true,
    code,
    names: [],
    fixes: ['Operator detail'],
  });
  const reference = operation === 'annotate' ? { ...row, status: 'pending' as const } : row;
  const page = await mount(<ReferencesList {...options} references={[reference]} />);
  if (operation === 'signRead') await page.click('[data-reference-download] button');
  if (operation === 'remove') {
    await page.click('[data-reference-remove] button');
    await page.click('[data-reference-confirm] button');
  }
  if (operation === 'annotate') {
    await page.type('textarea', 'Save an example');
    await page.click('[data-reference-finish] button');
    expect(options.api.complete).not.toHaveBeenCalled();
    sessionStorage.clear();
  }
  expect(options.api[operation]).toHaveBeenCalledOnce();
  expect(options.onChanged).toHaveBeenCalledOnce();
  expect(page.text()).not.toMatch(/NOT_FOUND|SCOPE_NOT_GRANTED|Operator detail/u);
});

it('checks an unfinished removal and uses a fresh request only after another confirmation', async () => {
  const options = {
    ...props(),
    newOperationId: vi.fn().mockReturnValueOnce('first').mockReturnValue('next'),
  };
  vi.mocked(options.api.remove).mockResolvedValueOnce({
    refused: true,
    code: 'STORE_REFUSED',
    names: [],
    fixes: ['Operator detail'],
  });
  const page = await mount(
    <ReferencesList {...options} references={[{ ...row, status: 'pending' }]} />,
  );
  await page.click('[data-reference-remove] button');
  await page.click('[data-reference-confirm] button');
  expect(options.onChanged).toHaveBeenCalledOnce();
  await page.render(<ReferencesList {...options} references={[{ ...row, status: 'removing' }]} />);
  expect(page.text()).toContain('Retry removal');
  expect(page.text()).not.toMatch(/Finish|Retry the notes|Operator detail|Remove file/u);
  await page.click('[data-reference-remove] button');
  expect(options.api.remove).toHaveBeenCalledOnce();
  await page.click('[data-reference-confirm] button');
  expect(vi.mocked(options.api.remove).mock.calls).toEqual([
    ['ref-a', 'first'],
    ['ref-a', 'next'],
  ]);
});

describe('Reference file cards', () => {
  it('removes a file only after the client confirms', async () => {
    const options = props();
    const page = await mount(<ReferencesList {...options} />);
    expect(page.text()).toContain('example.pdf');
    await page.click('[data-reference-remove] button');
    expect(options.api.remove).not.toHaveBeenCalled();
    await page.click('[data-reference-confirm] button');
    expect(options.api.remove).toHaveBeenCalledWith('ref-a', 'intent-a');
    expect(options.onChanged).toHaveBeenCalled();
  });
  it('shows files and notes with Download and no editor or remove in the teammate preview', async () => {
    const options = props();
    const page = await mount(<ReferencesList {...options} editable={false} />);
    expect(page.text()).toContain('Plain language');
    expect(page.text()).toContain('Download');
    expect(page.all('textarea, [data-reference-remove], [data-reference-finish]')).toHaveLength(0);
    await page.click('[data-reference-download] button');
    expect(options.api.signRead).toHaveBeenCalledWith('ref-a');
    expect(options.api.annotate).not.toHaveBeenCalled();
  });
  it('offers Finish and Remove for an interrupted upload and never signs it', async () => {
    const options = props();
    const page = await mount(
      <ReferencesList {...options} references={[{ ...row, status: 'pending' }]} />,
    );
    expect(page.text()).toContain('Pending');
    expect(page.all('[data-reference-finish], [data-reference-remove]')).toHaveLength(2);
    expect(page.all('[data-reference-download] button')).toHaveLength(0);
  });
  it('drops a signed download that arrives after this tab signs out', async () => {
    const options = props();
    let finish: ((value: Awaited<ReturnType<ReferencesApi['signRead']>>) => void) | undefined;
    vi.mocked(options.api.signRead).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const page = await mount(<ReferencesList {...options} editable={false} />);
    await page.click('[data-reference-download] button');
    new SessionStore(null).clear();
    await act(() => {
      finish?.({
        ok: true,
        value: {
          referenceId: 'ref-a',
          url: 'https://store.test/download',
          method: 'GET',
          expiresAt: '2099-01-01T00:00:00Z',
        },
      });
    });
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });
});
