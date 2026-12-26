// SPDX-License-Identifier: AGPL-3.0-only
//
// #3187: a client reference's start is held to the upload limits review media has, in one pool
// with it, counted from what committed. Each case sends through the person envelope under limits
// of its own, as a fresh person where the limit is a person's, and in the second business where it
// is the business's, so no case counts another's uploads.

import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  QUOTAS,
  createQuotaGate,
  withQuotaScope,
  type MediaUploadLimits,
} from '../../packages/core-records/src/identity/quota.ts';
import { advisoryLock } from '../../packages/core-records/src/tenancy/database.ts';
import { declarationOf } from '../../packages/core-wire/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { grantReferenceMaker } from '../acceptance/reference-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { createClient, harness, member, useClientsWorld } from '../authority/c32-clients-world.ts';
import { enrol, grantTo, WHOLE_BUSINESS, type Member } from '../commands/fixture.ts';
import { hold } from '../support/lock-waits.ts';
import { sendOwn } from './brand-voice-submit-racers.ts';
import { file } from './client-references-import-world.ts';
import { PDF, startBody } from './client-references-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

const LOOSE: MediaUploadLimits = {
  windowMs: 3_600_000,
  actor: 1000,
  person: 1000,
  business: 1000,
  businessBytesPerDay: 1024 ** 3,
};

type Body = Readonly<Record<string, unknown>>;

/** `who`'s command under `limits`, on a connection of its own, with the store stand-in. */
async function sendUnder(
  limits: Partial<MediaUploadLimits>,
  who: Member,
  body: Body,
  business: string = harness.world.alpha,
): Promise<CommandResult> {
  const gate = createQuotaGate({ limits: { ...QUOTAS, mediaUploads: { ...LOOSE, ...limits } } });
  return await withQuotaScope(
    gate,
    async () =>
      await withMediaStore(
        MEDIA_STORE,
        async () => await sendOwn(harness.world.db.appUrl, business, who, body),
      ),
  );
}

const startOf = (id: string): Body => ({ command: 'reference.upload_start', ...startBody(id) });

const answerOf = (result: CommandResult): unknown =>
  isCommandRefusal(result) ? [result.code, ...result.names] : 'applied';

/** An applied answer's detail; a refusal fails the case here, by its code. */
function detailOf(result: CommandResult): Readonly<Record<string, unknown>> {
  if (isCommandRefusal(result)) throw new Error(`refused ${result.code}`);
  return result.detail;
}

/** A removal of the reference `started` made, as an operation of its own. */
const removalOf = (started: CommandResult) => ({
  command: 'reference.remove',
  operationId: randomUUID(),
  referenceId: detailOf(started)['referenceId'],
});

const over = (holder: string): readonly string[] => ['QUOTA_EXCEEDED', 'mediaUploads', holder];

/** A fresh person of `business` who may write the questionnaire at each of `clients`. */
async function uploader(clients: readonly string[], business?: string): Promise<Member> {
  const at = business ?? harness.world.alpha;
  const who = await enrol(harness.world.db.app, at, `Uploader ${randomUUID().slice(0, 6)}`);
  await harness.world.db.app.withBusiness(at, async (tx) => {
    for (const id of clients)
      // oxlint-disable-next-line no-await-in-loop -- one grant, then the next, in one transaction
      await grantTo(tx, who, 'write', { kind: 'party', id }, false, 'questionnaire');
  });
  return who;
}

/** How many reference rows `who` holds. */
async function rowsOf(who: Member): Promise<number> {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    `select count(*)::int as n from public.client_references where uploaded_by_person_id = $1`,
    [who.personId],
  );
  return row?.n ?? 0;
}

