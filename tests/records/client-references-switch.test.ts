// SPDX-License-Identifier: AGPL-3.0-only
//
// Uploads off and paused (#4004): every way to a new upload, and off to a link for one that was
// begun, is held, whether by a start, a resume, the replay of either or an import. What is
// uploaded already is finished, checked, listed, downloaded and removed all the same. And the
// store of clients' references opens nothing for review media.
//
// Red before this change: none of these commands asks the switch.
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { composeApi } from '../../apps/api/server.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/runtime-config.ts';
import { declarationOf, pathOf } from '../../packages/core-wire/src/index.ts';
import {
  ACCEPTANCE_ISSUER,
  bearer,
  call,
  personPath,
  serverUrl,
  type Answer,
} from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import {
  as,
  detailOf,
  harness,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { openUploads } from '../support/file-scans.ts';
import { testSignIn } from '../support/sign-in.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { file, prepare, upload } from './client-references-import-world.ts';
import {
  complete,
  PDF,
  referenceClient,
  rows,
  scan,
  send,
  start,
  startBody,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

type State = 'off' | 'paused';
const CLOSE: Readonly<Record<State, string>> = {
  off: `select ops.set_file_uploads(false, 'test operator', null)`,
  paused: `update ops.file_scanner set seen_at = clock_timestamp() - interval '25 hours'`,
};
const close = async (state: State): Promise<void> => {
  await harness.world.db.admin.execute(CLOSE[state]);
};

beforeEach(async () => {
  if (serverUrl !== undefined) await openUploads(harness.world.db.admin);
});

const asTia = (path: string, body: Readonly<Record<string, unknown>>): Promise<Answer> =>
  as(path, body, tiaToken);
const linksIn = (answer: Answer): boolean => answer.text.includes('X-Amz');
const NEW = { off: 'MEDIA_STORE_OFF', paused: 'UPLOADS_PAUSED' } as const;
const BEGUN = { off: 'MEDIA_STORE_OFF', paused: 'ok' } as const;

test.each(['off', 'paused'] as const)(
  'uploads %s: no new upload by a start or an import, and a begun one only while it is a pause',
  async (state) => {
    const clientId = await referenceClient();
    await grantAtClient(tia, clientId, 'questionnaire', 'read');
    const begun = await start(clientId);
    const resume = { operationId: randomUUID(), referenceId: begun.referenceId };
    expect((await asTia('/reference/upload_parts', resume)).code).toBe('ok');
    const staged = file(clientId);
    const preparing = {
      operationId: randomUUID(),
      phase: 'prepare',
      clientId,
      files: [staged],
      apply: true,
    };
    expect((await as('/reference/import', preparing)).code).toBe('ok');
    await close(state);

    expect((await asTia('/reference/list', { clientId })).body).toMatchObject({ uploads: state });
    const calls = MEDIA_STORE.calls.length;
    const refused = await asTia('/reference/upload_start', startBody(clientId));
    expect(refused.code).toBe(NEW[state]);
    const fresh = file(clientId);
    expect(detailOf(await prepare(clientId, [fresh], true))).toMatchObject({
      uploads: [],
      refused: [{ voiceReferenceId: fresh.voiceReferenceId, code: NEW[state] }],
    });
    expect(MEDIA_STORE.calls).toHaveLength(calls);
    expect(await rows(clientId)).toHaveLength(1);

    // Every way back to a link for what was begun.
    const again = [
      await asTia('/reference/upload_start', begun.body),
      await asTia('/reference/upload_parts', resume),
      await asTia('/reference/upload_parts', { ...resume, operationId: randomUUID() }),
      await as('/reference/import', preparing),
    ];
    expect(again.map((answer) => answer.code)).toEqual(again.map(() => BEGUN[state]));
    expect(again.map((answer) => linksIn(answer))).toEqual(again.map(() => state === 'paused'));
    const rerun = await prepare(clientId, [staged], true);
    expect(linksIn(rerun)).toBe(state === 'paused');
    if (state === 'off') {
      expect(detailOf(rerun)['refused']).toEqual([
        { voiceReferenceId: staged.voiceReferenceId, code: 'MEDIA_STORE_OFF' },
      ]);
      expect(MEDIA_STORE.calls).toHaveLength(calls);
    }
  },
);

test.each(['off', 'paused'] as const)(
  'uploads %s: what arrived is finished, checked, downloaded and removed',
  async (state) => {
    const clientId = await referenceClient();
    await grantAtClient(tia, clientId, 'questionnaire', 'read');
    const sent = await start(clientId);
    send(sent.detail);
    const imported = await upload(file(clientId));
    await close(state);
    const done = await complete(sent.referenceId);
    expect(detailOf(done)['status']).toBe('waiting');
    const copied = await as('/reference/import', {
      operationId: randomUUID(),
      phase: 'complete',
      clientId,
      voiceReferenceIds: [imported['voiceReferenceId']],
      apply: true,
    });
    expect(detailOf(copied)).toMatchObject({ waiting: [imported['voiceReferenceId']] });
    await scan(sent.referenceId);
    const signed = await asTia('/reference/sign_read', { referenceId: sent.referenceId });
    expect(MEDIA_STORE.send('GET', String(signed.body['url']), new Uint8Array())).toEqual({
      status: 200,
      body: PDF,
    });
    const removal = { operationId: randomUUID(), referenceId: sent.referenceId };
    expect((await as('/reference/remove', removal)).code).toBe('ok');
    expect(await rows(clientId)).toEqual([]);
  },
);

test.each(['waiting', 'refused'] as const)(
  'a start sent again for a %s file says so and signs nothing, uploads being on',
  async (state) => {
    const clientId = await referenceClient();
    const sent = await start(clientId);
    const resume = { operationId: randomUUID(), referenceId: sent.referenceId };
    expect((await asTia('/reference/upload_parts', resume)).code).toBe('ok');
    send(sent.detail);
    await complete(sent.referenceId);
    if (state === 'refused') await scan(sent.referenceId, 'virus');
    const calls = MEDIA_STORE.calls.length;
    const again = await asTia('/reference/upload_start', sent.body);
    expect(detailOf(again)).toMatchObject({
      referenceId: sent.referenceId,
      status: state,
      parts: [],
      ...(state === 'refused' ? { refusal: 'virus' } : {}),
    });
    const resumed = await asTia('/reference/upload_parts', resume);
    expect(resumed.code).toBe('UPLOAD_NOT_OPEN');
    expect([again, resumed].some((answer) => linksIn(answer))).toBe(false);
    expect(MEDIA_STORE.calls).toHaveLength(calls);
  },
);

test('a deployment with the store of references alone opens no review media upload', async () => {
  const { world } = harness;
  const clientId = await referenceClient();
  const names = [
    'media.upload_start',
    'media.upload_parts',
    'media.upload_complete',
    'media.upload_abandon',
  ] as const;
  const bodies: Record<string, unknown>[] = [];
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- one made-up media call after another
    const made = await harness.positiveBody(declarationOf(name));
    if (!('body' in made)) throw new Error(`no body for ${name}`);
    bodies.push({ ...made.body, operationId: randomUUID() });
  }
  const { app } = composeApi({
    keys: runtimeKeys({ ...process.env }),
    database: world.db.app,
    admin: world.db.admin,
    signIn: testSignIn(ACCEPTANCE_ISSUER),
    executeRead,
    referenceStore: MEDIA_STORE,
  });
  const calls = MEDIA_STORE.calls.length;
  for (const [at, name] of names.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each answer is read alone
    const answer = await call(
      app,
      personPath('alpha', pathOf(name)),
      bodies[at] ?? {},
      bearer(world.ada.token),
    );
    expect([name, answer.status, answer.code]).toEqual([name, 501, 'MEDIA_STORE_OFF']);
  }
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  // The same deployment takes a client's reference.
  const started = await call(
    app,
    personPath('alpha', '/reference/upload_start'),
    startBody(clientId),
    bearer(tiaToken),
  );
  expect(started.code).toBe('ok');
  expect(MEDIA_STORE.calls.slice(calls)).toEqual(['open', 'signPart']);
});
