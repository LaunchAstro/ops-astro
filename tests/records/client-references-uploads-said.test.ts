// SPDX-License-Identifier: AGPL-3.0-only
//
// `reference.list` says whether a file can be sent (#4003, #4004): `off` where the installation has
// no store of its own for references, a store of review media alone being none, and else what the
// switch says. The files that are there are listed all the same. Off and paused by the switch, with
// a store: client-references-switch.
//
// Red before #4164: the list says nothing of uploads. Red with the review media's store asked
// instead of the references' own: the second line below says `open`.
import { expect, it } from 'vitest';
import { withMediaStore, withReferenceStore } from '../../packages/core-commands/src/index.ts';
import { asLogin, readAs } from '../access/c39-c-world.ts';
import {
  clientWithLogin,
  codeOf,
  noDatabase,
  useClientLoginWorld,
  w,
} from '../access/client-ai-permission-world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { landScan } from '../support/file-scans.ts';
import { PDF, startBody } from './client-references-world.ts';

useClientLoginWorld();

it.skipIf(noDatabase)(
  'the list says uploads are off without a store and open with one, and keeps its files',
  async () => {
    const at = await clientWithLogin();
    const command = (name: string, body: Readonly<Record<string, unknown>>) =>
      withReferenceStore(MEDIA_STORE, () => asLogin(at.login, at.business, name, body));
    const list = (store?: typeof MEDIA_STORE) =>
      withReferenceStore(store, () =>
        readAs(at.login, at.business, 'reference.list', { clientId: at.clientId }),
      );
    expect(await list()).toMatchObject({ uploads: 'off', references: [] });
    expect(await withMediaStore(MEDIA_STORE, () => list())).toMatchObject({ uploads: 'off' });
    expect(await list(MEDIA_STORE)).toMatchObject({ uploads: 'open', references: [] });

    const begun = await command('reference.upload_start', startBody(at.clientId));
    if ('refused' in begun) throw new Error('The upload was refused');
    const referenceId = String(begun.detail['referenceId']);
    const [part] = begun.detail['parts'] as readonly { readonly url: string }[];
    expect(MEDIA_STORE.send('PUT', String(part?.url), PDF).status).toBe(200);
    expect(codeOf(await command('reference.upload_complete', { referenceId }))).toBe('applied');
    // Nobody has checked it yet, so it is never said to be ready.
    expect(await list()).toMatchObject({
      uploads: 'off',
      references: [{ referenceId, status: 'waiting' }],
    });
    await landScan(w.db.admin, at.business, referenceId);
    expect(await list()).toMatchObject({
      uploads: 'off',
      references: [{ referenceId, status: 'ready' }],
    });
  },
);
