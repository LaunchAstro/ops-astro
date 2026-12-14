// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { addClient, grantTo } from '../commands/fixture.ts';
import { enrolExternal, type Caller, type World } from './world.ts';

/** Synthetic accepted login for the catalogue audit; access cases prove invitation acceptance. */
export async function clientAiCaller(world: World): Promise<{
  readonly caller: Caller;
  readonly clientId: string;
}> {
  const caller = await enrolExternal(world);
  if (
    caller.personId === null ||
    caller.actorId === null ||
    world.ada.personId === null ||
    world.ada.actorId === null
  ) {
    throw new Error('the audit client and administrator need person identities');
  }
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, {
    personId: world.ada.personId,
    actorId: world.ada.actorId,
    presented: world.ada.presented,
  });
  const member = {
    personId: caller.personId,
    actorId: caller.actorId,
    presented: caller.presented,
  };
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    const invitationId = randomUUID();
    await tx.query(
      `insert into public.invitations
         (business_id, id, person_id, role_key, address, state, expires_at,
          created_by_actor_id, ended_at, client_id)
       values ($1, $2, $3, 'client', $4, 'accepted', now() + interval '1 day', $5, now(), $6)`,
      [
        tx.businessId,
        invitationId,
        member.personId,
        `${invitationId}@example.test`,
        world.ada.actorId,
        clientId,
      ],
    );
    await tx.query(
      `insert into public.login_provisions (business_id, id, invitation_id, login_id, state)
       select $1, $2, $3, id, 'done' from public.logins where business_id = $1 and subject = $4`,
      [tx.businessId, randomUUID(), invitationId, caller.subject],
    );
    await grantTo(tx, member, 'read', { kind: 'party', id: clientId }, false, 'questionnaire');
    await grantTo(tx, member, 'write', { kind: 'party', id: clientId }, false, 'questionnaire');
  });
  return { caller, clientId };
}

/** The capture audit's positive call: the client's own login turns its AI off. */
export async function clientAiCall(world: World): Promise<{
  readonly name: 'client.set_ai_permission';
  readonly prefix: 'person';
  readonly token: Caller['token'];
  readonly body: { readonly clientId: string; readonly enabled: boolean };
}> {
  const { caller, clientId } = await clientAiCaller(world);
  const body = { clientId, enabled: false };
  return {
    name: 'client.set_ai_permission',
    prefix: 'person',
    token: caller.token,
    body,
  };
}
