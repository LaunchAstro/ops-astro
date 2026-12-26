// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { referencesApi } from '../../apps/web/src/screens/brand-voice/references/api.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { UploadPanel } from '../../apps/web/src/screens/brand-voice/references/UploadPanel.tsx';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { scanReference } from '../acceptance/reference-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { clientPerson } from '../records/brand-voice-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { readOwnedReferences } from '../../packages/core-records/src/voice/references.ts';
import { mount } from '../surfaces/mount.tsx';
import { until } from './brand-voice-screen-world.tsx';
import {
  chooseReference,
  pressReference,
  referencesClient,
  storeFetch,
} from './client-references-api-world.tsx';

useClientsWorld();
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', storeFetch);
  MEDIA_STORE.clock.now = new Date();
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
const test = it.skipIf(serverUrl === undefined);

/** The client's files the scanner has not judged yet. */
async function waitingFiles(clientId: string): Promise<readonly string[]> {
  const rows = await harness.world.db.admin.execute<{ id: string }>(
    `select id from public.client_references where client_id = $1 and status = 'waiting'`,
    [clientId],
  );
  return rows.map((row) => row.id);
}

test('the mounted uploader sends signed parts through the real API and saves a note', async () => {
  const client = await freshClient('Made-up reference upload');
  const person = await clientPerson(client.id);
  const operations = referencesClient(person.token);
  const api = referencesApi(operations, client.id);
  const done = vi.fn();
  const page = await mount(
    <UploadPanel
      api={api}
      resume={null}
      newOperationId={() => operations.newOperationId()}
      onChanged={() => {}}
      onDone={done}
    />,
  );
  await chooseReference(page, 'made-up-writing.pdf');
  await pressReference(page, '', 'Upload');
  await until('the real upload completes', () => done.mock.calls.length === 1);
  const rows = () =>
    harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
      readOwnedReferences(tx, client.id, person.personId),
    );
  const [reference] = await rows();
  expect(reference).toMatchObject({ originalName: 'made-up-writing.pdf', status: 'waiting' });
  if (reference === undefined) throw new Error('No uploaded reference');
  expect(
    await api.annotate(
      reference.referenceId,
      'likes',
      'Concrete examples',
      operations.newOperationId(),
    ),
  ).toMatchObject({ ok: true });
  expect((await rows())[0]?.likes).toBe('Concrete examples');
});

// eslint-disable-next-line max-lines-per-function -- one client's visit, step after step
test('a client uploads two files, annotates, reloads and confirms removal over the real API', async () => {
  const client = await freshClient('Made-up reference screen');
  const person = await clientPerson(client.id);
  const operations = referencesClient(person.token);
  expect(await referencesApi(operations, client.id).list()).toMatchObject({
    ok: true,
    value: { clientId: client.id, references: [] },
  });
  const props = {
    client: operations,
    clientId: client.id,
    grantKey: `alpha:${person.personId}`,
    storage: sessionStorage,
  };
  let page = await mount(<ReferencesScreen {...props} />);
  await until(
    'the reference upload input is drawn',
    () => page.find('input[type="file"]') !== null,
  );
  await chooseReference(page, 'made-up-first.pdf');
  await pressReference(page, '', 'Upload');
  await until('the first is being checked', () => page.all('[data-reference-check]').length === 1);
  expect(page.all('[data-reference-download]')).toHaveLength(0);
  const [first] = await waitingFiles(client.id);
  await scanReference(harness.world.db.admin, String(first));
  await chooseReference(page, 'made-up-second.pdf');
  await pressReference(page, '', 'Upload');
  await until(
    'the first is ready beside the second',
    () => page.all('[data-reference]').length === 2,
  );
  expect(page.all('[data-reference-download]')).toHaveLength(1);
  expect(page.all('[data-reference-check]')).toHaveLength(1);
  const [second] = await waitingFiles(client.id);
  await scanReference(harness.world.db.admin, String(second), 'virus');
  await page.type('[data-reference] textarea', 'Keep the concrete examples');
  await until(
    'the note saves',
    () => page.find('[data-reference] [role="status"]')?.textContent === 'Saved',
  );
  await page.unmount();
  page = await mount(<ReferencesScreen {...props} />);
  await until('both files reload', () => page.all('[data-reference]').length === 2);
  expect(page.text()).toContain('made-up-first.pdf');
  expect(page.text()).toContain('made-up-second.pdf');
  expect(page.text()).toContain("This file didn't pass the virus check and was not kept.");
  expect(page.all('[data-reference-download]')).toHaveLength(1);
  expect((page.find('[data-reference] textarea') as HTMLTextAreaElement).value).toBe(
    'Keep the concrete examples',
  );
  await page.click('[data-reference-remove] button');
  await pressReference(page, '', 'Keep file');
  expect(page.all('[data-reference]')).toHaveLength(2);
  const objects = MEDIA_STORE.objects.size;
  await page.click('[data-reference-remove] button');
  await page.click('[data-reference-confirm] button');
  await until('the confirmed file disappears', () => page.all('[data-reference]').length === 1);
  expect(MEDIA_STORE.objects.size).toBe(objects - 1);
});
