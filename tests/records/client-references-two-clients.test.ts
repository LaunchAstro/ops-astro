// SPDX-License-Identifier: AGPL-3.0-only
//
// Two clients of one business, whose files share every table and one store (#4004). Whoever has
// rights at one alone learns nothing of the other's file in any state it can be in, by its id, by a
// list, a count or a hand-over; a link opens its own object only; and somebody with rights at both
// gets each file under its own client. Between two businesses it is `client-references-isolation`.
//
// Red where a state is added and one of these reads does not know it.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { serverUrl, type Answer } from '../acceptance/world.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { tokenFor } from '../acceptance/cast.ts';
import {
  as,
  detailOf,
  harness,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { grantAtClient } from './brand-voice-world.ts';
import { READY_AT, fill, submit } from './brand-voice-submit-world.ts';
import { getRecord } from './client-record-world.ts';
import {
  complete,
  PDF,
  referenceClient,
  scan,
  send,
  start,
  startBody,
} from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

const STATES = ['pending', 'waiting', 'ready', 'refused', 'removing'] as const;
type State = (typeof STATES)[number];

/** A file of tia's at the client, in the state. */
async function fileIn(clientId: string, state: State): Promise<string> {
  const upload = await start(clientId);
  const { referenceId } = upload;
  if (state === 'pending') return referenceId;
  send(upload.detail);
  expect((await complete(referenceId)).code).toBe('ok');
  if (state === 'ready' || state === 'removing') await scan(referenceId);
  if (state === 'refused') await scan(referenceId, 'virus');
  if (state === 'removing')
    await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
      tx.query(
        `update public.client_references set status = 'removing', scan_engine = null,
           scanned_at = null where business_id = $1 and id = $2`,
        [harness.world.alpha, referenceId],
      ),
    );
  return referenceId;
}

/** Somebody with every questionnaire right at this client and at no other. */
async function rightsAt(clientId: string): Promise<Member & { readonly token: string }> {
  const who = await enrol(harness.world.db.app, harness.world.alpha, 'One client only');
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    for (const action of ['read', 'write', 'manage'] as const)
      // oxlint-disable-next-line no-await-in-loop -- one grant, then the next, in one transaction
      await grantTo(tx, who, action, { kind: 'party', id: clientId }, false, 'questionnaire');
  });
  return { ...who, token: await tokenFor(who.presented.subject) };
}

const BY_ID = {
  upload_parts: (referenceId: string) => ({ operationId: randomUUID(), referenceId }),
  upload_complete: (referenceId: string) => ({ operationId: randomUUID(), referenceId }),
  annotate: (referenceId: string) => ({
    operationId: randomUUID(),
    referenceId,
    field: 'likes',
    value: 'Not mine to say',
  }),
  remove: (referenceId: string) => ({ operationId: randomUUID(), referenceId }),
  sign_read: (referenceId: string) => ({ referenceId }),
} as const;

const rowOf = async (referenceId: string): Promise<unknown> =>
  (
    await harness.world.db.admin.execute(
      'select status, refusal, likes, updated_at from public.client_references where id = $1',
      [referenceId],
    )
  )[0];

test.each(STATES)(
  'a %s file answers whoever has rights at the other client as an invented one does',
  async (state) => {
    const [mine, theirs] = [await referenceClient(), await referenceClient()];
    const who = await rightsAt(mine);
    const referenceId = await fileIn(theirs, state);
    const before = await rowOf(referenceId);
    const calls = MEDIA_STORE.calls.length;
    for (const [name, body] of Object.entries(BY_ID)) {
      const ask = (id: string): Promise<Answer> => as(`/reference/${name}`, body(id), who.token);
      // oxlint-disable-next-line no-await-in-loop -- each refusal beside the invented id's
      const [real, invented] = [await ask(referenceId), await ask(randomUUID())];
      expect([name, real.status, real.text]).toEqual([name, invented.status, invented.text]);
      expect(real.code).not.toBe('ok');
    }
    expect(MEDIA_STORE.calls).toHaveLength(calls);
    expect(await rowOf(referenceId)).toEqual(before);
    // Nor by the client: its list and its record are no more there than an invented client's.
    const listed = await as('/reference/list', { clientId: theirs }, who.token);
    const nowhere = await as('/reference/list', { clientId: randomUUID() }, who.token);
    expect([listed.status, listed.text]).toEqual([nowhere.status, nowhere.text]);
  },
);

