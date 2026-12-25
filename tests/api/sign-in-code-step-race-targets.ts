// SPDX-License-Identifier: AGPL-3.0-only
//
// Who sign-in-code-step-races.test.ts races, and what ends them: a member of
// alpha or a client login of alpha, each with a verified factor, and the
// endings committed against them on their own connection, each writing an
// audit event under the target's operation, by which the chain gives its
// place (sign-in-code-step-race-order.ts).

import { createHash, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { advisoryLock, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import { personPath } from '../acceptance/world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import type { End } from './sign-in-code-step-race-points.ts';
import { plain } from './sign-in-race-pools.ts';
import {
  answerWith,
  api,
  doorAdmits,
  endingsBackdated,
  memberIn,
  OWN_PAGES,
  post,
  tokenFor,
  UPGRADING,
  world,
} from './sign-in-world.ts';
import { asOwner } from '../support/as-owner.ts';

export interface Target {
  readonly subject: string;
  readonly personId: string;
  readonly sessionId: string;
  /** The ending's operation, by which its place in the audit chain is found. */
  readonly operation: string;
  readonly actorId?: string;
  readonly grantId?: string;
}

/** Enrols and verifies `subject`'s authenticator factor in alpha through the real account routes. */
async function verifiedFactor(subject: string): Promise<void> {
  const token = await tokenFor(subject);
  const account = async (name: string, body: unknown): Promise<number> =>
    (
      await api.fetch(
        new Request(`http://api.test${personPath('alpha', `/account/factor/${name}`)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }),
      )
    ).status;
  expect(await account('enrol', {}), `${subject} enrols`).toBe(200);
  expect(await account('verify', { code: '123456' }), `${subject} verifies`).toBe(200);
  await endingsBackdated(subject);
}

const targetOf = (
  subject: string,
  personId: string,
  held: { readonly grantId?: string; readonly actorId?: string } = {},
): Target => ({
  subject,
  personId,
  sessionId: randomUUID(),
  operation: randomUUID(),
  ...held,
});

/** A member of alpha whose login holds a verified factor. */
export async function member(): Promise<Target> {
  const subject = `code-race-${randomUUID()}`;
  const { personId, actorId } = await memberIn('alpha', subject);
  await verifiedFactor(subject);
  return targetOf(subject, personId, { actorId });
}

/**
 * A client login of alpha: no membership, one live party-scoped client read
 * share, its factor verified through the real routes, and admitted by the
 * code step once, with nothing racing it, before any race.
 */
async function client(): Promise<Target> {
  const subject = `code-race-client-${randomUUID()}`;
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, world.ada as never);
  const grantId = randomUUID();
  const personId = await world.db.app.withBusiness(world.alpha, async (tx) => {
    const person = await insertPerson(tx, 'code-race-client-contact');
    await insertActor(tx, person);
    await insertMapping(tx, await insertLogin(tx, subject), person, world.ada.actorId as string);
    await asOwner(
      tx,
      `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                  collection, action, granted_by_actor_id)
       values ($1, $2, 'person', $3, 'party', $4, 'client', 'read', $5)`,
      [tx.businessId, grantId, person, clientId, world.ada.actorId],
    );
    return person;
  });
  await verifiedFactor(subject);
  answerWith({ 'POST /factors/factor-one/verify': UPGRADING });
  const control = await post(
    'factor',
    await tokenFor(subject),
    { code: '123456' },
    OWN_PAGES,
    '',
    plain(),
  );
  expect([control.status, Object.keys(control.body)], 'the client is admitted').toEqual([
    200,
    ['accessToken'],
  ]);
  expect(await doorAdmits(String(control.body['accessToken'])), 'the door admits it').toBe(true);
  return targetOf(subject, personId, { grantId });
}

/** One command by ada in alpha, through `database`; refused is a broken fixture. */
async function viaEnvelope(database: Database, request: Record<string, unknown>): Promise<void> {
  const result = await executeCommand(database, world.alpha, world.ada.presented, 'api', {
    ...request,
  } as never);
  if (isCommandRefusal(result))
    throw new Error(`the ending was refused: ${JSON.stringify(result)}`);
}

/**
 * One write straight to a table through `database`, in alpha's transaction,
 * after alpha's audit chain as every command and ending takes it, and one
 * audit event under the target's operation, by which the chain gives its place.
 */
const asAnEnding =
  (target: Target, command: string, text: string, values: readonly unknown[]): End =>
  async (database) => {
    await database.withBusiness(world.alpha, async (tx) => {
      await advisoryLock(tx, tx.businessId.toLowerCase());
      const [changed] = await tx.query<{ readonly n: number }>(
        `with changed as (${text} returning 1) select count(*)::int as n from changed`,
        values,
      );
      if (changed?.n !== 1) throw new Error(`${command} changed ${String(changed?.n)} rows`);
      await writeAuditEvent(tx, {
        actorId: world.ada.actorId as string,
        command,
        operationId: target.operation,
        outcome: 'applied',
        payloadDigest: createHash('sha256').update(target.operation).digest('hex'),
      });
    });
  };

/** An ending the races commit: whom it ends, and the ending itself. */
export interface Ending {
  readonly label: string;
  readonly target: () => Promise<Target>;
  readonly end: (target: Target) => End;
}

export const ENDINGS: readonly Ending[] = [
  {
    label: 'access.end of a member with a verified factor',
    target: member,
    end:
      (target: Target): End =>
      async (database) =>
        await viaEnvelope(database, {
          command: 'access.end',
          operationId: target.operation,
          holderId: target.personId,
        }),
  },
  {
    label: "a client login's one party-scoped read share revoked",
    target: client,
    end:
      (target: Target): End =>
      async (database) =>
        await viaEnvelope(database, {
          command: 'access.revoke',
          operationId: target.operation,
          grantId: target.grantId,
        }),
  },
  {
    label: "a member's membership ended alone, its acting identity still active",
    target: member,
    end: (target: Target): End =>
      asAnEnding(
        target,
        'membership.end',
        `update public.memberships set active = false, ended_at = now()
          where business_id = $1 and person_id = $2 and active`,
        [world.alpha, target.personId],
      ),
  },
  {
    label: "a member's acting identity deactivated alone, its membership still active",
    target: member,
    end: (target: Target): End =>
      asAnEnding(
        target,
        'actor.deactivate',
        `update public.actors set active = false, deactivated_at = now()
          where business_id = $1 and id = $2 and active`,
        [world.alpha, target.actorId],
      ),
  },
];
