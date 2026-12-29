// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// An installation without a file store says so when the References page opens, and offers no file
// to choose (#4003). Files and notes that are there stay readable.
//
// Red before this change: the page offers "Choose a file" and says no only once one was sent.
import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ReferencesScreen } from '../../apps/web/src/screens/brand-voice/references/Screen.tsx';
import { pathOf } from '../../packages/core-wire/src/index.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const CLIENT = '7a3c1f0e-0000-4000-8000-000000000001';
const OFF = 'Uploads are not available yet.';
const PAUSED = 'Uploads are paused. Your files so far are safe.';
const file = (referenceId: string, status: string) => ({
  referenceId,
  clientId: CLIENT,
  originalName: `${referenceId}.pdf`,
  type: 'application/pdf',
  byteCount: 12,
  digest: `sha256:${'a'.repeat(64)}`,
  status,
  uploadedBy: 'made-up-person',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Plain language',
  dislikes: '',
  desiredChanges: '',
});

let page: Mounted | undefined;
afterEach(async () => {
  await page?.unmount();
  page = undefined;
  sessionStorage.clear();
});

/** The page of a client who may write, over a server that answers the list with `said`. */
async function opened(
  said: Readonly<Record<string, unknown>>,
  references: readonly unknown[] = [],
): Promise<Mounted> {
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (input) => {
      const address = String(input);
      if (address.endsWith(pathOf('session.capabilities')))
        return Promise.resolve(
          Response.json({ grants: [{ collection: 'questionnaire', action: 'write' }] }),
        );
      if (address.endsWith(pathOf('reference.list')))
        return Promise.resolve(Response.json({ ok: true, clientId: CLIENT, ...said, references }));
      throw new Error(`Unexpected request: ${address}`);
    },
  });
  page = await mount(
    <ReferencesScreen
      client={client}
      clientId={CLIENT}
      grantKey="alpha:made-up-reader"
      storage={sessionStorage}
    />,
  );
  await settle();
  return page;
}

const buttons = (view: Mounted): readonly (string | null)[] =>
  view.all('button').map((button) => button.textContent);

it('says from the start that uploads are off and offers no file to choose', async () => {
  const view = await opened({ uploads: 'off' });
  expect(view.find('[data-uploads="off"]')?.textContent).toBe(OFF);
  expect(view.find('input[type="file"]')).toBeNull();
  expect(view.text()).not.toContain('Choose a file');
  expect(buttons(view)).toEqual([]);
  expect(view.text()).toContain('No reference files yet.');
});

it('keeps the files and notes that are there while uploads are off', async () => {
  const view = await opened({ uploads: 'off' }, [file('ready', 'ready'), file('begun', 'pending')]);
  expect(view.text()).toContain('ready.pdf');
  expect(view.find('[data-reference="ready"] textarea')).toHaveProperty('value', 'Plain language');
  expect(view.find('[data-reference="ready"] [data-reference-download] button')).toHaveProperty(
    'disabled',
    false,
  );
  // A begun upload can be removed; going on with it would ask for its file again.
  expect(view.find('[data-reference="begun"] [data-reference-remove] button')).not.toBeNull();
  expect(buttons(view)).not.toContain('Resume upload');
  expect(view.find('input[type="file"]')).toBeNull();
});

it('offers no new file while uploads are paused either, and says it is a pause', async () => {
  const view = await opened({ uploads: 'paused' });
  expect(view.find('[data-uploads="paused"]')?.textContent).toBe(PAUSED);
  expect(view.find('input[type="file"]')).toBeNull();
});

it.each([
  ['says uploads are open', { uploads: 'open' }],
  ['does not name their state, as an older one', {}],
])('offers a file as before when the server %s', async (_, said) => {
  const view = await opened(said, [file('begun', 'pending')]);
  expect(view.text()).toContain('Choose a file');
  expect(view.find('input[type="file"]')).toHaveProperty('disabled', false);
  expect(buttons(view)).toContain('Resume upload');
  expect(view.text()).not.toContain(OFF);
});