test("one client's list, count and hand-over never hold the other's files, in any state", async () => {
  const [mine, theirs] = [await referenceClient(), await referenceClient()];
  const own = await fileIn(mine, 'ready');
  // oxlint-disable-next-line no-await-in-loop -- one file after another
  for (const state of STATES) await fileIn(theirs, state);
  await fill(mine, READY_AT, tia.actorId, 'CANARY-mine');
  expect((await submit(mine, { token: tiaToken })).status).toBe(200);
  const ada = harness.world.ada.token;
  const list = await as('/reference/list', { clientId: mine }, ada);
  expect(list.body).toMatchObject({ references: [{ referenceId: own, clientId: mine }] });
  expect(list.body['references']).toHaveLength(1);
  expect((await getRecord(mine)).body).toHaveProperty('referenceCount', 1);
  const handoff = await as('/questionnaire/handoff', { clientId: mine }, ada);
  expect(handoff.body).toMatchObject({
    handoff: { references: [{ referenceId: own, clientId: mine }], leftOut: [] },
  });
  expect((handoff.body['handoff'] as Record<string, unknown>)['references']).toHaveLength(1);
});

test('somebody with rights at both clients gets each file under its own, and an id used for one gives nothing of the other', async () => {
  const [one, two] = [await referenceClient(), await referenceClient()];
  for (const clientId of [one, two])
    // oxlint-disable-next-line no-await-in-loop -- one grant, then the next
    await grantAtClient(tia, clientId, 'questionnaire', 'read');
  const [first, second] = [await fileIn(one, 'ready'), await fileIn(two, 'ready')];
  for (const [clientId, referenceId] of [
    [one, first],
    [two, second],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one client's list, then the other's
    const list = await as('/reference/list', { clientId }, tiaToken);
    expect(
      (list.body['references'] as readonly { referenceId: string; clientId: string }[]).map(
        (row) => [row.clientId, row.referenceId],
      ),
    ).toEqual([[clientId, referenceId]]);
  }
  // A start for one, its operation sent again for the other.
  const body = startBody(one);
  const started = await as('/reference/upload_start', body, tiaToken);
  expect(started.code).toBe('ok');
  const again = await as('/reference/upload_start', { ...body, clientId: two }, tiaToken);
  expect(again.code).not.toBe('ok');
  expect(again.text).not.toContain(String(detailOf(started)['referenceId']));
  expect(again.text).not.toContain('X-Amz');
  const rows = await harness.world.db.admin.execute(
    'select 1 from public.client_references where client_id = $1',
    [two],
  );
  expect(rows).toHaveLength(1);
});

const get = (address: string) => MEDIA_STORE.send('GET', address, new Uint8Array());
async function keyOf(referenceId: string): Promise<string> {
  const [row] = await harness.world.db.admin.execute<{ object_key: string }>(
    'select object_key from public.client_references where id = $1',
    [referenceId],
  );
  return String(row?.object_key);
}

test("a link opens its own object for its minute, and the other client's never", async () => {
  const [mine, theirs] = [await referenceClient(), await referenceClient()];
  const who = await rightsAt(mine);
  const [own, other] = [await fileIn(mine, 'ready'), await fileIn(theirs, 'ready')];
  const signed = await as('/reference/sign_read', { referenceId: own }, who.token);
  const url = new URL(String(signed.body['url']));
  expect(get(url.href)).toEqual({ status: 200, body: PDF });
  const altered = url.href.replace(await keyOf(own), await keyOf(other));
  expect(altered).not.toBe(url.href);
  expect(get(altered).status).toBe(403);
  const { now } = MEDIA_STORE.clock;
  try {
    MEDIA_STORE.clock.now = new Date(String(signed.body['expiresAt']));
    expect(get(url.href)).toMatchObject({ status: 403, why: 'expired' });
  } finally {
    MEDIA_STORE.clock.now = now;
  }
});

test("a right taken away between the list and the download gives no link, and another's key never fits a row", async () => {
  const [mine, theirs] = [await referenceClient(), await referenceClient()];
  const who = await rightsAt(mine);
  const [own, other] = [await fileIn(mine, 'ready'), await fileIn(theirs, 'ready')];
  const { admin } = harness.world.db;
  expect((await as('/reference/list', { clientId: mine }, who.token)).body).toMatchObject({
    references: [{ referenceId: own }],
  });
  await admin.execute(
    `update public.grants set revoked_at = greatest(now(), granted_at)
      where business_id = $1 and subject_kind = 'person' and subject_id = $2`,
    [harness.world.alpha, who.personId],
  );
  const calls = MEDIA_STORE.calls.length;
  const denied = await as('/reference/sign_read', { referenceId: own }, who.token);
  expect(denied.status).toBeGreaterThanOrEqual(400);
  expect(denied.text).not.toContain('X-Amz');
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  // The other client's key put into this row by hand: the table refuses it, to its owner too.
  await expect(
    admin.execute(
      `update public.client_references mine set object_key = theirs.object_key
         from public.client_references theirs where mine.id = $1 and theirs.id = $2`,
      [own, other],
    ),
  ).rejects.toMatchObject({ code: '23514' });
});
