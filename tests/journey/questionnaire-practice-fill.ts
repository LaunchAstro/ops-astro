// SPDX-License-Identifier: AGPL-3.0-only
//
// Who and what the questionnaire's practice run finds in its private copy
// (`questionnaire-practice-stack.ts`), made before anybody opens it. All of it is made up.

import { randomUUID } from 'node:crypto';
import { addContact } from '../../packages/core-records/src/people/contacts.ts';
import { checkLines } from '../../packages/core-records/src/people/contact-values.ts';
import { installBrandVoiceType } from '../../packages/core-records/src/voice/brand-voice-type.ts';
import type { World } from '../acceptance/world.ts';
import { insertLogin, insertMapping } from '../identity/fixture.ts';
import type { SignIn, SignInService } from './questionnaire-practice-sign-in.ts';
import { holdSecret } from './redact.ts';

export interface MadeUpBusiness {
  /** The teammate who invites and reads; an administrator of the made-up business. */
  readonly team: SignIn;
  readonly client: { readonly id: string; readonly name: string };
  readonly contact: { readonly personId: string; readonly email: string };
  /** Another client of the same business, which the first may never see. */
  readonly other: { readonly id: string; readonly name: string };
}

const made = (name: string): string => `${name}-${randomUUID().slice(0, 8)}@example.test`;

/** The made-up business's people and clients: one teammate to sign in, two clients, one contact. */
export async function fillPractice(world: World, signIn: SignInService): Promise<MadeUpBusiness> {
  const adminActor = world.ada.actorId as string;
  const subject = randomUUID();
  const team = { email: made('team'), password: holdSecret(`team ${randomUUID()}`) };
  await signIn.makeUser(subject, team);
  const client = { id: randomUUID(), name: 'Made-up Bakery' };
  const other = { id: randomUUID(), name: 'Neighbouring Florist' };
  const email = made('casey');
  const lines = checkLines({ name: 'Casey Contact', email }, true);
  if (!lines.ok) throw new Error(`the contact was refused: ${lines.refusal.code}`);
  const personId = await world.db.app.withBusiness(world.alpha, async (tx) => {
    await insertMapping(
      tx,
      await insertLogin(tx, subject),
      world.ada.personId as string,
      adminActor,
    );
    await installBrandVoiceType(tx);
    // Mail goes out under the business's worker, as system work.
    await tx.query(
      `insert into public.actors (business_id, id, kind, person_id, active)
       values ($1, $2, 'worker', null, true)`,
      [tx.businessId, randomUUID()],
    );
    for (const one of [client, other]) {
      // eslint-disable-next-line no-await-in-loop -- one client after the other
      await tx.query(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, $2, $3, $4)`,
        [tx.businessId, one.id, one.name, adminActor],
      );
    }
    const added = await addContact(tx, {
      clientId: client.id,
      actorId: adminActor,
      byAgent: false,
      lines: lines.lines,
      main: true,
    });
    if (!added.ok) throw new Error(`the contact was refused: ${added.refusal.code}`);
    return added.personId;
  });
  return { team, client, other, contact: { personId, email } };
}
