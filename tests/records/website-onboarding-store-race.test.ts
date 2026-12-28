// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Website answers and submits at once, each on its own connection: a second first answer waits on the client row and finds the record (one record, one link); a submit waiting behind an open answer snapshots it whole at its revision; first website and brand voice answers at once make one record each; an archive racing an answer leaves it before or nothing.
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// Website answers and submits at once, each on its own connection. Every website write locks
// the client row first, as the brand voice writes do, so: a second first answer waits on the row
// while the first is open and then finds its record (one record, one link); a submit waiting
// behind an open answer snapshots that answer, never half of it; a first website answer and a
// first brand voice answer at once make one record of each; and an archive racing a website
// answer leaves the answer before it or nothing. Ordered by what the database reports, never by
// a sleep. Every name is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connect,
  type BusinessId,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { saveWebsiteAnswer } from '../../packages/core-records/src/voice/website-store.ts';
import { submitWebsiteQuestionnaire } from '../../packages/core-records/src/voice/website-submissions.ts';
import {
  VOICE_V5,
  WEBSITE_V1,
  websiteQuestionShows,
  type VoiceAnswer,
} from '../../packages/core-records/src/voice/index.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('website onboarding race: DATABASE_URL is unset, so nothing below ran.');
}

const code = (sourceId: string): string =>
  WEBSITE_V1.questions.find((question) => question.sourceId === sourceId)?.code ?? sourceId;
const PHONE = code('w-facts-phone');
const AREAS = code('w-search-areas');
const said = (main: string | readonly string[]): VoiceAnswer => ({
  main: typeof main === 'string' ? main : [...main],
  followup: '',
  note: '',
});

/** A value its rules take for a required website question. */
function meeting(question: (typeof WEBSITE_V1.questions)[number]): VoiceAnswer {
  if (question.linkHosts.length > 0) return said('https://drive.google.com/drive/folders/madeup');
  if (question.control.kind === 'repeatable-fields')
    return said([question.control.fields.map((field) => `${field}: Made-up`).join('\n')]);
  if (question.kind === 'yn') return said('No');
  if (question.kind === 'pick') return said(question.options[0]?.code ?? '');
  if (question.kind === 'tick') return said([question.options[0]?.code ?? '']);
  return said('Made-up answer');
}

/** Every shown required website question met, each with a value its rules take. */
function requiredAnswers(): Record<string, VoiceAnswer> {
  const held: Record<string, VoiceAnswer> = {};
  for (let round = 0; round < 6; round += 1) {
    for (const question of WEBSITE_V1.questions) {
      const due =
        question.required &&
        question.fallbackFor === null &&
        held[question.code] === undefined &&
        websiteQuestionShows(WEBSITE_V1, held, question.code);
      if (due) held[question.code] = meeting(question);
    }
  }
  return held;
}

