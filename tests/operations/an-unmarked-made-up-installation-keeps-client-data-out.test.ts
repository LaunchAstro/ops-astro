// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: an installation nobody has moved to real data, with no test mark, as
// production is provisioned. It refuses client data while any gate item is
// open, through the real API on both routes, and writes nothing. It still lets
// a person stop work, record the gate's items and move to real, or nobody
// could ever open the gate. The fixtures are made while the database carries
// the shared template's mark; the owner then takes it off. The cases run in
// order on one database.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/index.ts';
import { STOP_CONTROLS } from '../../packages/core-commands/src/commands/first-client-gate.ts';
import { createHarness } from '../acceptance/role-case-harness.ts';
import { serverUrl } from '../acceptance/world.ts';
import { unmark } from '../support/test-mark.ts';
import { digest, changed } from './s0-5-readiness-digest.ts';
import { admin, modeToReal, names, outcome, readiness, type GateWorld } from './s0-5-gate-world.ts';

if (serverUrl === undefined) {
  console.warn('operations/an-unmarked-made-up-installation: DATABASE_URL is unset, so none ran.');
}

const STOPS = COMMAND_SURFACE.filter((d) => STOP_CONTROLS.has(d.name));

let gate: GateWorld;
const bodies = new Map<string, Record<string, unknown>>();
let agentPickup: Record<string, unknown>;

const detailOf = (answer: { readonly body: Record<string, unknown> }): Record<string, unknown> =>
  answer.body['detail'] as Record<string, unknown>;

/** A live delegation to revoke: the positive recipe has none. */
async function delegationBody(): Promise<Record<string, unknown>> {
  const { harness } = gate;
  const task = await harness.freshTask(`a stop on an unmarked installation ${randomUUID()}`);
  const decided = await harness.reserve(task, 'draft_the_gate_reply');
  const picked = await harness.asAgent('task.pickup', {
    reservationId: detailOf(decided)['reservationId'],
  });
  return { delegationId: detailOf(picked)['delegationId'] };
}

async function prepare(): Promise<void> {
  // No agent holds a pickup yet: the stop controls' fixtures each make their own.
  gate = { harness: await createHarness('s05_unmarked'), credential: '' };
  const { harness } = gate;
  for (const declaration of STOPS) {
    /* eslint-disable no-await-in-loop -- one fixture after the other, on one world */
    if (declaration.name === 'delegation.revoke') {
      bodies.set(declaration.name, await delegationBody());
      continue;
    }
    const prepared = await harness.positiveBody(declaration);
    /* eslint-enable no-await-in-loop */
    if ('exception' in prepared) throw new Error(`${declaration.name}: ${prepared.exception}`);
    bodies.set(declaration.name, { ...prepared.body });
  }
  const decided = await harness.reserve(await harness.freshTask('unmarked'), 'draft_the_reply');
  agentPickup = { reservationId: detailOf(decided)['reservationId'] };
  await unmark(harness.world.db.admin);
}

const read = async <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  await admin<T>(gate, sql, params);

describe.skipIf(serverUrl === undefined)('a made-up installation without the test mark', () => {
  beforeAll(prepare, 300_000);

  afterAll(async () => {
    await gate?.harness.close();
  });

  it('S0-5 the migrations leave an installation unmarked: the mark is off unless its owner sets it', async () => {
    const [column] = await read<{ fallback: string; nullable: string }>(
      `select column_default as fallback, is_nullable as nullable from information_schema.columns
        where table_schema = 'ops' and table_name = 'installation' and column_name = 'test_only'`,
    );
    expect(column).toStrictEqual({ fallback: 'false', nullable: 'NO' });
  });

  it('S0-5 client data is refused to a person and an agent, naming the open items, and nothing is written', async () => {
    const { mode, open_items: open } = await readiness(gate);
    expect(mode).toBe('made-up');
    expect(open.length).toBeGreaterThan(0);
    const before = await digest(read);
    const person = await gate.harness.asPerson('task.create', { fields: { title: 'new data' } });
    const agent = await gate.harness.asAgent('task.pickup', agentPickup);
    expect(changed(before, await digest(read))).toStrictEqual([]);
    for (const answer of [person, agent]) {
      expect(outcome(answer)).toStrictEqual({ status: 409, code: 'GATE_SHUT' });
      expect(names(answer)).toStrictEqual(open);
      expect(JSON.stringify(answer.body['fixes'])).not.toContain('holds real client data');
    }
  });

  it('S0-5 a person still stops work, revokes authority and erases a task', async () => {
    expect(STOPS).toHaveLength(9);
    const answered: string[] = [];
    for (const { name } of STOPS) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await gate.harness.asPerson(name, bodies.get(name) ?? {});
      answered.push(`${name}: ${String(answer.status)} ${String(answer.code)}`);
    }
    expect(answered).toStrictEqual(STOPS.map(({ name }) => `${name}: 200 ok`));
  }, 300_000);

  it('S0-5 the operator still records every item and moves it to real, and client data then runs', async () => {
    expect(await modeToReal(gate)).toStrictEqual([]);
    const task = await gate.harness.freshTask('real, every item done, no test mark');
    expect(task.revision).toBeGreaterThan(0);
  }, 300_000);
});