/** Waits until `count` backends of this database wait on an advisory lock. */
async function waitingOnTheBusiness(count: number): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and wait_event = 'advisory'`,
    );
    if (row?.n === count) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await harness.world.db.admin.execute('select pg_sleep(0.01)');
  }
  throw new Error('the starts never both waited on the business');
}

test('a person past the limit is refused before the store, and only what committed was counted', async () => {
  const clientId = await createClient('Upload limits');
  const who = await uploader([clientId]);
  const limits = { person: 2 };
  const first = startOf(clientId);
  const started = await sendUnder(limits, who, first);
  // The same start again answers the same reference and counts nothing.
  const replayed = await sendUnder(limits, who, first);
  expect(detailOf(replayed)['referenceId']).toBe(detailOf(started)['referenceId']);
  expect(answerOf(await sendUnder(limits, who, startOf(clientId)))).toBe('applied');
  const calls = MEDIA_STORE.calls.length;
  const refused = await sendUnder(limits, who, startOf(clientId));
  expect(answerOf(refused)).toEqual(over('person'));
  expect(isCommandRefusal(refused) && refused.fixes).toEqual([
    expect.stringMatching(/^Too many uploads started for this person; .* in \d+ seconds\.$/u),
  ]);
  expect(MEDIA_STORE.calls).toHaveLength(calls);
  expect(await rowsOf(who)).toBe(2);
  // Two starts and no more are held: neither the replay nor the refusal took the third place.
  expect(answerOf(await sendUnder({ person: 3 }, who, startOf(clientId)))).toBe('applied');
  expect(answerOf(await sendUnder({ person: 3 }, who, startOf(clientId)))).toEqual(over('person'));
  expect(answerOf(await sendUnder({ actor: 3 }, who, startOf(clientId)))).toEqual(over('actor'));
});

test('a removed reference still counts, and its charge is shown to nobody', async () => {
  const clientId = await createClient('Removed uploads');
  const who = await uploader([clientId]);
  const started = await sendUnder({}, who, startOf(clientId));
  const removal = removalOf(started);
  const ada = member(harness.world.ada);
  const removed = await sendUnder({}, ada, removal);
  expect(answerOf(removed)).toBe('applied');
  expect(await rowsOf(who)).toBe(0);
  expect(await sendUnder({}, ada, removal)).toEqual(removed);
  expect(JSON.stringify(removed)).not.toContain(who.personId);
  expect(JSON.stringify(removed)).not.toContain('uploadCharge');

  expect(answerOf(await sendUnder({ person: 1 }, who, startOf(clientId)))).toEqual(over('person'));
  // The charge is the uploader's and not the remover's, and it ages out as any start does.
  expect(answerOf(await sendUnder({ person: 1, windowMs: 1 }, who, startOf(clientId)))).toBe(
    'applied',
  );
});

test("a removal the store failed and another person's operation finished counts its start once", async () => {
  const { world } = harness;
  const clientId = await createClient('Interrupted removal');
  const who = await uploader([clientId]);
  const teammate = await uploader([clientId]);
  await world.db.app.withBusiness(world.alpha, (tx) =>
    grantTo(tx, teammate, 'manage', { kind: 'party', id: clientId }, false, 'questionnaire'),
  );
  const started = await sendUnder({}, who, startOf(clientId));
  const [failed, finished] = [removalOf(started), removalOf(started)];
  const erase = vi.spyOn(MEDIA_STORE, 'remove').mockRejectedValueOnce(new Error('made up'));
  const stopped = await sendUnder({}, teammate, failed);
  erase.mockRestore();
  expect(answerOf(stopped)).toEqual(['STORE_REFUSED']);
  // Its row stays, and counts.
  expect(answerOf(await sendUnder({ person: 1 }, who, startOf(clientId)))).toEqual(over('person'));
  expect(answerOf(await sendUnder({}, member(world.ada), finished))).toBe('applied');
  expect(await rowsOf(who)).toBe(0);
  const prepared = await world.db.admin.execute(
    "select 1 from public.audit_events where command = 'reference.remove_prepared' and operation_id in ($1, $2)",
    [failed.operationId, finished.operationId],
  );
  expect(prepared).toHaveLength(2);
  // Two preparations and one charge: the first place is taken, the second is not.
  expect(answerOf(await sendUnder({ person: 1 }, who, startOf(clientId)))).toEqual(over('person'));
  expect(answerOf(await sendUnder({ person: 2 }, who, startOf(clientId)))).toBe('applied');
  expect(answerOf(await sendUnder({ person: 2 }, who, startOf(clientId)))).toEqual(over('person'));
});

test('two starts at once at two clients cannot pass a limit together', async () => {
  const { world } = harness;
  const clients = [await createClient('Race one'), await createClient('Race two')];
  const who = await uploader(clients);
  const opened = MEDIA_STORE.calls.filter((name) => name === 'open').length;
  // Both have passed every check but the business's lock before either may count.
  const held = await hold(world.db.appUrl, world.alpha, async (tx) => {
    await advisoryLock(tx, tx.businessId.toLowerCase());
  });
  const sent = clients.map(async (id) => await sendUnder({ person: 1 }, who, startOf(id)));
  try {
    await waitingOnTheBusiness(2);
  } finally {
    await held.letGo();
  }
  const answers = (await Promise.all(sent)).map((answer) => JSON.stringify(answerOf(answer)));
  expect(answers.toSorted()).toEqual(['"applied"', JSON.stringify(over('person'))]);
  expect(MEDIA_STORE.calls.filter((name) => name === 'open')).toHaveLength(opened + 1);
  expect(await rowsOf(who)).toBe(1);
});

test("the business's starts and bytes are counted over everyone, and its refusal tells nobody's use", async () => {
  const { world } = harness;
  const clients = [
    await createClient('Business one', world.bea.token, 'bravo'),
    await createClient('Business two', world.bea.token, 'bravo'),
  ];
  const [one, two] = [
    await uploader([clients[0]!], world.bravo),
    await uploader([clients[1]!], world.bravo),
  ];
  const send = async (limits: Partial<MediaUploadLimits>, who: Member, clientId: string) =>
    await sendUnder(limits, who, startOf(clientId), world.bravo);
  expect(answerOf(await send({ business: 2 }, one, clients[0]!))).toBe('applied');
  expect(answerOf(await send({ business: 2 }, two, clients[1]!))).toBe('applied');
  const refused = await send({ business: 2 }, two, clients[1]!);
  expect(answerOf(refused)).toEqual(over('business'));
  // No number: the wait would say when the other person's upload began.
  expect(isCommandRefusal(refused) && refused.fixes).toEqual([
    'This business has reached its upload limit for now; start a new upload later.',
  ]);
  const three = 3 * PDF.length;
  const bytes = await send({ businessBytesPerDay: three - 1 }, two, clients[1]!);
  expect(answerOf(bytes)).toEqual(over('businessBytes'));
  expect(isCommandRefusal(bytes) && bytes.fixes).toEqual(
    isCommandRefusal(refused) && refused.fixes,
  );
  expect(answerOf(await send({ businessBytesPerDay: three }, two, clients[1]!))).toBe('applied');
});

test('a caller with no right at the client is told that, never that a limit is reached', async () => {
  const [mine, other] = [await createClient('Mine'), await createClient('Not mine')];
  const who = await uploader([mine]);
  expect(answerOf(await sendUnder({ person: 1 }, who, startOf(mine)))).toBe('applied');
  expect(await sendUnder({ person: 1 }, who, startOf(other))).toMatchObject({
    refused: true,
    code: 'SCOPE_NOT_GRANTED',
  });
});

test('an imported file is counted and refused as an upload is, and staging it again counts nothing', async () => {
  const clientId = await createClient('Imported uploads');
  const who = await uploader([clientId]);
  await harness.world.db.app.withBusiness(harness.world.alpha, (tx) =>
    grantTo(tx, who, 'manage', WHOLE_BUSINESS, false, 'questionnaire'),
  );
  const files = [file(clientId), file(clientId)];
  const prepare = (chosen: readonly unknown[]): Body => ({
    command: 'reference.import',
    operationId: randomUUID(),
    phase: 'prepare',
    clientId,
    files: chosen,
    apply: true,
  });
  const opened = MEDIA_STORE.calls.filter((name) => name === 'open').length;
  const first = detailOf(await sendUnder({ person: 1 }, who, prepare(files)));
  // Both files are in one transaction, and the second still meets the first.
  expect(first['uploads']).toMatchObject([{ voiceReferenceId: files[0]!.voiceReferenceId }]);
  expect(first['refused']).toEqual([
    { voiceReferenceId: files[1]!.voiceReferenceId, code: 'QUOTA_EXCEEDED' },
  ]);
  expect(MEDIA_STORE.calls.filter((name) => name === 'open')).toHaveLength(opened + 1);
  const again = detailOf(await sendUnder({ person: 1 }, who, prepare([files[0]])));
  expect(again['uploads']).toHaveLength(1);
  expect(answerOf(await sendUnder({ person: 1 }, who, startOf(clientId)))).toEqual(over('person'));
  const later = detailOf(await sendUnder({ person: 2 }, who, prepare([files[1]])));
  expect(later['uploads']).toHaveLength(1);
});

/** A media start the administrator may make, on a fresh task of a client's. */
async function mediaStart(): Promise<Body> {
  const prepared = await harness.positiveBody(declarationOf('media.upload_start'));
  if (!('body' in prepared)) throw new Error('no body for a media start');
  return { operationId: randomUUID(), ...prepared.body, command: 'media.upload_start' };
}

test('review media and references share one pool, each way', async () => {
  const { world } = harness;
  await grantReferenceMaker(world);
  const ada = member(world.ada);
  const clientId = await createClient('One pool');
  // The administrator starts no upload in any case above.
  const limits = { person: 2 };
  expect(answerOf(await sendUnder(limits, ada, await mediaStart()))).toBe('applied');
  expect(answerOf(await sendUnder(limits, ada, startOf(clientId)))).toBe('applied');
  expect(answerOf(await sendUnder(limits, ada, startOf(clientId)))).toEqual(over('person'));
  expect(answerOf(await sendUnder(limits, ada, await mediaStart()))).toEqual(over('person'));
});
