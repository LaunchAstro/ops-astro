// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Answers saved while an upgrade runs, each on its own connection: an answer held open is carried; an upgrade held open refuses a waiting answer naming the earlier release and leaves the earlier answers unchanged, while one naming the new release lands on it; two upgrades at once make one new record; an archive held open refuses the waiting upgrade.
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// Answers saved while an upgrade runs, each writer on its own connection. An upgrade locks the
// client row before it reads the answers it carries, as every answer does before it writes, so
// an answer is wholly before the upgrade, and carried, or wholly after it, on the new release.
// Each proof is ordered by what the database reports, never by a sleep: an answer held open
// makes the upgrade wait, and its value is carried; an upgrade held open makes an answer wait,
// and once it commits an answer naming the earlier release is refused with the earlier answers
// unchanged, while one naming the new release lands on it. Two upgrades at once make one new
// record, and the second is refused by name. An archive held open makes the upgrade wait, and
// once it commits the upgrade is refused. A questionnaire read an upgrade commits in the middle
// of shows the client wholly before it: its current record is never listed among its earlier
// ones. A record of a release this build does not hold, as a later build would make, stands as
// the client's current one, so this build refuses answers, submits and upgrades for that client
// rather than take them on the record the later build moved it off. Every name and answer is
// made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { upgradeVoiceAnswers } from '../../packages/core-records/src/voice/upgrade-store.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { readQuestionnaire } from '../../packages/core-commands/src/reads/questionnaire-read.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import {
  FIRST_ANSWERS,
  FIRST_VERSION,
  NAME,
  SECOND_VERSION,
  WORDS,
  releaseFirst,
  releaseSecond,
  said,
} from './brand-voice-upgrade-releases.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('brand voice upgrade race: DATABASE_URL is unset, so nothing below ran.');
}

