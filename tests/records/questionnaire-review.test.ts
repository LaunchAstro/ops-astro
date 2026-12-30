// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client reviews its voice pack (#2740): each save is kept and read back, a stale one is refused
// and writes nothing, a note alone is kept and does not count, and only the latest pack and its
// own samples take a review. No word of a review is in an answer, a refusal or an audit row. The
// application can never change or remove a save, and erasing the client's record takes them. All
// made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { connect, type BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { eraseIn } from './client-voice-erasure-world.ts';
import { OK } from './questionnaire-pack-world.ts';
import {
  SAMPLE,
  feedback,
  grade,
  packedClient,
  reviewOf,
  reviewsStored,
  type PackedClient,
} from './questionnaire-review-world.ts';

useClientsWorld();

const NOTE = 'CANARY-review-note';

/** A later pack of the client, as a next round leaves it, written by hand; its id. */
async function laterPack(client: PackedClient): Promise<string> {
  const packId = randomUUID();
  await harness.world.db.admin.execute(
    `insert into public.brand_voice_packs
       (business_id, id, client_id, questionnaire_version, round, submission_id, fingerprint,
        parts, samples, published_by_actor_id, operation_id)
     select business_id, $2, client_id, questionnaire_version, round + 1, submission_id,
            fingerprint, parts, samples, published_by_actor_id, 'later'
       from public.brand_voice_packs where id = $1`,
    [client.packId, packId],
  );
  return packId;
}

describe.skipIf(serverUrl === undefined)('a client’s review of its voice pack', () => {
  it('keeps a grade, a note and the feedback, and gives the latest of each back', async () => {
    const client = await packedClient('Review Kept');
    expect(await reviewOf(client)).toEqual({ samples: [], feedback: null });
    const first = await grade(client, { note: NOTE });
    expect(outcome(first)).toEqual(OK);
    expect(first.body['detail']).toEqual({
      clientId: client.clientId,
      packId: client.packId,
      sampleId: SAMPLE,
      revision: 1,
    });
    expect(
      outcome(await grade(client, { verdict: 'sounds_like_us', expectedRevision: 1 })),
    ).toEqual(OK);
    expect(outcome(await grade(client, { sampleId: 'faq-2', verdict: null, note: NOTE }))).toEqual(
      OK,
    );
    const said = { whatWorks: NOTE, whatToChange: 'Shorter', otherNotes: '' };
    expect(outcome(await feedback(client, said))).toEqual(OK);
    expect(await reviewOf(client)).toEqual({
      samples: [
        { sampleId: 'faq-2', verdict: null, note: NOTE, revision: 1 },
        { sampleId: SAMPLE, verdict: 'sounds_like_us', note: '', revision: 2 },
      ],
      feedback: { ...said, revision: 1 },
    });
    // A teammate reads the pack and is told of no review here.
    expect(await reviewOf(client, harness.world.ada.token)).toBeNull();
  });

  it('refuses a save made on an older revision, and writes nothing', async () => {
    const client = await packedClient('Review Stale');
    expect(outcome(await grade(client, { note: NOTE }))).toEqual(OK);
    expect(outcome(await feedback(client, { whatWorks: NOTE }))).toEqual(OK);
    const before = await reviewsStored();
    const answers = [
      await grade(client, { expectedRevision: 0 }),
      await feedback(client, { expectedRevision: 0 }),
      await grade(client, { expectedRevision: 2 }),
      await feedback(client, { expectedRevision: 2 }),
    ];
    for (const stale of answers) {
      expect(outcome(stale)).toEqual({ status: 409, code: 'VERSION_STALE' });
      expect(stale.body['names']).toEqual(['expectedRevision']);
      expect(stale.text).not.toContain(NOTE);
    }
    expect(await reviewsStored()).toBe(before);
  });

  it('answers a resend as the first, and saves once', async () => {
    const client = await packedClient('Review Resent');
    const operationId = randomUUID();
    const first = await grade(client, { operationId });
    const again = await grade(client, { operationId });
    expect(outcome(again)).toEqual(OK);
    expect(again.body['detail']).toEqual(first.body['detail']);
    expect(await reviewOf(client)).toMatchObject({ samples: [{ revision: 1 }] });
  });

  it('refuses a sample the pack does not have, a wrong field and an earlier round, by name', async () => {
    const client = await packedClient('Review Refused');
    const before = await reviewsStored();
    for (const [field, value] of [
      ['sampleId', 'website-page-3'],
      ['verdict', 'perfect'],
      ['note', NOTE.repeat(400)],
      ['expectedRevision', -1],
      ['expectedRevision', '0'],
      ['packId', NOTE],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one wrong field after another
      const refused = await grade(client, { [field]: value });
      expect(outcome(refused), field).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
      expect(refused.body['names'], field).toEqual([field]);
      expect(refused.text, field).not.toContain(NOTE);
    }
    expect(outcome(await feedback(client, { whatToChange: 5 }))).toEqual({
      status: 422,
      code: 'FIELD_VALUE_INVALID',
    });
    const later = await laterPack(client);
    const closed = { status: 409, code: 'VOICE_REVIEW_CLOSED' };
    expect(outcome(await grade(client))).toEqual(closed);
    expect(outcome(await feedback(client))).toEqual(closed);
    expect(await reviewsStored()).toBe(before);
    expect(outcome(await grade({ ...client, packId: later }))).toEqual(OK);
  });

  it('refuses an archived client', async () => {
    const client = await packedClient('Review Archived');
    const { clientId } = client;
    const archived = await as('/client/archive', { operationId: randomUUID(), clientId });
    expect(outcome(archived)).toEqual(OK);
    expect(outcome(await grade(client))).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
  });

  it('puts no word of a review in the audit chain', async () => {
    const client = await packedClient('Review Audited');
    expect(outcome(await grade(client, { note: NOTE }))).toEqual(OK);
    expect(outcome(await feedback(client, { otherNotes: NOTE }))).toEqual(OK);
    expect(outcome(await grade(client, { note: NOTE }))).toMatchObject({ code: 'VERSION_STALE' });
    for (const table of ['audit_events', 'operations']) {
      // oxlint-disable-next-line no-await-in-loop -- one table after another
      const rows = await harness.world.db.admin.execute<Record<string, unknown>>(
        `select t::text as row from public.${table} t where command like 'voice_review.%'`,
      );
      expect(rows.length, table).toBeGreaterThan(0);
      expect(JSON.stringify(rows), table).not.toContain(NOTE);
    }
  });
});

/** What the application gets for a statement of its own: done, or the database’s code. */
const attempt = async (statement: string, values: readonly unknown[]): Promise<string> =>
  await harness.world.db.app
    .withBusiness(harness.world.alpha, async (tx) => await tx.query(statement, [...values]))
    .then(
      () => 'done',
      (error: unknown) => String((error as { readonly code?: unknown }).code),
    );

/** How many saved grades and feedbacks a client still has. */
const left = async (clientId: string): Promise<number | undefined> => {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    `select ((select count(*) from public.voice_review_verdicts where client_id = $1)
           + (select count(*) from public.voice_review_feedback where client_id = $1))::int as n`,
    [clientId],
  );
  return row?.n;
};