describe.skipIf(serverUrl === undefined)('website answers and submits at once', () => {
  let db: FreshDatabase;
  let businessId: string;
  let actorId: string;

  const answerIn = async (
    tx: TenantQuery,
    clientId: string,
    questionCode: string,
    value: VoiceAnswer,
  ): Promise<string> => {
    const saved = await saveWebsiteAnswer(tx, {
      clientId,
      version: WEBSITE_V1.version,
      questionCode,
      value,
      actorId,
      operationId: randomUUID(),
    });
    return saved.ok ? 'ok' : saved.refusal.code;
  };

  const own = async <T>(work: (tx: TenantQuery) => Promise<T>): Promise<T> => {
    const connection = connect(db.appUrl, { source: 'racer' });
    try {
      return await connection.withBusiness(businessId as BusinessId, work);
    } finally {
      await connection.close();
    }
  };

  const newClient = async (): Promise<string> =>
    await db.app.withBusiness(businessId, async (tx) => {
      const [row] = await tx.query<{ readonly id: string }>(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, gen_random_uuid(), $2, $3) returning id::text as id`,
        [businessId, `Web Race ${randomUUID().slice(0, 6)}`, actorId],
      );
      return String(row?.id);
    });

  const linked = async (clientId: string, linkType: string) => {
    const [row] = await db.admin.execute<{ records: number; links: number; answers: unknown }>(
      `select (select count(distinct l.to_record_id)::int from public.record_links l
                where l.link_type = $2 and l.from_record_id = $1) as records,
              (select count(*)::int from public.record_links l
                where l.link_type = $2 and l.from_record_id = $1) as links,
              (select r.data - 'questionnaire_version' from public.record_links l
                 join public.records r on r.id = l.to_record_id
                where l.link_type = $2 and l.from_record_id = $1
                order by l.created_at limit 1) as answers`,
      [clientId, linkType],
    );
    return row;
  };

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'wr' });
    businessId = await insertBusiness(db.app, 'web-race');
    actorId = await db.app.withBusiness(businessId, async (tx) => {
      await installTaskSpine(tx);
      return await insertActor(tx, await insertPerson(tx, 'Ada'));
    });
    // Both types installed and committed first, so no proof below waits on a type's key instead.
    const first = await newClient();
    expect(await own(async (tx) => await answerIn(tx, first, PHONE, said('07 5550 0000')))).toBe(
      'ok',
    );
    await own(async (tx) => {
      await saveVoiceAnswer(tx, {
        clientId: first,
        version: VOICE_V5.version,
        questionCode: 'q_9b3091711feb',
        value: said('Installs The Type'),
        actorId,
        operationId: randomUUID(),
      });
    });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('a second first website answer waits on the client row while the first is open, then finds its record: one record, one link, both answers', async () => {
    const clientId = await newClient();
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await answerIn(tx, clientId, PHONE, said('07 5550 0001'))).toBe('ok');
    });
    try {
      const second = own(async (tx) => await answerIn(tx, clientId, AREAS, said('Elm Creek')));
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      expect(await second).toBe('ok');
    } finally {
      await holder.letGo().catch(() => null);
    }
    expect(await linked(clientId, 'website_onboarding')).toEqual({
      records: 1,
      links: 1,
      answers: { [PHONE]: said('07 5550 0001'), [AREAS]: said('Elm Creek') },
    });
  });

  it('a submit waiting behind an open answer snapshots that answer whole, at the revision it made', async () => {
    const clientId = await newClient();
    const ready = requiredAnswers();
    await own(async (tx) => {
      for (const [question, value] of Object.entries(ready)) {
        // oxlint-disable-next-line no-await-in-loop -- one answer after another, in one transaction
        expect(await answerIn(tx, clientId, question, value)).toBe('ok');
      }
    });
    const holder = await hold(db.appUrl, businessId, async (tx) => {
      expect(await answerIn(tx, clientId, AREAS, said('Held Creek'))).toBe('ok');
    });
    try {
      const submit = own(
        async (tx) =>
          await submitWebsiteQuestionnaire(tx, { clientId, actorId, operationId: randomUUID() }),
      );
      await waitingOn(db.admin, 'transactionid', 'public.clients');
      await holder.letGo();
      const submitted = await submit;
      expect(submitted.ok).toBe(true);
    } finally {
      await holder.letGo().catch(() => null);
    }
    const [row] = await db.admin.execute<{ answers: Record<string, unknown>; matches: boolean }>(
      `select s.answers, s.record_revision = r.revision as matches
         from public.questionnaire_submissions s
         join public.record_links l on l.from_record_id = s.client_id and l.link_type = 'website_onboarding'
         join public.records r on r.id = l.to_record_id
        where s.client_id = $1 and s.form = 'website_onboarding'`,
      [clientId],
    );
    expect(row?.answers[AREAS]).toEqual(said('Held Creek'));
    expect(row?.matches).toBe(true);
  });

  it('a first website answer and a first brand voice answer at once make one record of each', async () => {
    const clientId = await newClient();
    const [web, voice] = await Promise.all([
      own(async (tx) => await answerIn(tx, clientId, PHONE, said('07 5550 0002'))),
      own(async (tx) => {
        const saved = await saveVoiceAnswer(tx, {
          clientId,
          version: VOICE_V5.version,
          questionCode: 'q_9b3091711feb',
          value: said('Both At Once'),
          actorId,
          operationId: randomUUID(),
        });
        return saved.ok ? 'ok' : saved.refusal.code;
      }),
    ]);
    expect([web, voice]).toEqual(['ok', 'ok']);
    expect(await linked(clientId, 'website_onboarding')).toMatchObject({ records: 1, links: 1 });
    expect(await linked(clientId, 'brand_voice')).toMatchObject({ records: 1, links: 1 });
  });

  it('an archive racing a first website answer leaves the answer before the archive, or nothing', async () => {
    const clientId = await newClient();
    const archive = own(async (tx) => {
      await tx.query(
        'update public.clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
        [clientId, actorId],
      );
    });
    const [answered] = await Promise.all([
      own(async (tx) => await answerIn(tx, clientId, PHONE, said('07 5550 0003'))),
      archive,
    ]);
    const after = await linked(clientId, 'website_onboarding');
    if (answered === 'ok') expect(after).toMatchObject({ records: 1, links: 1 });
    else {
      expect(answered).toBe('CLIENT_ARCHIVED');
      expect(after).toMatchObject({ records: 0, links: 0 });
    }
  });
});
