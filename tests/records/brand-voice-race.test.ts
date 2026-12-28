// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2715 race: first answers on a client with no brand voice record, each on its own connection, make exactly one record and one link: the second waits on the client row while the first is open; six at once keep every change; an archive racing an answer leaves the answer before it or nothing.
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// First answers at once (#2715, spec #2712): a client with no brand voice record gets exactly
// one record and one link however many first answers arrive together, because every answer
// locks the client row before it looks for the record. Each writer is on its own connection.
// The first proof is ordered by what the database reports, never by a sleep: one first answer
// is held open after it made the record, the second is seen parked on the client row, then the
// first commits and the second finds its record. Six first answers at once make one record
// too, every change kept; an archive racing an answer leaves the answer before it or nothing.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('brand voice race: DATABASE_URL is unset, so nothing below ran.');
}

const LINE = 'q_9b3091711feb';
const SHORT = 'q_05268226b798';
const said = (main: string): Record<string, string> => ({ main, followup: '', note: '' });

interface Counted {
  readonly records: number;
  readonly links: number;
  readonly answers: Record<string, unknown> | null;
}

describe.skipIf(serverUrl === undefined)('brand voice first answers at once', () => {
  let db: FreshDatabase;
  let businessId: string;
  let actorId: string;

  const answerIn = async (
    tx: TenantQuery,
    clientId: string,
    questionCode: string,
    main: string,
  ): Promise<string> => {
    const saved = await saveVoiceAnswer(tx, {
      clientId,
      version: VOICE_V5.version,
      questionCode,
      value: said(main),
      actorId,
      operationId: randomUUID(),
    });
    return saved.ok ? 'ok' : saved.refusal.code;
  };

  /** One answer on a connection of its own, closed after. */
  const racer = async (clientId: string, questionCode: string, main: string): Promise<string> => {
    const own = connect(db.appUrl, { source: 'racer' });
    try {
      return await own.withBusiness(
        businessId as BusinessId,
        async (tx) => await answerIn(tx, clientId, questionCode, main),
      );
    } finally {
      await own.close();
    }
  };

  const newClient = async (): Promise<string> =>
    await db.app.withBusiness(businessId, async (tx) => {
      const [row] = await tx.query<{ readonly id: string }>(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, gen_random_uuid(), $2, $3) returning id::text as id`,
        [businessId, `Race Client ${randomUUID().slice(0, 6)}`, actorId],
      );
      return String(row?.id);
    });

  const counts = async (clientId: string): Promise<Counted> => {
    const [row] = await db.admin.execute<Counted>(
      `select (select count(distinct l.to_record_id)::int from public.record_links l
                where l.link_type = 'brand_voice' and l.from_record_id = $1) as records,
              (select count(*)::int from public.record_links l
                where l.link_type = 'brand_voice' and l.from_record_id = $1) as links,
              (select r.data - 'questionnaire_version' from public.record_links l
                 join public.records r on r.id = l.to_record_id
                where l.link_type = 'brand_voice' and l.from_record_id = $1
                order by l.created_at limit 1) as answers`,
      [clientId],
    );
    return row ?? { records: -1, links: -1, answers: null };
  };

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'br' });
    businessId = await insertBusiness(db.app, 'race');
    actorId = await db.app.withBusiness(businessId, async (tx) => {
      await installTaskSpine(tx);
      return await insertActor(tx, await insertPerson(tx, 'Ada'));
    });
    // The type is installed and committed first, so no proof below waits on its key instead.
    expect(await racer(await newClient(), LINE, 'Installs The Type')).toBe('ok');
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('a second first answer waits on the client row while the first is open, then finds its record: one record, one link, both answers', async () => {
    const clientId = await newClient();
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await answerIn(tx, clientId, LINE, 'Held Co')).toBe('ok');
    });
    try {
      const second = racer(clientId, SHORT, 'Waiting');
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await second).toBe('ok');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect(await counts(clientId)).toEqual({
      records: 1,
      links: 1,
      answers: { [LINE]: said('Held Co'), [SHORT]: said('Waiting') },
    });
  });

  it('six first answers to one question at once make one record and one link, and every change is kept', async () => {
    const clientId = await newClient();
    const names = ['A', 'B', 'C', 'D', 'E', 'F'].map((letter) => `${letter} Co`);
    expect(await Promise.all(names.map(async (name) => await racer(clientId, LINE, name)))).toEqual(
      names.map(() => 'ok'),
    );
    const held = await counts(clientId);
    expect(held).toMatchObject({ records: 1, links: 1 });
    expect(names).toContain((held.answers?.[LINE] as { main?: string } | undefined)?.main);
    const [history] = await db.admin.execute<{ readonly n: number; readonly revisions: number }>(
      `select count(*)::int as n, count(distinct revision)::int as revisions
         from public.record_field_changes c
         join public.record_links l on l.to_record_id = c.record_id
        where l.from_record_id = $1 and c.field_key = $2`,
      [clientId, LINE],
    );
    expect(history).toEqual({ n: 6, revisions: 6 });
  });

  it('an archive racing a first answer leaves the answer before the archive, or nothing', async () => {
    const clientId = await newClient();
    const archiver = connect(db.appUrl, { source: 'archiver' });
    try {
      const archive = archiver.withBusiness(businessId as BusinessId, async (tx) => {
        await tx.query(
          'update public.clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
          [clientId, actorId],
        );
      });
      const [answered] = await Promise.all([racer(clientId, LINE, 'Racing Co'), archive]);
      const after = await counts(clientId);
      if (answered === 'ok') expect(after).toMatchObject({ records: 1, links: 1 });
      else {
        expect(answered).toBe('CLIENT_ARCHIVED');
        expect(after).toMatchObject({ records: 0, links: 0 });
      }
    } finally {
      await archiver.close();
    }
  });
});
