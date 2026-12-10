// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { withMediaStore, withReferenceScanner } from '../../packages/core-commands/src/index.ts';
import { grantTo } from '../commands/fixture.ts';
import { asLogin, readAs, w } from '../access/c39-c-world.ts';
import {
  c,
  clientWithLogin,
  codeOf,
  noDatabase,
  useClientLoginWorld,
} from '../access/client-ai-permission-world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { PDF, PASS_SCAN, startBody } from './client-references-world.ts';

useClientLoginWorld();

it.skipIf(noDatabase)(
  'an enrolled client downloads its owned reference until its client login is revoked',
  async () => {
    const at = await clientWithLogin();
    const command = (name: string, body: Readonly<Record<string, unknown>>) =>
      withMediaStore(MEDIA_STORE, () => asLogin(at.login, at.business, name, body));
    const read = (name: string, body: Readonly<Record<string, unknown>>) =>
      withMediaStore(MEDIA_STORE, () => readAs(at.login, at.business, name, body));
    await w.db.app.withBusiness(at.business, async (tx) => {
      await grantTo(
        tx,
        c.admin,
        'write',
        { kind: 'party', id: at.clientId },
        false,
        'questionnaire',
      );
    });
    const setupCommand = (name: string, body: Readonly<Record<string, unknown>>) =>
      withMediaStore(MEDIA_STORE, () => asLogin(c.admin, at.business, name, body));
    const opened = await setupCommand('reference.upload_start', startBody(at.clientId));
    expect(codeOf(opened)).toBe('applied');
    if ('refused' in opened) throw new Error('Client upload refused');
    const referenceId = String(opened.detail['referenceId']);
    const parts = opened.detail['parts'] as readonly { url: string }[];
    expect(parts).toHaveLength(1);
    expect(MEDIA_STORE.send('PUT', parts[0]!.url, PDF).status).toBe(200);
    const completed = await withReferenceScanner(PASS_SCAN, () =>
      setupCommand('reference.upload_complete', { referenceId }),
    );
    expect(codeOf(completed)).toBe('applied');
    await w.db.admin.execute(
      `update public.client_references set uploaded_by_person_id = $2, uploaded_by_actor_id = $3 where id = $1`,
      [referenceId, at.login.personId, at.login.actorId],
    );
    expect(await read('reference.list', { clientId: at.clientId })).toMatchObject({
      references: [{ referenceId }],
    });
    const signed = await read('reference.sign_read', { referenceId });
    expect(signed).toHaveProperty('url');
    if (!('url' in signed) || typeof signed.url !== 'string')
      throw new Error('Client download refused');
    expect(MEDIA_STORE.send('GET', signed.url, new Uint8Array())).toEqual({
      status: 200,
      body: PDF,
    });
    expect(
      codeOf(await asLogin(c.admin, at.business, 'client_login.revoke', { clientId: at.clientId })),
    ).toBe('applied');
    const before = MEDIA_STORE.calls.length;
    const answers = await Promise.all([
      read('reference.list', { clientId: at.clientId }),
      read('reference.sign_read', { referenceId }),
      read('record.get', { recordId: at.clientId }),
      command('reference.remove', { referenceId }),
    ]);
    for (const answer of answers) {
      expect(codeOf(answer)).toBe('AUTH_ACCESS_ENDED');
      expect(JSON.stringify(answer)).not.toContain(referenceId);
      expect(JSON.stringify(answer)).not.toContain('X-Amz');
    }
    expect(MEDIA_STORE.calls).toHaveLength(before);
  },
);
