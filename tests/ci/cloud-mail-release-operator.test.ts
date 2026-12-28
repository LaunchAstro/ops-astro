// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Only the installation's own operator releases hosted mail: agents, delegations, forged or lesser sign-ins and another business's operator change nothing, and a grant ended before the release refuses it.
/* eslint-disable max-lines-per-function -- every caller's case shares one installation and its people */
//
// Who may release hosted mail (#3890): the installation's own operator through the real gate, as
// for production's other acts, and nobody else. Every refused caller changes nothing and is shown
// no count; the operator's release is audited as them, with their sign-in and a deployment record
// that names the class and what was chosen.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RECORD_FILE, requireOperatingOperator } from '../../scripts/ops/operator.ts';
import {
  gateFor,
  plantMailParts,
  releaseAs,
  withMailLogin,
  type Released,
} from '../access/cloud-mail-release-parts.ts';
import { manager, marks } from './operator-only-commands.fixture.ts';
import {
  CALLERS,
  environment,
  operatorOnlyHooks,
  serverUrl,
  subjects,
  token,
  type OperatorOnlyState,
} from './operator-only.fixture.ts';

describe.skipIf(serverUrl === undefined)('who may release hosted mail', () => {
  let state: OperatorOnlyState;
  const worker = randomUUID();
  operatorOnlyHooks((shared) => {
    state = shared;
  });
  beforeAll(async () => {
    await state.db.admin.execute(
      "insert into public.actors (business_id, id, kind, active) values ($1, $2, 'worker', true)",
      [state.alphaBusiness, worker],
    );
  });
  beforeEach(async () => {
    await state.db.admin.execute('delete from ops.mail_jobs');
    await plantMailParts(state.db.admin, { business: state.alphaBusiness, worker });
  });

  const releaseWith = async (
    own: Record<string, string>,
  ): Promise<Released & { records: string }> => {
    const at = marks(manager(false));
    const env = environment(at, process.env['PATH'] ?? '', own);
    const done = await releaseAs(
      withMailLogin(state.db.admin, state.db.restrictedRole),
      gateFor(state.operatorPerson, state.alphaBusiness),
      { only: 'staff' },
      { gate: async () => await requireOperatingOperator(env) },
    );
    return { ...done, records: at.records };
  };
  const control = async (): Promise<unknown> =>
    await state.db.admin.execute('select mode, release_classes from ops.mail_control');

  it.each([
    ...Object.entries(CALLERS),
    ['nobody signed in', async () => await Promise.resolve({ OPS_ASTRO_TOKEN: '' })] as const,
    [
      "an operator of a business that is not the installation's",
      async () => ({
        OPS_ASTRO_TOKEN: await token(subjects.betaOperator),
        OPS_ASTRO_BUSINESS: 'beta',
      }),
    ] as const,
  ])('refuses %s, asking nothing and showing no count', async (_name, caller) => {
    const done = await releaseWith(await caller());
    expect(done.status).toBe(1);
    expect(done.asked).toBe(0);
    expect(done.printed).toContain('REFUSED');
    expect(done.printed).not.toContain('today:');
    expect(await control()).toEqual([{ mode: 'off', release_classes: [] }]);
  });

  it('admits the operator, and leaves their name on the audit event, sign-in and record', async () => {
    const signIns = async (): Promise<number> =>
      (
        await state.db.admin.execute<{ n: number }>(
          "select count(*)::int as n from public.authentication_attempts where outcome = 'resolved' and person_id = $1",
          [state.operatorPerson],
        )
      )[0]?.n ?? 0;
    const before = await signIns();
    const done = await releaseWith({ OPS_ASTRO_TOKEN: await token(subjects.operator) });
    expect(done.status, done.printed).toBe(0);
    expect(done.asked).toBe(1);
    expect(await control()).toEqual([{ mode: 'live', release_classes: ['staff'] }]);
    expect(
      await state.db.admin.execute(
        `select a.person_id from public.audit_events e
           join public.actors a on a.business_id = e.business_id and a.id = e.actor_id
          where e.command = 'mail.release_staff' and e.outcome = 'applied'`,
      ),
    ).toEqual([{ person_id: state.operatorPerson }]);
    expect(await signIns()).toBe(before + 1);
    const record = JSON.parse(readFileSync(join(done.records, RECORD_FILE), 'utf8')) as object;
    expect(record).toMatchObject({
      act: 'mail.release',
      class: 'staff',
      waited: 'held back',
      operator: state.operatorPerson,
    });
  });

  it('refuses the operator whose grant ended while the words were being typed', async () => {
    const at = marks(manager(false));
    const env = environment(at, process.env['PATH'] ?? '', {
      OPS_ASTRO_TOKEN: await token(subjects.operator),
    });
    const grants = async (ended: string): Promise<void> => {
      await state.db.admin.execute(
        `update public.grants set revoked_at = ${ended}
          where subject_id = $1 and collection = 'operations'`,
        [state.operatorPerson],
      );
    };
    try {
      const done = await releaseAs(
        withMailLogin(state.db.admin, state.db.restrictedRole),
        gateFor(state.operatorPerson, state.alphaBusiness),
        { only: 'staff' },
        {
          gate: async () => await requireOperatingOperator(env),
          ask: async () => {
            await grants('clock_timestamp()');
            return 'release staff';
          },
        },
      );
      expect(done.status).toBe(1);
      expect(done.printed).toContain('no longer holds operations:manage');
      expect(await control()).toEqual([{ mode: 'off', release_classes: [] }]);
    } finally {
      await grants('null');
    }
  });
});
