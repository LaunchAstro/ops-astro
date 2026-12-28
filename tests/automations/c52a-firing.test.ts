// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: PORT-P11 (C52-A standing approvals): an occurrence dispatches only under a live standing approval of its pinned version; revoke, turn-off and a newer adoption between claim and dispatch start nothing.
//
// C52-A: firing under a standing approval, against a real database (U36). An
// adoption is a person pinning an exact released version and approving it for
// every later occurrence; the claim records the approval it saw, and dispatch
// rechecks it under the activation's lock, so a revoke, a turn-off or a newer
// adoption between the two starts nothing. The exactly-once cases send their
// dispatches on connections of their own while the owner holds the activation,
// so both wait on its lock before either reads a replay. A revoke racing a dispatch on its
// own connection is `c52a-dispatch-races.test.ts`; the pins and the records'
// isolation are `c52a-pins.test.ts`.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  listApprovals,
  readActivation,
  readStandingApproval,
} from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { firingOf, occurrenceOf, starter, type Firing } from './firing.ts';
import { createAutomationWorld, type AutomationWorld } from './world.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one world, the cases that share it
describe.skipIf(serverUrl === undefined)('C52-A firing', () => {
  let w: AutomationWorld;
  let f: Firing;

  beforeAll(async () => {
    w = await createAutomationWorld('c52f');
    f = firingOf(w);
  });

  afterAll(async () => {
    await w?.db.drop();
  });

  it('C52-A approved occurrence starts one run: on the exact pinned version, one occurrence starts one run', async () => {
    const { version, activation, approval } = await f.approved();
    expect(approval).toMatchObject({ versionId: version.id, act: 'adopted', revoked: false });
    const occurrence = occurrenceOf(await w.claim(activation.id, { dueAt: f.nextDue() }));
    expect(occurrence).toMatchObject({ outcome: 'approved', versionId: version.id });
    const s = await starter(w.db, w.alpha, w.bravo);
    const sent = await f.dispatch(occurrence.id, s.start);
    expect(sent.kind).toBe('dispatched');
    expect(s.runs).toEqual([
      { occurrenceId: occurrence.id, activationId: activation.id, versionId: version.id },
    ]);
    expect(sent.kind === 'dispatched' && sent.dispatch.outcome).toBe('started');
    expect(sent.kind === 'dispatched' && typeof sent.dispatch.runId).toBe('string');
    expect(await f.started(activation.id)).toBe(1);
  });

  it('C52-A no approval does not fire: an enabled activation nobody adopted claims no_standing_approval and dispatches nothing', async () => {
    const version = await w.release(['scheduled']);
    const activation = await w.activate(version, 'scheduled');
    const occurrence = occurrenceOf(await w.claim(activation.id, { dueAt: f.nextDue() }));
    expect(occurrence.outcome).toBe('no_standing_approval');
    const s = await starter(w.db, w.alpha, w.bravo);
    expect(await f.dispatch(occurrence.id, s.start)).toEqual({
      kind: 'not_approved',
      outcome: 'no_standing_approval',
    });
    expect(s.runs).toEqual([]);
    expect(await f.started(activation.id)).toBe(0);
  });

  it('C52-A revoked approval stops runs: after a revoke the next occurrence starts none and records why', async () => {
    const { activation, approval } = await f.approved();
    expect(await f.revoke(approval.id)).toBe('revoked');
    expect(await f.revoke(approval.id)).toBe('already_revoked');
    const occurrence = occurrenceOf(await w.claim(activation.id, { dueAt: f.nextDue() }));
    expect(occurrence.outcome).toBe('no_standing_approval');
    const s = await starter(w.db, w.alpha, w.bravo);
    expect(await f.dispatch(occurrence.id, s.start)).toEqual({
      kind: 'not_approved',
      outcome: 'no_standing_approval',
    });
    expect(s.runs).toEqual([]);
    expect(await f.started(activation.id)).toBe(0);
    // The revoked approval stays in the history, marked, and the pin is where it was.
    const history = await w.inAlpha((tx) => listApprovals(tx, activation.id));
    expect(history).toMatchObject([{ id: approval.id, revoked: true }]);
    expect((await w.inAlpha((tx) => readActivation(tx, activation.id)))?.versionId).toBe(
      approval.versionId,
    );
  });

  it('C52-A turned off does not fire: after a turn-off the next scheduled occurrence starts none and records why', async () => {
    const { activation } = await f.approved();
    await f.turnOff(activation.id);
    const occurrence = occurrenceOf(await w.claim(activation.id, { dueAt: f.nextDue() }));
    expect(occurrence.outcome).toBe('activation_off');
    const s = await starter(w.db, w.alpha, w.bravo);
    expect(await f.dispatch(occurrence.id, s.start)).toEqual({
      kind: 'not_approved',
      outcome: 'activation_off',
    });
    expect(s.runs).toEqual([]);
    // Turning it off ends the standing approval (C27-1): switching it back on is not a run.
    expect(await w.inAlpha((tx) => readStandingApproval(tx, activation.id))).toBeNull();
    expect(await w.inAlpha((tx) => listApprovals(tx, activation.id))).toHaveLength(1);
  });

  it('C52-A revoked before dispatch: an occurrence claimed before a revoke, a turn-off or a newer adoption and dispatched after it starts no run', async () => {
    const revoked = await f.approved();
    const held = occurrenceOf(await w.claim(revoked.activation.id, { dueAt: f.nextDue() }));
    expect(held.outcome).toBe('approved');
    expect(await f.revoke(revoked.approval.id)).toBe('revoked');
    const s = await starter(w.db, w.alpha, w.bravo);
    const late = await f.dispatch(held.id, s.start);
    expect(late).toEqual({
      kind: 'dispatched',
      dispatch: { occurrenceId: held.id, outcome: 'approval_revoked', runId: null },
    });
    expect(await f.dispatch(held.id, s.start)).toEqual({ ...late, kind: 'replayed' });

    const off = await f.approved();
    const heldOff = occurrenceOf(await w.claim(off.activation.id, { dueAt: f.nextDue() }));
    expect(heldOff.outcome).toBe('approved');
    await f.turnOff(off.activation.id);
    expect(await f.dispatch(heldOff.id, s.start)).toEqual({
      kind: 'dispatched',
      dispatch: { occurrenceId: heldOff.id, outcome: 'activation_off', runId: null },
    });

    // An approval for another version: the occurrence saw v1's, and v2 is adopted before dispatch.
    const moved = await f.approved();
    const heldMoved = occurrenceOf(await w.claim(moved.activation.id, { dueAt: f.nextDue() }));
    const newer = await w.release(['scheduled']);
    await f.adopt(moved.activation, newer);
    expect(await f.dispatch(heldMoved.id, s.start)).toEqual({
      kind: 'dispatched',
      dispatch: { occurrenceId: heldMoved.id, outcome: 'approval_ended', runId: null },
    });
    expect(s.runs).toEqual([]);
    for (const one of [revoked, off, moved]) {
      // eslint-disable-next-line no-await-in-loop -- one activation at a time
      expect(await f.started(one.activation.id)).toBe(0);
    }
  });

  it('C52-A approved occurrence once, scheduled: a replayed due time and a restarted scheduler end with one occurrence and one run', async () => {
    const { activation } = await f.approved();
    const dueAt = f.nextDue();
    const [a, b] = await Promise.all([
      w.claim(activation.id, { dueAt }),
      w.claim(activation.id, { dueAt }),
    ]);
    // The scheduler restarts and asks for the same due time again.
    const c = await w.claim(activation.id, { dueAt });
    const ids = new Set([a, b, c].map((one) => occurrenceOf(one).id));
    expect(ids.size).toBe(1);
    expect(await w.occurrences(activation.id)).toBe(1);
    const [id] = [...ids] as [string];
    const s = await starter(w.db, w.alpha, w.bravo);
    const sent = await f.dispatchedTogether(activation.id, [id, id], s.start);
    sent.push(await f.dispatch(id, s.start));
    expect(sent.map((one) => one.kind).toSorted()).toEqual(['dispatched', 'replayed', 'replayed']);
    expect(s.runs).toHaveLength(1);
    expect(await f.started(activation.id)).toBe(1);
  });

  it('C52-A approved occurrence once, event: an event delivered twice ends with one occurrence and one run', async () => {
    const { activation } = await f.approved('event');
    const eventId = `evt-${randomUUID()}`;
    const [a, b] = await Promise.all([
      w.claim(activation.id, { eventId }),
      w.claim(activation.id, { eventId }),
    ]);
    expect(occurrenceOf(a).id).toBe(occurrenceOf(b).id);
    const s = await starter(w.db, w.alpha, w.bravo);
    const sent = await f.dispatchedTogether(
      activation.id,
      [occurrenceOf(a).id, occurrenceOf(b).id],
      s.start,
    );
    expect(sent.map((one) => one.kind).toSorted()).toEqual(['dispatched', 'replayed']);
    expect(s.runs).toHaveLength(1);
    expect(await w.occurrences(activation.id)).toBe(1);
    expect(await f.started(activation.id)).toBe(1);
  });
});
