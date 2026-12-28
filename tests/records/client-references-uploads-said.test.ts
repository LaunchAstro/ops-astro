// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The reference list says whether a file can be sent, by the installation's store, and lists its files either way.
//
// `reference.list` says whether a file can be sent (#4003): `off` where the installation has no
// store, `open` where it has one. The files that are there are listed all the same.
//
// Red before this change: the list says nothing of uploads.
import { expect, it } from 'vitest';
import { withMediaStore, withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import { asLogin, readAs } from '../access/c39-c-world.ts';
import {
  clientWithLogin,
  codeOf,
  noDatabase,
  useClientLoginWorld,
} from '../access/client-ai-permission-world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { PDF, PASS_SCAN, startBody } from './client-references-world.ts';

useClientLoginWorld();

it.skipIf(noDatabase)(
  'the list says uploads are off without a store and open with one, and keeps its files',
  async () => {
    const at = await clientWithLogin();
    const command = (name: string, body: Readonly<Record<string, unknown>>) =>
      withReferenceScanner(PASS_SCAN, () =>
        withMediaStore(MEDIA_STORE, () => asLogin(at.login, at.business, name, body)),
      );
    const list = (store?: typeof MEDIA_STORE) =>
      withMediaStore(store, () =>
        readAs(at.login, at.business, 'reference.list', { clientId: at.clientId }),
      );
    expect(await list()).toMatchObject({ uploads: 'off', references: [] });
    expect(await list(MEDIA_STORE)).toMatchObject({ uploads: 'open', references: [] });

    const begun = await command('reference.upload_start', startBody(at.clientId));
    if ('refused' in begun) throw new Error('The upload was refused');
    const referenceId = String(begun.detail['referenceId']);
    const [part] = begun.detail['parts'] as readonly { readonly url: string }[];
    expect(MEDIA_STORE.send('PUT', String(part?.url), PDF).status).toBe(200);
    expect(codeOf(await command('reference.upload_complete', { referenceId }))).toBe('applied');
    expect(await list()).toMatchObject({
      uploads: 'off',
      references: [{ referenceId, status: 'ready' }],
    });
  },
);
