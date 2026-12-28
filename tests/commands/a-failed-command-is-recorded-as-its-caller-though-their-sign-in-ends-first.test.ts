// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #1616: a person's command whose database write raises leaves exactly one failed audit event under the actor it was admitted as, though the person signed out or lost their membership before it was recorded; the kept actor authorises nothing, and the first fault is still the caller's.
//
// #1616, a person's command whose database write raises, when the person's
// sign-in or access ends after the rollback and before the failure is
// recorded. One failed event is kept, naming the actor the attempt was
// admitted as, its operation and its digest; the caller still gets the first
// fault. The kept actor records and does nothing else: the write is not there,
// and the next call is refused as the door refuses it now.

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { signOutSession, type FactorProvider } from '../../packages/core-commands/src/index.ts';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { failingDatabase, insertsAudit, WriteFailed } from './credential-failure-fixture.ts';
import { enrol, installSpine, type Member } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

let db: FreshDatabase;
let alpha: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 'failed_attempt_caller' });
  alpha = await insertBusiness(db.app, 'alpha');
  await installSpine(db.app, alpha);
}, 120_000);

afterAll(async () => {
  await db?.drop();
});

afterEach(() => vi.restoreAllMocks());

/** A provider that confirms every sign-out and is asked for nothing else. */
const done = Promise.resolve({ ok: true, value: undefined } as const);
const provider: FactorProvider = {
  verifiedFactors: () => Promise.resolve({ ok: true, value: [] }),
  enrol: () => Promise.resolve({ ok: false, fault: 'refused' }),
  verify: () => Promise.resolve({ ok: false, fault: 'refused' }),
  remove: () => done,
  signOut: () => done,
};

/** Signed in, on a session of their own that a sign-out can name. */
async function signedIn(): Promise<Member> {
  const who = await enrol(db.app, alpha, `Gus ${randomUUID().slice(0, 8)}`);
  return { ...who, presented: { ...who.presented, sessionId: randomUUID() } };
}

const signOut = async ({ presented }: Member): Promise<void> => {
  const caller = { database: db.app, businessId: alpha, presented, accessToken: 'token' };
  const out = await signOutSession(caller, {}, provider);
  expect(out).toMatchObject({ ended: 1 });
};

const endMembership = async ({ personId }: Member): Promise<void> => {
  await db.admin.execute(
    `update public.memberships set active = false, ended_at = now()
      where business_id = $1 and person_id = $2`,
    [alpha, personId],
  );
};

const nothing = async (): Promise<void> => await Promise.resolve();

const save = () => ({
  command: 'preference.save',
  operationId: randomUUID(),
  preference: 'appearance',
  value: 'dark',
});

const send = async (database: Database, who: Member, body: object): Promise<CommandResult> =>
  await executeCommand(database, alpha, who.presented, 'api', body as never);

const insertsPreference = (text: string): boolean =>
  text.includes('insert into public.person_preferences');

/** The rows as a plain array: the driver's own list type is never strictly equal to one. */
const eventsOf = async (operationId: string) =>
  Array.from(
    await db.admin.execute<{ actor: string; command: string; outcome: string; zero: boolean }>(
      `select actor_id::text as actor, command, outcome,
              payload_digest = repeat('0', 64) as zero
         from public.audit_events where business_id = $1 and operation_id = $2`,
      [alpha, operationId],
    ),
  );

const keptBy = async ({ personId }: Member): Promise<number> =>
  (
    await db.admin.execute('select 1 from public.person_preferences where person_id = $1', [
      personId,
    ])
  ).length;

it.skipIf(serverUrl === undefined).each<[string, (who: Member) => Promise<void>, string]>([
  ['signed out', signOut, 'AUTH_SESSION_EXPIRED'],
  ['no longer a member', endMembership, 'AUTH_NO_MEMBERSHIP'],
  ['still signed in', nothing, 'applied'],
])(
  'a caller %s by the time the failure is recorded is still its actor, once',
  async (_case, meanwhile, next) => {
    const who = await signedIn();
    const body = save();
    const fault = new WriteFailed();
    const failing = failingDatabase(
      db.app,
      (text) => (insertsPreference(text) ? fault : undefined),
      async () => await meanwhile(who),
    );
    await expect(send(failing, who, body)).rejects.toBe(fault);

    expect(await eventsOf(body.operationId)).toStrictEqual([
      { actor: who.actorId, command: 'preference.save', outcome: 'failed', zero: false },
    ]);
    expect(await keptBy(who)).toBe(0);
    const answer = await send(db.app, who, save());
    expect(isCommandRefusal(answer) ? answer.code : 'applied').toBe(next);
  },
);

it.skipIf(serverUrl === undefined)(
  'the first fault is the caller’s when recording it fails too, and the warning names no value',
  async () => {
    const who = await signedIn();
    const body = { ...save(), value: 'light' };
    const fault = new WriteFailed();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => null);
    const failing = failingDatabase(db.app, (text) => {
      if (insertsPreference(text)) return fault;
      return insertsAudit(text) ? new WriteFailed('XX001', 'light') : undefined;
    });
    await expect(send(failing, who, body)).rejects.toBe(fault);
    expect(await eventsOf(body.operationId)).toStrictEqual([]);
    expect(warning).toHaveBeenCalledOnce();
    expect(JSON.stringify(warning.mock.calls)).not.toContain('light');
  },
);
