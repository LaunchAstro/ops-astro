// SPDX-License-Identifier: AGPL-3.0-only
//
// #2644: the world the contacts store suites share. Two businesses with the
// task spine (so the person type) installed, one member each, and clients
// with their client record sharing the client's id, as the client record
// ticket makes them. Every write goes through the application role.

import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import {
  checkLines,
  type CheckedLines,
} from '../../packages/core-records/src/people/contact-values.ts';
import { addContact, type ContactCall } from '../../packages/core-records/src/people/contacts.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { addClient, enrol, type Member } from '../commands/fixture.ts';

export interface World {
  readonly db: FreshDatabase;
  readonly alpha: string;
  readonly bravo: string;
  readonly ada: Member;
  readonly bea: Member;
}

let world: World;

/** Opened by the suite before any case runs. */
export function useWorld(opened: World): void {
  world = opened;
}

export const theWorld = (): World => world;

/** A client and its client record sharing its id, as the client record ticket makes them (once). */
export async function clientWithRecord(businessId: string, by: Member): Promise<string> {
  const clientId = randomUUID();
  await addClient(world.db.app, businessId, clientId, by);
  await world.db.app.withBusiness(businessId, async (tx) => {
    await tx.query(
      `insert into record_types (business_id, id, key, name, origin)
       select $1, gen_random_uuid(), 'client', 'Client', 'core'
        where not exists (select 1 from record_types where business_id = $1 and key = 'client')`,
      [tx.businessId],
    );
    await tx.query(
      `insert into records (business_id, id, record_type_id)
       select $1, $2::uuid, id from record_types where business_id = $1 and key = 'client'
       on conflict do nothing`,
      [tx.businessId, clientId],
    );
  });
  return clientId;
}

export async function openWorld(): Promise<World> {
  const db = await createFreshDatabase({ part: 'contacts' });
  const alpha = await insertBusiness(db.app, 'contacts-alpha');
  const bravo = await insertBusiness(db.app, 'contacts-bravo');
  for (const business of [alpha, bravo]) {
    // oxlint-disable-next-line no-await-in-loop -- two businesses, in order
    await db.app.withBusiness(business, async (tx) => await installTaskSpine(tx));
  }
  return {
    db,
    alpha,
    bravo,
    ada: await enrol(db.app, alpha, 'ada'),
    bea: await enrol(db.app, bravo, 'bea'),
  };
}

export const inAlpha = async <T>(work: (tx: TenantQuery) => Promise<T>): Promise<T> =>
  await world.db.app.withBusiness(world.alpha, work);

export const call = (clientId: string, byAgent = false): ContactCall => ({
  clientId,
  actorId: world.ada.actorId,
  byAgent,
});

export function lines(sent: Record<string, unknown>, creating = true): CheckedLines {
  const checked = checkLines(sent, creating);
  if (!checked.ok) throw new Error(`fixture lines refused: ${checked.refusal.code}`);
  return checked.lines;
}

export async function add(
  clientId: string,
  sent: Record<string, unknown>,
  main = false,
): Promise<string> {
  const done = await inAlpha(
    async (tx) => await addContact(tx, { ...call(clientId), lines: lines(sent), main }),
  );
  if (!done.ok) throw new Error(`fixture add refused: ${done.refusal.code}`);
  return done.personId;
}

/** Row counts that any write to contacts would move. */
export async function footprint(businessId: string = world.alpha): Promise<unknown> {
  // Read as the owner: ended links count too, and the application sees those
  // only through the history function.
  return await world.db.admin.execute(
    `select (select count(*)::int from people where business_id = $1) as people,
                (select count(*)::int from records where business_id = $1) as records,
                (select count(*)::int from record_links where business_id = $1) as links,
                (select count(*)::int from person_identifiers where business_id = $1) as ids,
                (select count(*)::int from record_links where business_id = $1
                    and (is_main or ended_at is not null)) as marks,
                (select coalesce(sum(revision), 0)::int from records where business_id = $1) as revs,
                (select string_agg(display_name || coalesce(observed_value, '') ||
                        coalesce(retired_at::text, ''), ',' order by display_name, observed_value)
                   from people p left join person_identifiers i
                     on i.business_id = p.business_id and i.person_id = p.id
                  where p.business_id = $1) as words`,
    [businessId],
  );
}
