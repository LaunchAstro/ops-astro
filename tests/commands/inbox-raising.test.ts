// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: its reason is in tests/db/suites-history.json
/* eslint-disable max-lines -- one database world, and the cases that share it */
//
// INB-1 raised on transition and INB-1 mention (INB-1b, supporting checklist
// lines C4, C7, C18 and C29). Every case goes through the mounted API, so an
// item is raised by the command that made the transition, inside its
// transaction, and read straight after the answer with no worker running.
//
// The reasons CS-16.8 names, each raised once: a decision for every person who
// holds decide on the task; a finished run (owed nothing) and a failed run
// waiting on its launcher, to the person who authorised the lease; an
// assignment; a mention; and an incident. A client comment waits on a stored
// paid-client entitlement, which this head lacks, so an outside party is
// raised nothing, login or not.
// A superseding proposal withdraws its predecessor's items and raises new ones.
// A refused transition raises none, and a recovery pass raises none.
//
// The separations are named: business to business (another business's decider
// is never a recipient and its reads see no item, and its person cannot be
// mentioned), client to client (a person holding read on one client's tasks is
// refused as a mention on the other client's task, by name) and person to
// person (an item reaches its recipient only, and the actor is never told of
// their own act).

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  readInboxItems,
  type InboxItem,
  type InboxReason,
} from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { replayRecordedTransitions } from '../../packages/core-runtime/src/index.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import { enrol, grantTo, WHOLE_BUSINESS, type Member } from './fixture.ts';
import {
  clearingWorld,
  decideBody,
  detailOf,
  ok,
  proposal,
  readable,
} from './inbox-clearing-world.ts';
import { tokenFor, type Answer, type ApiFixture } from '../api/fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one database world, and the cases that share it
describe.skipIf(serverUrl === undefined)('INB-1 raised on transition', () => {
  const w = clearingWorld('inb1b');
  const call = w.call.bind(w);
  const newTask = w.task;
  let fixture: ApiFixture;
  let reviewer: Member;
  let writer: Member;
  let writerToken: string;
  let clientStaff: Member;
  let outsider: string;
  let clientA: string;
  let bravo: string;
  let bravoDecider: string;

  const itemsOf = async (person: string): Promise<readonly InboxItem[]> =>
    await fixture.db.app.withBusiness(
      fixture.business,
      async (tx) => await readInboxItems(tx, person),
    );

  const open = async (person: string, reason: InboxReason): Promise<readonly InboxItem[]> =>
    (await itemsOf(person)).filter((i) => i.reason === reason && i.workState === 'open');

  const allItems = async (): Promise<number> =>
    Number(
      (
        await fixture.db.admin.execute<{ n: string }>(
          'select count(*)::text as n from public.inbox_items',
        )
      )[0]?.n,
    );

  // The clearing world's, with a client's staff member and an outside party
  // on client A, and a decider in the second business.
  beforeAll(async () => {
    ({ fixture, reviewer, writer, writerToken, bravo } = w);
    bravoDecider = w.bravoPerson;
    clientStaff = await enrol(fixture.db.app, fixture.business, 'Cleo Clientside');
    clientA = randomUUID();
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      // The commenting member reads the people directory, as every seeded
      // member does: a refusal names staff only to such a reader (#419).
      await grantTo(tx, fixture.member, 'read', WHOLE_BUSINESS, false, 'person');
      await grantTo(tx, clientStaff, 'read', { kind: 'party', id: clientA });
      // An outside party: a person with no membership, standing on client A. They
      // read only the tasks shared with them (#3032), which `shareWith` does.
      outsider = await insertPerson(tx, 'Olga Outside');
      await insertActor(tx, outsider);
      await grantTo(tx, { ...clientStaff, personId: outsider }, 'read', {
        kind: 'party',
        id: clientA,
      });
    });
    await fixture.db.app.withBusiness(bravo, async (tx) => {
      await grantTo(
        tx,
        { personId: bravoDecider, actorId: w.bravoActor, presented: fixture.agent },
        'decide',
      );
    });
  }, 120_000);

  const shareWith = async (personId: string, taskId: string): Promise<void> => {
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      await grantTo(tx, { ...clientStaff, personId }, 'read', { kind: 'record', id: taskId });
    });
  };

  it('raises one decision item per decide holder on a proposal, and none for anyone else', async () => {
    const task = await newTask('decide me');
    const gateId = detailOf(ok(await call('task.propose', proposal(task), writerToken)))['gateId'];
    for (const holder of [fixture.member.personId, reviewer.personId]) {
      // oxlint-disable-next-line no-await-in-loop
      const items = await open(holder, 'decision');
      expect(
        items.filter((i) => readable(i)).filter((i) => i.subjectRecordId === task.id),
      ).toMatchObject([{ factKind: 'gate', factId: gateId, owed: true, closedByPersonId: null }]);
    }
    expect(await open(writer.personId, 'decision')).toStrictEqual([]);
    const inBravo = await fixture.db.app.withBusiness(bravo, async (tx) => [
      ...(await tx.query('select id from public.inbox_items')),
      ...(await readInboxItems(tx, bravoDecider)),
    ]);
    expect(inBravo).toStrictEqual([]);
  });

  it('withdraws the superseded version item and raises one on the new gate', async () => {
    const task = await newTask('supersede me');
    const first = detailOf(ok(await call('task.propose', proposal(task))));
    const second = detailOf(
      ok(await call('task.propose', proposal(task, String(first['lineageId'])))),
    );
    const onTask = (await itemsOf(reviewer.personId))
      .filter((i) => readable(i))
      .filter((i) => i.subjectRecordId === task.id);
    expect(onTask.map((i) => [i.factId, i.workState, i.closedByPersonId])).toStrictEqual([
      [first['gateId'], 'withdrawn', null],
      [second['gateId'], 'open', null],
    ]);
  });

  it('raises nothing when the transition is refused', async () => {
    const task = await newTask('refuse me');
    const before = await allItems();
    const stale = await call('task.propose', { ...proposal(task), expectedRevision: task.rev + 5 });
    expect(stale.body['code']).toBe('VERSION_STALE');
    expect(await allItems()).toBe(before);
  });

  // eslint-disable-next-line max-lines-per-function -- one database world, and the cases that share it
  it('tells the launcher of a finished run (owed nothing) and of a failed one waiting on them', async () => {
    const settle = async (outcome: 'completed' | 'failed', successor?: unknown) => {
      const task = await newTask(`run ${outcome}`);
      const proposed = detailOf(ok(await call('task.propose', proposal(task))));
      const decided = detailOf(
        ok(
          await call('task.decide', {
            gateId: proposed['gateId'],
            versionId: proposed['versionId'],
            decision: 'approve',
            note: 'go',
          }),
        ),
      );
      const picked = detailOf(
        ok(
          await call(
            'task.pickup',
            { reservationId: decided['reservationId'], leaseSeconds: 600 },
            writerToken,
          ),
        ),
      );
      const settled = detailOf(
        ok(
          await call(
            'task.handback',
            { leaseId: picked['leaseId'], fence: picked['fence'], outcome, successor },
            writerToken,
          ),
        ),
      );
      return { task, runId: proposed['runId'], settled };
    };

    const done = await settle('completed', {
      purpose: 'follow_up',
      maximumMinor: 500,
      currency: 'AUD',
      payload: {},
      step: { kind: 'compose', payload: {} },
    });
    expect(
      (await open(fixture.member.personId, 'run_finished'))
        .filter((i) => readable(i))
        .filter((i) => i.subjectRecordId === done.task.id),
    ).toMatchObject([{ factKind: 'planned_run', factId: done.runId, owed: false }]);
    expect(await open(writer.personId, 'run_finished')).toStrictEqual([]);
    // The successor the handback wrote is a decision like any other.
    expect(
      (await open(reviewer.personId, 'decision')).filter((i) => readable(i)).map((i) => i.factId),
    ).toContain(done.settled['successorGateId']);

    const failed = await settle('failed');
    expect(
      (await open(fixture.member.personId, 'waiting_run'))
        .filter((i) => readable(i))
        .filter((i) => i.subjectRecordId === failed.task.id),
    ).toMatchObject([{ factKind: 'planned_run', factId: failed.runId, owed: true }]);
  });

  // #287 A2: the step went out and nothing was observed, so what it cost is unknown and the
  // hold stays. The launcher's move is owed, whatever the holder reported.
  // Copilot on #289: a successor proposed beside it hides the liability behind its own alert.
  const followUp = {
    purpose: 'follow_up',
    maximumMinor: 500,
    currency: 'AUD',
    payload: {},
    step: { kind: 'compose', payload: {} },
  };
  /** A person approves a gate (`task.decide`). */
  const approveGate = async (gate: Record<string, unknown>) =>
    detailOf(
      ok(
        await call('task.decide', {
          gateId: gate['gateId'],
          versionId: gate['versionId'],
          decision: 'approve',
          note: 'go',
        }),
      ),
    );
  const leaseOn = async (decided: Record<string, unknown>) =>
    detailOf(
      ok(
        await call(
          'task.pickup',
          { reservationId: decided['reservationId'], leaseSeconds: 600 },
          writerToken,
        ),
      ),
    );
  /**
   * AW-08: the plan's accept fires nothing; the agent hands its output back for
   * review, and only that accept launches the step (aw-08-plan-accept-gate).
   */
  const launchedThroughReview = async (
    proposed: Record<string, unknown>,
    step: Record<string, unknown>,
  ): Promise<{ at: Record<string, unknown>; runId: unknown }> => {
    const working = await leaseOn(await approveGate(proposed));
    const output = { ...followUp, purpose: 'reviewed_output', step };
    const handback = { leaseId: working['leaseId'], fence: working['fence'], outcome: 'completed' };
    const handed = detailOf(
      ok(await call('task.handback', { ...handback, successor: output }, writerToken)),
    );
    const launch = await approveGate({
      gateId: handed['successorGateId'],
      versionId: handed['successorVersionId'],
    });
    const picked = await leaseOn(launch);
    const [launched] = await fixture.db.admin.execute<{ run_id: string }>(
      'select run_id from public.reservations where id = $1',
      [launch['reservationId']],
    );
    return { at: { leaseId: picked['leaseId'], fence: picked['fence'] }, runId: launched?.run_id };
  };
  it.each([
    ['', undefined],
    [', a successor proposed beside it', followUp],
  ])(
    'a completed handback of a dispatched step owes the launcher an inbox item while its hold is an unknown liability%s',
    async (_beside, successor) => {
      const task = await newTask('dispatched then completed');
      const step = { kind: 'synthetic_comment', payload: {} };
      const proposed = detailOf(ok(await call('task.propose', { ...proposal(task), step })));
      const { at, runId } = await launchedThroughReview(proposed, step);
      ok(await call('task.dispatch', at, writerToken));
      const settled = detailOf(
        ok(await call('task.handback', { ...at, outcome: 'completed', successor }, writerToken)),
      );
      expect(settled).toMatchObject({
        reservationState: 'held',
        classification: { state: 'liability_unknown' },
      });
      const launcher = async (reason: InboxReason) =>
        (await open(fixture.member.personId, reason))
          .filter((i) => readable(i))
          .filter((i) => i.subjectRecordId === task.id);
      expect(await launcher('waiting_run')).toMatchObject([
        { factKind: 'planned_run', factId: runId, owed: true },
      ]);
      // The plan's own run finished at its hand-back; the launched run did not.
      const finished = await launcher('run_finished');
      expect(finished.filter((i) => i.factId === runId)).toStrictEqual([]);
      // The alert agrees, as observe's does for the same state: a person records the outcome.
      // Alerts are one row per transition: the reviewed output's gate came first.
      const alerts = await fixture.db.admin.execute(
        'select kind, waiting_reason from public.alerts where task_id = $1 order by raised_at, id',
        [task.id],
      );
      expect(alerts).toEqual([
        { kind: 'awaiting_person', waiting_reason: 'needs_approval' },
        { kind: 'awaiting_person', waiting_reason: 'liability_unknown' },
      ]);
    },
  );

  it('raises an assignment for the assignee, moves it on reassignment, and never for oneself', async () => {
    const task = await newTask('assign me');
    const assign = async (assignee: string, rev: number): Promise<number> =>
      Number(
        ok(
          await call('task.assign', {
            recordId: task.id,
            expectedRevision: rev,
            fields: { assignee },
          }),
        ).body['revision'],
      );
    const rev = await assign(writer.personId, task.rev);
    const forWriter = await open(writer.personId, 'assignment');
    expect(
      forWriter.filter((i) => readable(i)).filter((i) => i.subjectRecordId === task.id),
    ).toMatchObject([{ factKind: 'record', factId: task.id }]);
    expect(await open(reviewer.personId, 'assignment')).toStrictEqual([]);
    const rev2 = await assign(reviewer.personId, rev);
    expect(
      (await open(writer.personId, 'assignment'))
        .filter((i) => readable(i))
        .filter((i) => i.subjectRecordId === task.id),
    ).toStrictEqual([]);
    expect(
      (await open(reviewer.personId, 'assignment'))
        .filter((i) => readable(i))
        .filter((i) => i.subjectRecordId === task.id),
    ).toHaveLength(1);
    await assign(fixture.member.personId, rev2);
    expect(await open(fixture.member.personId, 'assignment')).toStrictEqual([]);
  });

  it('raises none on a recovery pass', async () => {
    const before = await allItems();
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      await replayRecordedTransitions(tx);
    });
    expect(await allItems()).toBe(before);
  });

  it('incident has a transition raiser', () => {
    const raising = readFileSync('packages/core-records/src/inbox/raise.ts', 'utf8');
    // eslint-disable-next-line require-unicode-regexp -- the proof's pattern, kept byte for byte
    expect(raising).toMatch(/reason:\s*'incident'/);
  });

  it('raises an incident for each task:manage holder when a cancel quarantines a marked hold', async () => {
    const task = await newTask('incident on me');
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      await grantTo(tx, reviewer, 'manage', { kind: 'record', id: task.id });
    });
    const proposed = detailOf(ok(await call('task.propose', proposal(task))));
    const decided = detailOf(
      ok(
        await call('task.decide', {
          gateId: proposed['gateId'],
          versionId: proposed['versionId'],
          decision: 'approve',
          note: 'go',
        }),
      ),
    );
    const picked = detailOf(
      ok(
        await call(
          'task.pickup',
          { reservationId: decided['reservationId'], leaseSeconds: 600 },
          writerToken,
        ),
      ),
    );
    // An observation arrived for this attempt: what the work did is unknown.
    await fixture.db.admin.execute(
      `update public.attempts set observed = true, state = 'quarantined' where id = $1`,
      [picked['attemptId']],
    );
    const cancel = { recordId: task.id, lineageId: proposed['lineageId'], reason: 'stop' };
    const cancelled = detailOf(ok(await call('task.cancel', cancel)));
    expect(cancelled['reservations']).toMatchObject([{ state: 'quarantined' }]);
    expect(await open(reviewer.personId, 'incident')).toMatchObject([
      { subjectRecordId: task.id, factKind: 'planned_run', factId: proposed['runId'], owed: true },
    ]);
    expect(await open(writer.personId, 'incident')).toStrictEqual([]);
    expect(await open(fixture.member.personId, 'incident')).toStrictEqual([]);
  });

  it('raises an incident for each remaining task:manage holder when an access ending quarantines a marked hold', async () => {
    const task = await newTask('incident on an ending');
    const leaver = await enrol(fixture.db.app, fixture.business, 'Lou Leaving');
    await fixture.db.app.withBusiness(fixture.business, async (tx) => {
      await grantTo(tx, reviewer, 'manage', { kind: 'record', id: task.id });
      await grantTo(tx, leaver, 'write');
      await grantTo(tx, fixture.member, 'manage', WHOLE_BUSINESS, false, 'access');
    });
    const proposed = detailOf(ok(await call('task.propose', proposal(task))));
    const gate = { gateId: String(proposed['gateId']), versionId: String(proposed['versionId']) };
    const decided = detailOf(ok(await call('task.decide', decideBody(gate))));
    const pickup = { reservationId: decided['reservationId'], leaseSeconds: 600 };
    const picked = detailOf(
      ok(await call('task.pickup', pickup, await tokenFor(leaver.presented.subject))),
    );
    // An observation arrived for this attempt: what the work did is unknown.
    await fixture.db.admin.execute(
      `update public.attempts set observed = true, state = 'quarantined' where id = $1`,
      [picked['attemptId']],
    );
    const ended = detailOf(ok(await call('access.end', { holderId: leaver.personId })));
    expect(ended['classifiedHolds']).toStrictEqual([decided['reservationId']]);
    const held = 'select state from public.reservations where id = $1';
    const [hold] = await fixture.db.admin.execute<{ state: string }>(held, [
      decided['reservationId'],
    ]);
    expect(hold?.state).toBe('quarantined');
    const onTask = async (person: string): Promise<readonly InboxItem[]> =>
      (await open(person, 'incident')).filter(
        (item) => readable(item) && item.subjectRecordId === task.id,
      );
    expect(await onTask(reviewer.personId)).toMatchObject([
      { factKind: 'planned_run', factId: proposed['runId'], owed: true },
    ]);
    expect(await open(leaver.personId, 'incident')).toStrictEqual([]);
    expect(await open(fixture.member.personId, 'incident')).toStrictEqual([]);
  });

  // eslint-disable-next-line max-lines-per-function -- one database world, and the cases that share it
  describe('INB-1 mention', () => {
    const comment = async (
      task: { id: string; rev: number },
      mentions: readonly string[],
      audience: 'internal' | 'client' = 'internal',
    ): Promise<Answer> =>
      await call('task.comment', {
        recordId: task.id,
        expectedRevision: task.rev,
        body: 'have a look',
        audience,
        mentions,
      });

    const comments = async (task: string): Promise<string> =>
      String(
        (
          await fixture.db.admin.execute<{ n: string }>(
            `select count(*)::text as n from public.records where data ->> 'task' = $1`,
            [task],
          )
        )[0]?.n,
      );

    it('raises a mention for each person named, and none for the author', async () => {
      const task = await newTask('mention me');
      const written = ok(await comment(task, [reviewer.personId, fixture.member.personId]));
      const commentId = detailOf(written)['commentId'];
      expect(
        (await open(reviewer.personId, 'mention'))
          .filter((i) => readable(i))
          .filter((i) => i.subjectRecordId === task.id),
      ).toMatchObject([{ factKind: 'record', factId: commentId }]);
      expect(await open(fixture.member.personId, 'mention')).toStrictEqual([]);
    });

    it('raises a mention for a teammate named by an uppercase identifier, under their stored one', async () => {
      const task = await newTask('mention me loudly');
      const written = ok(await comment(task, [reviewer.personId.toUpperCase()]));
      expect(
        (await open(reviewer.personId, 'mention'))
          .filter((i) => readable(i))
          .filter((i) => i.subjectRecordId === task.id),
      ).toMatchObject([{ factKind: 'record', factId: detailOf(written)['commentId'] }]);
    });

    it('refuses before save a mention of someone who cannot read the task, naming them', async () => {
      const onA = await newTask('client A', clientA);
      const onB = await newTask('client B', randomUUID());
      ok(await comment(onA, [clientStaff.personId]));
      expect(await open(clientStaff.personId, 'mention')).toHaveLength(1);

      const before = await allItems();
      const refusedB = await comment(onB, [clientStaff.personId]);
      expect(refusedB.status).toBe(422);
      expect(refusedB.body['code']).toBe('MENTION_NOT_READABLE');
      expect(JSON.stringify(refusedB.body['fixes'])).toContain('Cleo Clientside');
      expect(await comments(onB.id)).toBe('0');

      // Another business's person is not a person here, and is not named back.
      const foreign = await comment(onA, [bravoDecider]);
      expect(foreign.body['code']).toBe('MENTION_NOT_READABLE');
      expect(JSON.stringify(foreign.body)).not.toContain('Bruno');

      // An outside party reads the task shared with them, but not a team-only comment.
      await shareWith(outsider, onA.id);
      const internal = await comment(onA, [outsider]);
      expect(internal.body['code']).toBe('MENTION_NOT_READABLE');
      expect(JSON.stringify(internal.body['fixes'])).toContain('Olga Outside');
      expect(await allItems()).toBe(before);
    });

    it('a login without paid-client status does not raise a client comment', async () => {
      const freeWithLogin = await fixture.db.app.withBusiness(fixture.business, async (tx) => {
        const personId = await insertPerson(tx, 'Free portal contact');
        const actorId = await insertActor(tx, personId);
        const loginId = await insertLogin(tx, `free-${randomUUID()}`);
        await insertMapping(tx, loginId, personId, actorId);
        await grantTo(tx, { ...clientStaff, personId }, 'read', {
          kind: 'party',
          id: clientA,
        });
        return personId;
      });
      const task = await newTask('client A free contact', clientA);
      await shareWith(freeWithLogin, task.id);
      ok(await comment(task, [freeWithLogin], 'client'));
      expect(
        (await open(freeWithLogin, 'client_comment'))
          .filter((i) => readable(i))
          .filter((item) => item.subjectRecordId === task.id),
      ).toStrictEqual([]);
    });

    it('an outside party without paid-client status gets no client comment item', async () => {
      const onA = await newTask('client A without paid status', clientA);
      await shareWith(outsider, onA.id);
      ok(await comment(onA, [outsider], 'client'));
      expect(
        (await open(outsider, 'client_comment'))
          .filter((i) => readable(i))
          .filter((i) => i.subjectRecordId === onA.id),
      ).toStrictEqual([]);
    });

    it('refuses a mentions operand that is not a list of identifiers', async () => {
      const task = await newTask('shape');
      const answer = await call('task.comment', {
        recordId: task.id,
        expectedRevision: task.rev,
        body: 'x',
        audience: 'internal',
        mentions: 'rhea',
      });
      expect(answer.body['code']).toBe('FIELD_VALUE_INVALID');
    });
  });
});
