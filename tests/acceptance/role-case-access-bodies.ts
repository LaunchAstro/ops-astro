// SPDX-License-Identifier: AGPL-3.0-only
//
// The positive control's recipes for the client record and Settings ▸ Access
// (C32, C58, C59), split from role-case-positive-body.ts to keep that file
// under the line limit, as role-case-privacy-bodies.ts is. The admin holds
// `record:write`, `access:manage` and `settings:manage`, as the owner does.

import { randomUUID } from 'node:crypto';
import {
  recordAuthenticationAttempt,
  recordFactorEnrolled,
  recordFactorVerified,
} from '../../packages/core-records/src/index.ts';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';
import { enrol } from '../commands/fixture.ts';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import type { BodyContext, Prepared } from './role-case-bodies.ts';

type AccessCommand =
  | 'client.create'
  | 'client.set_privacy'
  | 'access.grant'
  | 'access.grant_preset'
  | 'access.revoke'
  | 'access.end'
  | 'access.reset_factor';

/**
 * C59: a new member of `businessId` with one sign-in login and a verified
 * factor, recorded as the member's own enrolment records one, and one session
 * this business has served: what a reset needs, and every table it writes.
 */
export async function factorMember(database: Database, businessId: string): Promise<string> {
  const member = await enrol(database, businessId, `reset-${randomUUID().slice(0, 8)}`);
  await database.withBusiness(businessId, async (tx) => {
    const factor = await recordFactorEnrolled(tx, {
      personId: member.personId,
      subject: member.presented.subject,
      provider: 'supabase',
      providerFactorId: randomUUID(),
    });
    const { personId, actorId, presented } = member;
    await recordFactorVerified(tx, { personId, factorId: factor.id, subject: presented.subject });
    const [login] = await tx.query<{ readonly login_id: string }>(
      'select login_id from public.person_logins where business_id = $1 and person_id = $2',
      [tx.businessId, personId],
    );
    await recordAuthenticationAttempt(tx, {
      owner: 'person_login',
      presented: { ...presented, sessionId: randomUUID() },
      outcome: 'resolved',
      loginId: login?.login_id ?? '',
      actorId,
      personId,
    });
  });
  return member.personId;
}

/** Clients made by the matrix, each under a name of its own (one name per business). */
let clientsMade = 0;
const nextClientName = (): string =>
  `A made-up client ${String((clientsMade += 1))} ${randomUUID()}`;

/** A client of the context's business, made by its admin (C32). */
export async function madeClient(context: BodyContext): Promise<string> {
  const made = await context.asPerson('client.create', { name: nextClientName() });
  if (made.code !== 'ok') throw new Error(`matrix: client.create refused ${made.code}`);
  return String((made.body['detail'] as Record<string, unknown>)['clientId']);
}

/**
 * #2209: `record:manage`, the admin's: a client made for the case archived,
 * or archived first and brought back. Undefined for any other command.
 */
export async function archiveBody(
  name: CommandName,
  context: BodyContext,
): Promise<Prepared | undefined> {
  if (name !== 'client.archive' && name !== 'client.unarchive') return undefined;
  const clientId = await madeClient(context);
  if (name === 'client.unarchive') {
    const archived = await context.asPerson('client.archive', { clientId });
    if (archived.code !== 'ok') throw new Error(`matrix: client.archive refused ${archived.code}`);
  }
  return { body: { clientId } };
}

/** #2316: a site of its own each time, so no bind meets another's repository, project or page. */
export function siteBody(): Record<string, unknown> {
  const tag = randomUUID().slice(0, 8);
  return {
    repository: `client-sites/site-${tag}`,
    defaultBranch: 'main',
    project: `prj_${tag}`,
    pages: [{ pageUrl: `https://site-${tag}.example/about`, path: 'src/pages/about.astro' }],
  };
}

export async function accessBody(name: AccessCommand, context: BodyContext): Promise<Prepared> {
  switch (name) {
    // C32: `record:write`, a name no other call has used.
    case 'client.create':
      return { body: { name: nextClientName() } };
    // C60: `privacy:manage`, which the admin holds as the owner does: a
    // client made for the case, its "no agent edits" switched on.
    case 'client.set_privacy':
      return {
        body: {
          clientId: await madeClient(context),
          modelEgress: false,
          providers: [],
          handlesHealth: false,
          noAgentEdits: true,
        },
      };
    // C32: `access:manage`. The key is one the member already holds over
    // the whole business, so the answer is that grant and no caller's
    // holdings change under the cases that read them.
    case 'access.grant':
      return {
        body: { holderId: context.assigneePersonId, collection: 'task', action: 'read' },
      };
    // #2559: `access:manage`, Give staff access to a member made for the
    // case, so no caller's holdings change under the cases that read them.
    case 'access.grant_preset':
      if (context.freshMember === undefined) return { exception: 'no member maker here' };
      return { body: { holderId: await context.freshMember(), preset: 'staff' } };
    // C32: a grant the admin has just given over one client, revoked. The
    // member already holds the same key over the whole business.
    case 'access.revoke': {
      const given = await context.asPerson('access.grant', {
        holderId: context.assigneePersonId,
        collection: 'task',
        action: 'read',
        clientId: await madeClient(context),
      });
      if (given.code !== 'ok') throw new Error(`matrix: access.grant refused ${given.code}`);
      return { body: { grantId: (given.body['detail'] as Record<string, unknown>)['grantId'] } };
    }
    // C58: `access:manage`, ending a member made for the case, so no
    // caller's standing changes under the cases that read it.
    case 'access.end':
      if (context.freshMember === undefined) return { exception: 'no member maker here' };
      return { body: { holderId: await context.freshMember() } };
    // C59: `settings:manage`, the admin signed in with the second factor just
    // now (a fresh step-up) clearing a member made for the case, who holds no
    // grant the admin does not.
    case 'access.reset_factor':
      if (context.freshFactorMember === undefined) return { exception: 'no member maker here' };
      return { body: { holderId: await context.freshFactorMember() } };
  }
}
