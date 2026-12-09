// SPDX-License-Identifier: AGPL-3.0-only
//
// What the brand voice proofs ask the C32 clients world: a client person who signs in from
// outside the business and holds the questionnaire keys at one client only, the two commands
// over the real application and through the shipped command line, an agent's delegation for
// one client's record, and the stored rows a refusal must leave alone. The world itself is
// `tests/authority/c32-clients-world.ts`: alpha (Ada, the owner; Tia, granted per case) and
// bravo (Bea). Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { createCli, type CliAnswer } from '../../apps/cli/client.ts';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { agentPath, bearer, call, type Answer } from '../acceptance/world.ts';
import { as, harness, member, outcome } from '../authority/c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';

export const VERSION: string = VOICE_V5.version;
/** A one-line question (the business name) and a pick-one question with its option codes. */
export const LINE = 'q_9b3091711feb';
export const PICK = 'q_218b8b512372';
export const PICK_OPTION = 'opt_4936d42029db';

/** An answer as the questionnaire sends it: the main value, its follow-up and a note. */
export interface Said {
  readonly main: unknown;
  readonly followup: unknown;
  readonly note: unknown;
}

export const said = (main: unknown, followup: unknown = '', note: unknown = ''): Said => ({
  main,
  followup,
  note,
});

type Key = 'alpha' | 'bravo';

const businessOf = (key: Key): string =>
  key === 'alpha' ? harness.world.alpha : harness.world.bravo;
const ownerOf = (key: Key) => (key === 'alpha' ? harness.world.ada : harness.world.bea);

export interface ClientPerson {
  readonly personId: string;
  readonly actorId: string;
  readonly token: string;
}

/**
 * A person outside the business who signs in to one client's portal, holding the
 * questionnaire keys `actions` at that client (party scope) and nothing else: the grants a
 * client login's acceptance issues (#2723), issued here as root grants.
 */
export async function clientPerson(
  clientId: string,
  actions: readonly ('read' | 'write')[] = ['read', 'write'],
  key: Key = 'alpha',
): Promise<ClientPerson> {
  const subject = `voice-client-${randomUUID()}`;
  const made = await harness.world.db.app.withBusiness(businessOf(key), async (tx) => {
    const personId = await insertPerson(tx, subject);
    const actorId = await insertActor(tx, personId);
    await insertMapping(tx, await insertLogin(tx, subject), personId, String(ownerOf(key).actorId));
    const one = { personId, actorId, presented: { provider: 'supabase' as const, subject } };
    for (const action of actions) {
      // oxlint-disable-next-line no-await-in-loop -- one grant after another, in one transaction
      await grantTo(
        tx,
        member(one),
        action,
        { kind: 'party', id: clientId },
        false,
        'questionnaire',
      );
    }
    return { personId, actorId };
  });
  return { ...made, token: await tokenFor(subject) };
}

/** A business-wide grant for a member of alpha; answers its id. */
export async function grantWide(
  who: unknown,
  collection: string,
  action: 'read' | 'write',
): Promise<string> {
  return await harness.world.db.app.withBusiness(
    harness.world.alpha,
    async (tx) => await grantTo(tx, member(who), action, undefined, false, collection),
  );
}

/** A grant lapsed by its own row, with nothing else changed: no delegation is revoked. */
export async function lapseGrant(grantId: string): Promise<void> {
  await harness.world.db.admin.execute(
    'update public.grants set revoked_at = greatest(now(), granted_at) where id = $1',
    [grantId],
  );
}

/** A party-scoped grant for a member of the business, at one client. */
export async function grantAtClient(
  who: unknown,
  clientId: string,
  collection: string,
  action: 'read' | 'write',
  key: Key = 'alpha',
): Promise<void> {
  await harness.world.db.app.withBusiness(businessOf(key), async (tx) => {
    await grantTo(tx, member(who), action, { kind: 'party', id: clientId }, false, collection);
  });
}

export interface AnswerOptions {
  readonly token?: string;
  readonly key?: Key;
  readonly operationId?: string;
  readonly version?: unknown;
}

/** `questionnaire.answer` over the person route. */
export const answer = async (
  clientId: unknown,
  questionCode: unknown,
  value: unknown,
  options: AnswerOptions = {},
): Promise<Answer> =>
  await as(
    '/questionnaire/answer',
    {
      operationId: options.operationId ?? randomUUID(),
      clientId,
      version: options.version ?? VERSION,
      questionCode,
      value,
    },
    options.token ?? harness.world.ada.token,
    options.key ?? 'alpha',
  );

