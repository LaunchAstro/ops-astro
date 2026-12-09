// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Record links are read through a view the database enforces, against a
// migrated database as the application role. The role holds nothing on
// `record_links` itself: a direct read or write is refused. It reads and
// writes links through `live_record_links`, which never holds an ended link,
// and sees an ended contact link only through `contact_link_history`. Neither
// shows another business's links. The catalogue says so too: the conformance
// set names a grant given back, a view that holds ended links and a history
// function that reaches past the caller's business, and a role that holds the
// view's owner. No write through the view makes, changes or returns an ended
// link. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  add,
  call,
  clientWithRecord,
  inAlpha,
  openWorld,
  theWorld,
  useWorld,
} from './contacts-fixture.ts';
import { endContact } from '../../packages/core-records/src/people/contacts.ts';
import { domainModelConformance } from '../../packages/core-records/src/records/conformance.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import type { Finding } from '../../packages/core-records/src/tenancy/conformance.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'live record links: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

const DENIED = { code: '42501' };

class Rollback extends Error {}

type Execute = AdminConnection['execute'];

/** Break the schema as the owner, ask the conformance set, and roll back. */
async function whenTheSchemaIs(
  breakage: (execute: Execute) => Promise<void>,
): Promise<readonly Finding[]> {
  let seen: readonly Finding[] = [];
  try {
    await theWorld().db.admin.transaction(async (execute) => {
      await breakage(execute);
      seen = await domainModelConformance(execute);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return seen;
}

/** A client with one live contact and one whose link has ended. */
async function clientWithAnEndedContact(): Promise<{
  readonly clientId: string;
  readonly live: string;
  readonly ended: string;
}> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const live = await add(clientId, { name: 'Iris Vale', role: 'Accounts' });
  const ended = await add(clientId, { name: 'Owen Marsh', role: 'Reception' });
  const done = await inAlpha(
    async (tx) => await endContact(tx, { ...call(clientId), personId: ended }),
  );
  expect(done.ok).toBe(true);
  return { clientId, live, ended };
}

/** The id of the contact link from a client to a person, live or ended, read as the owner. */
async function linkOf(from: string, to: string): Promise<string> {
  const [row] = await theWorld().db.admin.execute<{ readonly id: string }>(
    `select id::text as id from public.record_links
      where link_type = 'contact' and from_record_id = $1 and to_record_id = $2`,
    [from, to],
  );
  return String(row?.id);
}

describe.skipIf(serverUrl === undefined)('record links through the live view', () => {
  beforeAll(async () => {
    useWorld(await openWorld());
  });

  afterAll(async () => {
    await theWorld()?.db.drop();
  });

  it('the application role is refused a direct read or write of record_links', async () => {
    const { clientId, live } = await clientWithAnEndedContact();
    for (const statement of [
      'select id from public.record_links limit 1',
      'select count(*) from public.record_links',
      `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id)
       values ($1, gen_random_uuid(), 'blocks', '${clientId}', '${live}')`,
      `update public.record_links set role = 'x' where business_id = $1`,
      'delete from public.record_links where business_id = $1',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal alone, in its own transaction
      await expect(
        inAlpha(
          async (tx) => await tx.query(statement, statement.includes('$1') ? [tx.businessId] : []),
        ),
        statement,
      ).rejects.toMatchObject(DENIED);
    }
  });

  it('live_record_links never returns an ended contact link, and returns the live one', async () => {
    const { clientId, live, ended } = await clientWithAnEndedContact();
    const kept = await theWorld().db.admin.execute<{ readonly ended: boolean }>(
      `select ended_at is not null as ended from public.record_links
        where business_id = $1 and from_record_id = $2 and to_record_id = $3`,
      [theWorld().alpha, clientId, ended],
    );
    expect(kept).toEqual([{ ended: true }]);
    const seen = await inAlpha(
      async (tx) =>
        await tx.query<{ readonly person: string }>(
          `select to_record_id::text as person from public.live_record_links
            where business_id = $1 and link_type = 'contact' and from_record_id = $2`,
          [tx.businessId, clientId],
        ),
    );
    expect(seen).toEqual([{ person: live }]);
    const anyEnded = await inAlpha(
      async (tx) =>
        await tx.query<{ readonly n: number }>(
          'select count(*)::int as n from public.live_record_links where ended_at is not null',
        ),
    );
    expect(anyEnded).toEqual([{ n: 0 }]);
  });

  it('contact_link_history returns the ended contact link, with its role and end', async () => {
    const { clientId, ended } = await clientWithAnEndedContact();
    const history = await inAlpha(
      async (tx) =>
        await tx.query<{ readonly role: string | null; readonly ended: boolean }>(
          `select role, ended_at is not null as ended from public.contact_link_history($1, $2)`,
          [clientId, ended],
        ),
    );
    expect(history).toEqual([{ role: 'Reception', ended: true }]);
  });

  it('no write through live_record_links makes, changes or returns an ended link', async () => {
    const { clientId, ended } = await clientWithAnEndedContact();
    const [link] = await theWorld().db.admin.execute<{ readonly id: string }>(
      `select id::text as id from public.record_links
        where business_id = $1 and from_record_id = $2 and to_record_id = $3`,
      [theWorld().alpha, clientId, ended],
    );
    const conflict = `insert into public.live_record_links
         (business_id, id, link_type, from_record_id, to_record_id)
       values ($1, '${String(link?.id)}', 'contact', '${clientId}', '${ended}')
       on conflict (business_id, id) do update set role =`;
    // An upsert needs UPDATE on the view, which the app does not hold, so
    // Postgres refuses it before any expression reads the row it met.
    const writes: readonly (readonly [string, string])[] = [
      [`${conflict} (row_to_json(live_record_links)::text::integer)::text returning id`, '42501'],
      [`${conflict} live_record_links.role returning id, role, ended_at`, '42501'],
      [
        `insert into public.live_record_links
           (business_id, id, link_type, from_record_id, to_record_id, ended_at, ended_by_actor_id)
         values ($1, gen_random_uuid(), 'contact', '${clientId}', '${ended}', now(),
                 '${theWorld().ada.actorId}')
         returning id, role, ended_at`,
        '44000',
      ],
    ];
    for (const [statement, code] of writes) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal alone, in its own transaction
      const refused = await inAlpha(async (tx) => await tx.query(statement, [tx.businessId])).then(
        (rows) => ({ rows }),
        (error: unknown) => error as { readonly code?: string; readonly message?: string },
      );
      const said = `${String((refused as { readonly message?: string }).message)} ${JSON.stringify(refused)}`;
      expect(said, statement).not.toContain('Reception');
      expect(refused, statement).toMatchObject({ code });
    }
  });

  it("another business's links are never read, made, changed or deleted through the view or either function", async () => {
    const { db, bravo, bea } = theWorld();
    const clientId = await clientWithRecord(bravo, bea);
    const [gone, kept] = [randomUUID(), randomUUID()];
    for (const person of [gone, kept]) {
      // oxlint-disable-next-line no-await-in-loop -- two people, in order
      await db.admin.execute(
        `insert into public.people (business_id, id, display_name) values ($1, $2, 'Bravo Only')`,
        [bravo, person],
      );
      // oxlint-disable-next-line no-await-in-loop -- two people, in order
      await db.admin.execute(
        `insert into public.records (business_id, id, record_type_id)
         select $1, $2::uuid, id from public.record_types where business_id = $1 and key = 'person'`,
        [bravo, person],
      );
    }
    await db.admin.execute(
      `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id,
                                        ended_at, ended_by_actor_id)
       values ($1, gen_random_uuid(), 'contact', $2, $3, now(), $4),
              ($1, gen_random_uuid(), 'contact', $2, $5, null, null)`,
      [bravo, clientId, gone, bea.actorId, kept],
    );
    const theirs = async (): Promise<unknown> =>
      await db.admin.execute(
        `select to_record_id::text as person, role, ended_at is not null as ended
           from public.record_links where business_id = $1 order by 1`,
        [bravo],
      );
    const before = await theirs();
    const seen = await inAlpha(
      async (tx) =>
        await tx.query<{ readonly n: number }>(
          `select (select count(*)::int from public.live_record_links where business_id <> $1)
                + (select count(*)::int from public.live_record_links where from_record_id = $2)
                + (select count(*)::int from public.contact_link_history($2, $3))
                + (select count(*)::int from public.contact_link_history($2, $4)) as n`,
          [tx.businessId, clientId, gone, kept],
        ),
    );
    expect(seen).toEqual([{ n: 0 }]);
    const written = await inAlpha(async (tx) => [
      await tx.query(
        'select public.contact_link_set_role(id, $2) as changed from public.live_record_links where from_record_id = $1',
        [clientId, 'Taken'],
      ),
      await tx.query('select public.contact_link_set_main($1::uuid, null) as n', [clientId]),
      await tx.query('select * from public.contact_link_lock($1::uuid, $2::uuid)', [
        clientId,
        kept,
      ]),
      (
        await tx.query(
          'delete from public.live_record_links where from_record_id = $1 returning id',
          [clientId],
        )
      ).length,
      await tx.query('select public.delete_record_links($1::uuid[]) as n', [
        [clientId, gone, kept],
      ]),
    ]);
    expect(written).toEqual([[], [{ n: 0 }], [], 0, [{ n: 0 }]]);
    await expect(
      inAlpha(
        async (tx) =>
          await tx.query(
            `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
             values ($1, gen_random_uuid(), 'contact', $2, $3)`,
            [bravo, clientId, gone],
          ),
      ),
    ).rejects.toMatchObject(DENIED);
    expect(await theirs()).toEqual(before);
  });

  it("contact_link_set_main changes nothing, the client's main mark included, when its target is no live contact link of that client", async () => {
    const { clientId, ended } = await clientWithAnEndedContact();
    const main = await add(clientId, { name: 'Mira Holt', role: 'Owner' }, true);
    const otherClient = await clientWithRecord(theWorld().alpha, theWorld().ada);
    const elsewhere = await add(otherClient, { name: 'Ned Price' });
    const mainMark = async (): Promise<unknown> =>
      await theWorld().db.admin.execute(
        `select to_record_id::text as person, is_main from public.record_links
          where link_type = 'contact' and from_record_id = $1 and is_main`,
        [clientId],
      );
    const before = await mainMark();
    expect(before).toEqual([{ person: main, is_main: true }]);
    const targets = [
      ['an ended link of the client', await linkOf(clientId, ended)],
      ["another client's live link", await linkOf(otherClient, elsewhere)],
      ['no link at all', randomUUID()],
    ] as const;
    for (const [what, target] of targets) {
      // oxlint-disable-next-line no-await-in-loop -- each call alone, in its own transaction
      const [answer] = await inAlpha(
        async (tx) =>
          await tx.query<{ readonly n: number }>(
            'select public.contact_link_set_main($1::uuid, $2::uuid) as n',
            [clientId, target],
          ),
      );
      expect(answer, what).toEqual({ n: 0 });
      // oxlint-disable-next-line no-await-in-loop -- read after each call
      expect(await mainMark(), what).toEqual(before);
    }
  });

  it('the conformance set holds, and names a grant given back, a view holding ended links and a history reaching past the business', async () => {
    expect(await domainModelConformance(theWorld().db.admin.execute)).toStrictEqual([]);
    const objects = async (breakage: (execute: Execute) => Promise<void>): Promise<string[]> =>
      (await whenTheSchemaIs(breakage)).map((finding) => finding.object);
    expect(
      await objects(async (execute) => {
        await execute('grant select (id) on public.record_links to ops_astro_app');
      }),
    ).toEqual(['record_links.ops_astro_app']);
    expect(
      await objects(async (execute) => {
        await execute(
          `create or replace view public.live_record_links as
             select * from public.record_links where ended_at is null or link_type = 'contact'`,
        );
      }),
    ).toEqual(['live_record_links']);
    expect(
      await objects(async (execute) => {
        await execute(
          `create or replace function public.contact_link_history(client_id uuid, person_id uuid)
             returns table (role text, started_at timestamptz, ended_at timestamptz)
             language sql stable security definer set search_path = pg_catalog, pg_temp
           as $$ select l.role, l.started_at, l.ended_at from public.record_links l
                  where l.link_type = 'contact' and l.from_record_id = client_id
                    and l.to_record_id = person_id $$`,
        );
      }),
    ).toEqual(['contact_link_history']);
    expect(
      await objects(async (execute) => {
        await execute('create role planted_link_member nologin');
        await execute('grant ops_astro_link_path to planted_link_member');
      }),
    ).toEqual(['ops_astro_link_path.members']);
  });
});
