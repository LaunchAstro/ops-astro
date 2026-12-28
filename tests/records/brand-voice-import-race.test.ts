// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A voice app copy and a client's first answer, each on its own connection, make one brand voice record and one link: a first answer waits on the client row while a copy is open and lands on the copied record; a copy waits while a first answer is open and is refused with the answer kept; three of each at once still make one record and one link.
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// A voice app copy and a client's first answer at once, each writer on its own connection. The
// database holds no rule of one brand voice record per client, since a client keeps one record
// per release it answered on: one record per client rests on every writer locking the client row
// before it looks for the record. Each proof is ordered by what the database reports, never by a
// sleep. A copy held open makes a first answer wait on the client row, and the answer then lands
// on the copied record; a first answer held open makes a copy wait, and the copy is then refused
// with the answer kept. Copies and first answers all at once still make one record and one link.
// Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { importVoiceSpace } from '../../packages/core-records/src/voice/import-store.ts';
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
  console.warn('brand voice import race: DATABASE_URL is unset, so nothing below ran.');
}

const LINE = 'q_9b3091711feb';
const SHORT = 'q_05268226b798';
const said = (main: string): Record<string, string> => ({ main, followup: '', note: '' });

interface Counted {
  readonly records: number;
  readonly links: number;
  readonly answers: Record<string, unknown> | null;
}

describe.skipIf(serverUrl === undefined)('a voice app copy and a first answer at once', () => {
  let db: FreshDatabase;
  let businessId: string;
  let actorId: string;

  const answerIn = async (tx: TenantQuery, clientId: string, main: string): Promise<string> => {
    const saved = await saveVoiceAnswer(tx, {
      clientId,
      version: VOICE_V5.version,
      questionCode: SHORT,
      value: said(main),
      actorId,
      operationId: randomUUID(),
    });
    return saved.ok ? 'ok' : saved.refusal.code;
  };

  const copyIn = async (tx: TenantQuery, clientId: string, main: string): Promise<string> => {
    const copied = await importVoiceSpace(tx, {
      clientId,
      answers: { [LINE]: said(main) },
      unmapped: [],
      submittedAt: null,
      apply: true,
      actorId,
      operationId: randomUUID(),
    });
    return copied.ok ? 'ok' : copied.refusal.code;
  };

  /** One write on a connection of its own, closed after. */
  const racer = async (
    write: (tx: TenantQuery, clientId: string, main: string) => Promise<string>,
    clientId: string,
    main: string,
  ): Promise<string> => {
    const own = connect(db.appUrl, { source: 'racer' });
    try {
      return await own.withBusiness(
        businessId as BusinessId,
        async (tx) => await write(tx, clientId, main),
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
        [businessId, `Copy Race ${randomUUID().slice(0, 6)}`, actorId],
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
    db = await createFreshDatabase({ part: 'bir' });
    businessId = await insertBusiness(db.app, 'copy-race');
    actorId = await db.app.withBusiness(businessId, async (tx) => {
      await installTaskSpine(tx);
      return await insertActor(tx, await insertPerson(tx, 'Ada'));
    });
    // The type is installed and committed first, so no proof below waits on its key instead.
    expect(await racer(answerIn, await newClient(), 'Installs The Type')).toBe('ok');
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('a first answer waits on the client row while a copy is open, then lands on the copied record: one record, one link', async () => {
    const clientId = await newClient();
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await copyIn(tx, clientId, 'Copied Co')).toBe('ok');
    });
    try {
      const second = racer(answerIn, clientId, 'Answered While Copying');
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await second).toBe('ok');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect(await counts(clientId)).toEqual({
      records: 1,
      links: 1,
      answers: { [LINE]: said('Copied Co'), [SHORT]: said('Answered While Copying') },
    });
  });

  it('a copy waits on the client row while a first answer is open, then is refused: one record, one link, the answer kept', async () => {
    const clientId = await newClient();
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await answerIn(tx, clientId, 'Own Words')).toBe('ok');
    });
    try {
      const copy = racer(copyIn, clientId, 'Copied Too Late');
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await copy).toBe('VOICE_ALREADY_ANSWERED');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect(await counts(clientId)).toEqual({
      records: 1,
      links: 1,
      answers: { [SHORT]: said('Own Words') },
    });
  });

  it('three copies and three first answers at once make one record and one link, and at most one copy lands', async () => {
    const clientId = await newClient();
    const writes = ['A', 'B', 'C'].flatMap((letter) => [
      racer(copyIn, clientId, `Copy ${letter}`),
      racer(answerIn, clientId, `Answer ${letter}`),
    ]);
    const outcomes = await Promise.all(writes);
    const copies = outcomes.filter((_, at) => at % 2 === 0);
    expect(outcomes.filter((_, at) => at % 2 === 1)).toEqual(['ok', 'ok', 'ok']);
    expect(copies.filter((code) => code === 'ok').length).toBeLessThanOrEqual(1);
    for (const code of copies) expect(['ok', 'VOICE_ALREADY_ANSWERED']).toContain(code);
    expect(await counts(clientId)).toMatchObject({ records: 1, links: 1 });
  });
});