describe.skipIf(serverUrl === undefined)('a saved voice review', () => {
  it('can be neither changed nor removed by the application, nor name another client’s pack', async () => {
    const client = await packedClient('Review Fixed');
    const other = await packedClient('Review Fixed Other');
    expect(outcome(await grade(client))).toEqual(OK);
    expect(outcome(await feedback(client))).toEqual(OK);
    const before = await reviewsStored();
    for (const table of ['voice_review_verdicts', 'voice_review_feedback'])
      for (const statement of [
        `update public.${table} set revision = 9 where client_id = $1`,
        `delete from public.${table} where client_id = $1`,
      ])
        // oxlint-disable-next-line no-await-in-loop -- one statement after another
        expect(await attempt(statement, [client.clientId]), statement).toBe('42501');
    expect(
      await attempt(
        `insert into public.voice_review_verdicts
           (business_id, client_id, pack_id, sample_id, revision, verdict, note,
            saved_by_actor_id, operation_id)
         select business_id, client_id, $2::uuid, sample_id, 5, verdict, note, saved_by_actor_id,
                'crossed'
           from public.voice_review_verdicts where client_id = $1`,
        [client.clientId, other.packId],
      ),
    ).toBe('23503');
    expect(await reviewsStored()).toBe(before);
  });

  it('goes with its client’s record in the runbook’s erasure, and no other review does', async () => {
    const erased = await packedClient('Review Erased');
    const kept = await packedClient('Review Not Erased');
    for (const client of [erased, kept]) {
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      expect([outcome(await grade(client)), outcome(await feedback(client))]).toEqual([OK, OK]);
    }
    const connection = connect(harness.world.db.appUrl, { source: 'erasure' });
    try {
      const { alpha } = harness.world;
      await connection.withBusiness(alpha as BusinessId, async (tx) => {
        await eraseIn(tx, alpha, erased.clientId);
      });
    } finally {
      await connection.close();
    }
    expect(await left(erased.clientId)).toBe(0);
    expect(await left(kept.clientId)).toBe(2);
  });
});