/** `questionnaire.get` over the person route. */
export const questionnaire = async (
  clientId: unknown,
  token: string = harness.world.ada.token,
  key: Key = 'alpha',
): Promise<Answer> => await as('/questionnaire/get', { clientId }, token, key);

/** The questionnaire a caller reads; the read must answer. */
export async function answersOf(
  clientId: string,
  token: string = harness.world.ada.token,
  key: Key = 'alpha',
): Promise<Record<string, unknown>> {
  const read = await questionnaire(clientId, token, key);
  expect(outcome(read), `questionnaire.get ${clientId}`).toEqual({ status: 200, code: 'ok' });
  return read.body['questionnaire'] as Record<string, unknown>;
}

/** The shipped command line, posting into the in-process app as `token`. */
export function cliAs(token: string, key: Key = 'alpha'): ReturnType<typeof createCli> {
  return createCli({
    businessKey: key,
    credential: token,
    transport: async (path, body, credential) =>
      await harness.world.api.fetch(
        new Request(`http://api.test${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` },
          body,
        }),
      ),
  });
}

export const cliCode = (answered: CliAnswer): string =>
  ((answered.body ?? {}) as Record<string, unknown>)['code'] === undefined
    ? 'ok'
    : String((answered.body as Record<string, unknown>)['code']);

/**
 * Every brand voice row, link, field change, type and field of every business, as one digest
 * per table: a refusal leaves each unchanged.
 */
export const voiceStored = async (): Promise<readonly unknown[]> =>
  await Promise.all(
    (
      ['records', 'record_links', 'record_field_changes', 'record_types', 'field_defs'] as const
    ).map(
      async (table) =>
        await harness.world.db.admin.execute(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
             from public.${table} t`,
        ),
    ),
  );

/** The brand voice records and links a client has: both counted, live ones only. */
export async function voiceCounts(
  clientId: string,
): Promise<{ readonly records: number; readonly links: number }> {
  const [row] = await harness.world.db.admin.execute<{ records: number; links: number }>(
    `select count(distinct r.id)::int as records, count(l.id)::int as links
       from public.record_links l
       join public.records r on r.business_id = l.business_id and r.id = l.to_record_id
      where l.link_type = 'brand_voice' and l.from_record_id = $1`,
    [clientId],
  );
  return { records: row?.records ?? -1, links: row?.links ?? -1 };
}

/** The field changes kept for one question of a client's brand voice record, oldest first. */
export const historyOf = async (
  recordId: string,
  questionCode: string,
): Promise<readonly Record<string, unknown>[]> =>
  await harness.world.db.admin.execute(
    `select old_value, new_value, revision::int as revision, actor_id::text as actor
       from public.record_field_changes where record_id = $1 and field_key = $2
      order by revision`,
    [recordId, questionCode],
  );

/**
 * A `questionnaire:read` delegation from Ada, or the person named, to the world's agent,
 * minted for one record (a client's, or a task's) under its own purpose word. Answers the
 * credential.
 */
export async function voiceDelegation(
  recordId: string,
  purpose: string,
  actions: readonly ('read' | 'write')[] = ['read'],
  delegatePersonId: string = String(harness.world.ada.personId),
): Promise<string> {
  const { world } = harness;
  return await world.db.app.withBusiness(world.alpha, async (tx) => {
    const minted = await mintDelegation(tx, {
      agentActorId: world.agent.actorId,
      delegatePersonId,
      mintedByActorId: String(world.ada.actorId),
      purpose,
      collections: ['questionnaire'],
      actions: [...actions],
      purposeScope: { kind: 'record', id: recordId },
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    if (!minted.ok) throw new Error(`mint ${purpose}: ${minted.refusal.code}`);
    return minted.value.credential;
  });
}

/** A brand voice command on the agent path, under a delegation or a bare credential. */
export const asAgent = async (
  path:
    | '/questionnaire/get'
    | '/questionnaire/answer'
    | '/questionnaire/submit'
    | '/questionnaire/upgrade',
  body: Readonly<Record<string, unknown>>,
  delegation?: string,
  token: string = harness.world.agent.token,
): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', path),
    { operationId: randomUUID(), ...body },
    delegation === undefined
      ? bearer(token)
      : { ...bearer(token), [DELEGATION_HEADER]: delegation },
  );