describe.skipIf(serverUrl === undefined)('brand voice answers saved while an upgrade runs', () => {
  let db: FreshDatabase;
  let businessId: string;
  let actorId: string;
  /** Clients answered on the first release before the second was released, taken in turn. */
  const waiting: string[] = [];

  const answerIn = async (
    tx: TenantQuery,
    clientId: string,
    version: string,
    code: string,
    value: unknown,
  ): Promise<string> => {
    const saved = await saveVoiceAnswer(tx, {
      clientId,
      version,
      questionCode: code,
      value,
      actorId,
      operationId: randomUUID(),
    });
    return saved.ok ? 'ok' : saved.refusal.code;
  };

  const upgradeIn = async (tx: TenantQuery, clientId: string): Promise<string> => {
    const moved = await upgradeVoiceAnswers(tx, {
      clientId,
      toVersion: SECOND_VERSION,
      actorId,
      operationId: randomUUID(),
    });
    return moved.ok ? 'ok' : moved.refusal.code;
  };

  /** One write on a connection of its own, closed after. */
  const own = async <T>(work: (tx: TenantQuery) => Promise<T>): Promise<T> => {
    const connection = connect(db.appUrl, { source: 'racer' });
    try {
      return await connection.withBusiness(businessId as BusinessId, work);
    } finally {
      await connection.close();
    }
  };

  /** Every brand voice record of a client, with its version and answers, oldest first. */
  const recordsOf = async (
    clientId: string,
  ): Promise<readonly { readonly id: string; readonly data: Record<string, unknown> }[]> =>
    await db.admin.execute(
      `select r.id::text as id, r.data from public.record_links l
         join public.records r on r.id = l.to_record_id
        where l.link_type = 'brand_voice' and l.from_record_id = $1
        order by r.created_at, r.id`,
      [clientId],
    );

  const onVersion = async (clientId: string, version: string): Promise<Record<string, unknown>> => {
    const found = (await recordsOf(clientId)).find(
      (one) => one.data['questionnaire_version'] === version,
    );
    if (found === undefined) throw new Error(`no ${version} record for ${clientId}`);
    return found.data;
  };

  const next = (): string => {
    const clientId = waiting.shift();
    if (clientId === undefined) throw new Error('no client answered on the first release is left');
    return clientId;
  };

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'bu' });
    businessId = await insertBusiness(db.app, 'upgrade-race');
    actorId = await db.app.withBusiness(businessId, async (tx) => {
      await installTaskSpine(tx);
      return await insertActor(tx, await insertPerson(tx, 'Ada'));
    });
    releaseFirst();
    await db.app.withBusiness(businessId, async (tx) => {
      for (let index = 0; index < 6; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one client after another
        const [row] = await tx.query<{ readonly id: string }>(
          `insert into public.clients (business_id, id, name, created_by_actor_id)
           values ($1, gen_random_uuid(), $2, $3) returning id::text as id`,
          [businessId, `Upgrade Race ${index} ${randomUUID().slice(0, 6)}`, actorId],
        );
        const clientId = String(row?.id);
        for (const [code, value] of Object.entries(FIRST_ANSWERS)) {
          // oxlint-disable-next-line no-await-in-loop -- one answer after another
          expect(await answerIn(tx, clientId, FIRST_VERSION, code, value)).toBe('ok');
        }
        waiting.push(clientId);
      }
    });
    releaseSecond();
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('an answer held open makes the upgrade wait on the client row, and once it commits its value is carried', async () => {
    const clientId = next();
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await answerIn(tx, clientId, FIRST_VERSION, NAME, said('Held Joinery'))).toBe('ok');
    });
    try {
      const upgrading = own(async (tx) => await upgradeIn(tx, clientId));
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await upgrading).toBe('ok');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect((await onVersion(clientId, SECOND_VERSION))[NAME]).toEqual(said('Held Joinery'));
    expect((await onVersion(clientId, FIRST_VERSION))[NAME]).toEqual(said('Held Joinery'));
  });

  it('an upgrade held open makes answers wait on the client row; once it commits, one naming the earlier release is refused with the earlier answers unchanged, and one naming the new release lands on it', async () => {
    const clientId = next();
    const earlier = await onVersion(clientId, FIRST_VERSION);
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await upgradeIn(tx, clientId)).toBe('ok');
    });
    try {
      const stale = own(
        async (tx) => await answerIn(tx, clientId, FIRST_VERSION, NAME, said('Too late')),
      );
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await stale).toBe('VOICE_ANSWER_REFUSED');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect(await onVersion(clientId, FIRST_VERSION)).toEqual(earlier);
    const fresh = await own(
      async (tx) => await answerIn(tx, clientId, SECOND_VERSION, WORDS, said(['opt_madeup_w1'])),
    );
    expect(fresh).toBe('ok');
    expect((await onVersion(clientId, SECOND_VERSION))[WORDS]).toEqual(said(['opt_madeup_w1']));
    expect(await onVersion(clientId, FIRST_VERSION)).toEqual(earlier);
  });

  it('two upgrades at once make one new record, and the one that waited is refused by name', async () => {
    const clientId = next();
    const outcomes = await Promise.all([
      own(async (tx) => await upgradeIn(tx, clientId)),
      own(async (tx) => await upgradeIn(tx, clientId)),
    ]);
    expect(outcomes.toSorted()).toEqual(['VOICE_UPGRADE_REFUSED', 'ok']);
    const versions = (await recordsOf(clientId)).map((one) => one.data['questionnaire_version']);
    expect(versions.toSorted()).toEqual([FIRST_VERSION, SECOND_VERSION].toSorted());
  });

  it('an archive held open makes an upgrade wait on the client row, and once it commits the upgrade is refused CLIENT_ARCHIVED with nothing written', async () => {
    const clientId = next();
    const before = await recordsOf(clientId);
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      await tx.query(
        'update public.clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
        [clientId, actorId],
      );
    });
    try {
      const upgrading = own(async (tx) => await upgradeIn(tx, clientId));
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await upgrading).toBe('CLIENT_ARCHIVED');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect(await recordsOf(clientId)).toEqual(before);
  });

  it('a questionnaire read that an upgrade commits in the middle of shows the client wholly before it, its current record never also an earlier one', async () => {
    const clientId = next();
    let upgraded = '';
    const seen = await own(async (tx) => {
      const between: TenantQuery = {
        businessId: tx.businessId,
        query: async <Row>(text: string, parameters?: readonly unknown[]) => {
          const rows = await tx.query<Row>(text, parameters);
          if (upgraded === '' && text.includes('public.live_record_links'))
            upgraded = await own(async (other) => await upgradeIn(other, clientId));
          return rows;
        },
      };
      return await readQuestionnaire(between, true, clientId);
    });
    expect(upgraded).toBe('ok');
    if (!('questionnaire' in seen)) throw new Error('the read was refused');
    const { questionnaire } = seen;
    expect(questionnaire.version).toBe(FIRST_VERSION);
    expect(questionnaire.earlier.map((one) => one.recordId)).not.toContain(questionnaire.recordId);
    expect(questionnaire.earlier).toEqual([]);
  });

  it('a record of a release this build does not hold stands as the client’s current one: answers, submits and upgrades for that client are refused and its earlier record is unchanged', async () => {
    const clientId = next();
    const later = 'madeup-2026-12-31-v9';
    const before = await onVersion(clientId, FIRST_VERSION);
    await own(async (tx) => {
      await tx.query(
        `with made as (
           insert into public.records (business_id, id, record_type_id, data)
           select $1, gen_random_uuid(), t.id, jsonb_build_object('questionnaire_version', $3::text)
             from public.record_types t where t.business_id = $1 and t.key = 'brand_voice'
           returning id)
         insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
         select $1, gen_random_uuid(), 'brand_voice', $2::uuid, made.id from made`,
        [businessId, clientId, later],
      );
    });
    expect(
      await own(async (tx) => await answerIn(tx, clientId, FIRST_VERSION, NAME, said('Stranded'))),
    ).toBe('VOICE_ANSWER_REFUSED');
    const submitted = await own(
      async (tx) =>
        await submitVoiceQuestionnaire(tx, { clientId, actorId, operationId: randomUUID() }),
    );
    expect(submitted.ok ? 'ok' : submitted.refusal.code).toBe('VOICE_NOT_READY');
    expect(await own(async (tx) => await upgradeIn(tx, clientId))).toBe('VOICE_UPGRADE_REFUSED');
    const read = await own(async (tx) => await readQuestionnaire(tx, true, clientId));
    if (!('questionnaire' in read)) throw new Error('the read was refused');
    expect(read.questionnaire.version).toBe(later);
    expect(read.questionnaire.progress).toMatchObject({ total: 0, ready: false });
    expect(await onVersion(clientId, FIRST_VERSION)).toEqual(before);
  });
});
