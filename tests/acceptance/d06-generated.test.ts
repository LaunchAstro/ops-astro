// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: its reason is in tests/db/suites-history.json
/* eslint-disable max-lines -- one fixture, its cells and both forms of their proof read as one */
//
// D06 on the three person surfaces, generated. `d06-cases.ts` says what a cell
// is and where each of its three lists comes from; this file runs them.
//
// Two recipes are added here beside `role-case-positive-body.ts`'s, for the two
// controls that recipe file leaves to other cases: `grant.revoke` revokes a
// grant minted for this cell, and `delegation.revoke` revokes the delegation a
// fresh agent pickup just opened. With those, every operation a person
// surface serves has a positive control in this file; `model.call` and AW-11's two, the
// agent's alone, run their cells in `d06-agent.test.ts`. That includes the person's own lease work
// (EX-01, `handlers.ts`): `task.pickup` claims a fresh approved reservation,
// and `task.heartbeat` and `task.handback` name a lease the person's own
// pickup of fresh approved work just took (`role-case-bodies.ts` `ownLease`).
// Two more have a sender of their own, as the role-case matrix proves ada is refused them:
// `client.set_ai_permission` the client's login, `time.team` an admin (#3660, Q77).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_OWNED_FIELDS } from '../../packages/core-commands/src/commands/prepare.ts';
import { UNKEPT_ATTEMPTS } from '../../packages/core-commands/src/commands/payload.ts';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import { grantTo } from '../commands/fixture.ts';
import { clientAiCaller } from './client-ai-caller.ts';
import { teamTimersCaller } from './team-timers-caller.ts';
import {
  FIELDS_PAYLOAD_OPERATIONS,
  PAYLOAD_CELLS,
  SYSTEM_PAYLOAD_FIELDS,
  TOP_LEVEL_CELLS,
  Tally,
  dearFirst,
  declarationFor,
  durableProbe,
  roomToApprove,
  signInSchedule,
  expectUnchanged,
  lastAudit,
  probeValue,
  surfacesOf,
  type Durable,
  type Send,
  type TopCell,
} from './d06-cases.ts';
import { inPart, suitePart } from '../../scripts/db-shards.ts';
import { cellLimit, grouped, sharedWork, turnGiven } from './d06-groups.ts';
import { createHarness, type Harness } from './role-case-harness.ts';
import { serverUrl } from './world.ts';

/**
 * The statements the fixture's log keeps (#2512): every one, over 23,000 cells,
 * filled the worker's heap after about 20,400. No cell here reads the log.
 */
const STATEMENTS_KEPT = 1_000;

/** How often the people sign in again: well inside a bearer's hour (#2478). */
const SIGN_IN_EVERY_MS = 20 * 60 * 1000;

/** The two commands that write a record's generic fields, through `tasks-write.ts`. */
const GENERIC_WRITES: ReadonlySet<CommandName> = new Set(['task.create', 'task.update']);

// The hosted runner runs this file in the parts tests/db/shard-plan.json names,
// SUITE_PART=i/k, each part on a fixture of its own, and registers only its share, so every
// cell runs once across the parts; unset, one part runs all. The metadata tests run in part 1.
const PART = suitePart(process.env['SUITE_PART']);
/**
 * With a turn the cells of one command on one surface share their work (`d06-groups.ts`). Without
 * one this is the file's first form: every cell on work of its own, between two good requests of
 * its own, past `d06-groups.ts`. It runs whole once a week and before a release that touches
 * commands, access or money (docs/agents/database-conformance.md).
 */
const TURN = turnGiven();
const EACH_ALONE = TURN === undefined;

const sameWork = (cell: TopCell): string => `${cell.operation} ${cell.surface}`;
const TOP_LISTED = dearFirst(TOP_LEVEL_CELLS.filter((_, i) => inPart(i, PART)));
const FIELD_LISTED = PAYLOAD_CELLS.filter((_, i) => inPart(i, PART));
/** The first form takes its list as it stands, each cell by itself. */
const groupsOf = (listed: readonly TopCell[]): readonly (readonly TopCell[])[] =>
  TURN === undefined ? listed.map((cell) => [cell]) : grouped(listed, sameWork, TURN);
const TOP_GROUPS = groupsOf(TOP_LISTED);
const FIELD_GROUPS = groupsOf(FIELD_LISTED);
const CELL_MS = cellLimit(60_000, TURN);
const TOP_CELLS = TOP_GROUPS.flat();
const FIELD_CELLS = FIELD_GROUPS.flat();

// Fixture setup plus one second per operation, so catalogue growth adds room
// for its recipes too. Each recipe currently averages well under one second.
const INVENTORY_TIMEOUT_MS =
  60_000 + new Set(TOP_LEVEL_CELLS.map((cell) => cell.operation)).size * 1_000;

if (serverUrl === undefined) {
  console.warn('acceptance/d06-generated: DATABASE_URL is unset, so nothing below ran.');
}

/** A valid body and who sends it (unset: ada, or the inviter), on work of its own. */
interface Positive {
  readonly body: Record<string, unknown>;
  readonly as?: { readonly token: string };
}

async function positive(name: CommandName, fixture: Harness): Promise<Positive> {
  const operationId = randomUUID();
  if (name === 'client.set_ai_permission') {
    // A client's AI choice is its own login's (6d453fcc); turning it off passes a shut gate.
    const { caller, clientId } = await clientAiCaller(fixture.world);
    return { body: { operationId, clientId, enabled: false }, as: caller };
  }
  if (name === 'time.team') return { body: {}, as: await teamTimersCaller(fixture.world) };
  if (name === 'grant.revoke') {
    const { world } = fixture;
    const grantId = await world.db.app.withBusiness(world.alpha, async (tx) => {
      return await grantTo(tx, world.noah as Parameters<typeof grantTo>[1], 'read');
    });
    return { body: { operationId, grantId } };
  }
  if (name === 'delegation.revoke') {
    const { decided } = await fixture.approvedReservation();
    const detail = decided.body['detail'] as Record<string, unknown>;
    const picked = await fixture.asAgent('task.pickup', {
      reservationId: String(detail['reservationId']),
    });
    expect(picked.code, 'the pickup a delegation revoke needs').toBe('ok');
    const delegationId = (picked.body['detail'] as Record<string, unknown>)['delegationId'];
    return { body: { operationId, delegationId } };
  }
  const prepared = await fixture.positiveBody(declarationFor(name));
  if (!('body' in prepared)) throw new Error(`d06: ${name} has no recipe: ${prepared.exception}`);
  // A read carries no attempt identity on the web surface, so it carries none anywhere.
  return {
    body: declarationFor(name).kind === 'read' ? prepared.body : { operationId, ...prepared.body },
  };
}

/** The same work under an identity of its own: a refused one is registered and replays. */
const renamed = (cell: TopCell, work: Positive): Positive =>
  declarationFor(cell.operation).kind === 'read'
    ? work
    : { ...work, body: { ...work.body, operationId: randomUUID() } };

/** Where a list puts the field, and the refusal it must meet there. */
interface Injection {
  readonly inject: (
    body: Record<string, unknown>,
    cell: TopCell,
    value: unknown,
  ) => Record<string, unknown>;
  readonly code: (cell: TopCell) => string;
}

// eslint-disable-next-line max-lines-per-function -- one fixture, and the cells that share it
describe.skipIf(serverUrl === undefined)('D06: every operation, field and surface', () => {
  let harness: Harness;
  let send: Send;
  let durable: () => Promise<Durable>;
  let signInIfDue: (() => Promise<boolean>) | undefined;
  const tally = new Tally();
  let inventoryWork: Promise<void> | undefined;

  beforeAll(async () => {
    harness = await createHarness('d06g', { keepStatements: STATEMENTS_KEPT });
    send = surfacesOf(harness);
    await roomToApprove(harness);
    durable = await durableProbe(harness);
    signInIfDue = signInSchedule(async () => await harness.signInAgain(), SIGN_IN_EVERY_MS);
  }, 120_000);

  // #2478: the file runs for hours as one part and a bearer lasts an hour, so every
  // cell after the first hour answered AUTH_SESSION_EXPIRED. The people sign in
  // again before the first cell past each SIGN_IN_EVERY_MS, as a browser refreshes
  // its session, with the last cell's 60 s and slack for a loaded machine to spare.
  beforeEach(async () => {
    await signInIfDue?.();
  });

  afterAll(async () => {
    // A timed-out test still owns its asynchronous work. Let its private
    // fixture close before the worker exits; the test reports its failure.
    await inventoryWork?.catch(() => {});
    try {
      // Under a `-t` filter a group's last cell may not have run: its good request goes here.
      await topLevel.finish();
      await inFields.finish();
    } finally {
      const form = EACH_ALONE ? 'each cell alone' : `shared work, D06_TURN=${String(TURN)}`;
      console.log(`D06 form: ${form}`);
      tally.print('person surfaces');
      await harness?.close();
    }
  }, INVENTORY_TIMEOUT_MS + 120_000);

  /** Each cell counts once, also when its group ran again. */
  const counted = new Set<TopCell>();
  const proven = new Set<TopCell>();

  /** Work of its own, after a valid request succeeded, so a refusal is not a refusal of everything. */
  async function open(cell: TopCell): Promise<Positive> {
    const valid = await positive(cell.operation, harness);
    const control = await send(cell.surface, cell.operation, valid.body, valid.as);
    expect(control.code, `positive control for ${cell.operation}`).toBe('ok');
    // Prepared the same way (a fresh reservation, a fresh lease), so nothing but the field
    // stands between an injected request and a success, and the clean retry reaches that work.
    return await positive(cell.operation, harness);
  }

  /** The injected request is refused as its list says, and nothing is written. */
  async function refuse(
    cell: TopCell,
    { body: work, as }: Positive,
    how: Injection,
  ): Promise<void> {
    const value = probeValue(cell.key);
    const attempt = declarationFor(cell.operation).kind !== 'read';
    const code = how.code(cell);
    const injected = how.inject(work, cell, value);
    const before = await durable();
    const answer = await send(cell.surface, cell.operation, injected, as);
    // Counted on the answer, so a cell that goes red is still a cell that ran.
    if (!counted.has(cell)) tally.count(cell.operation, cell.surface, answer.code === code);
    counted.add(cell);
    expect(answer.code).toBe(code);
    expect(answer.names).toStrictEqual([cell.key]);
    if (typeof value === 'string') expect(JSON.stringify(answer.body)).not.toContain(value);
    const after = await durable();
    const audit = await lastAudit(harness);
    expectUnchanged(before, after, audit, { operation: cell.operation, code, attempt });
    // Reads, invitations and client-data commands keep no caller value in a refused row.
    const namesOnly = !attempt || classOf(COMMAND_EFFECTS[cell.operation]) !== 'made-up-safe';
    if (namesOnly && typeof value === 'string') expect(JSON.stringify(audit)).not.toContain(value);
    if (injected[cell.key] !== undefined) {
      // A secret and a voice app copy keep nothing. Reads, invitations and client-data
      // commands keep names only; other commands keep names and values.
      const kept = UNKEPT_ATTEMPTS.has(cell.operation)
        ? null
        : namesOnly
          ? { keys: [cell.key] }
          : { [cell.key]: value };
      expect(audit['attempted']).toStrictEqual(kept);
    }
  }

  /** The refused work without the field succeeds, under a fresh identity. */
  async function close(cell: TopCell, { body, as }: Positive): Promise<void> {
    const attempt = declarationFor(cell.operation).kind !== 'read';
    const retry = attempt ? { ...body, operationId: randomUUID() } : body;
    const clean = await send(cell.surface, cell.operation, retry, as);
    expect(clean.code, `the injected request, without the field`).toBe('ok');
  }

  /** `d06-groups.ts` runs the cells of one list; how the field goes in is the list's. */
  const cellsOf = (groups: readonly (readonly TopCell[])[], how: Injection) => {
    const alone = async (cell: TopCell): Promise<void> => {
      const work = await open(cell);
      await refuse(cell, work, how);
      await close(cell, work);
    };
    const proved = (cell: TopCell): void => {
      if (proven.has(cell)) return;
      proven.add(cell);
      tally.control(cell.operation, cell.surface);
      tally.retry(cell.operation, cell.surface);
    };
    if (EACH_ALONE) {
      const run = async (cell: TopCell): Promise<void> => {
        await alone(cell);
        proved(cell);
      };
      return { run, finish: async () => await Promise.resolve() };
    }
    return sharedWork<TopCell, Positive>(groups, {
      open,
      refuse: async (cell, work) => await refuse(cell, renamed(cell, work), how),
      close,
      alone,
      proved,
      nameOf: (cell) => `${cell.operation} ${cell.key} on ${cell.surface}`,
      say: (words) => console.error(`D06 ${words}`),
    });
  };

  const topLevel = cellsOf(TOP_GROUPS, {
    inject: (body, cell, value) => ({ ...body, [cell.key]: value }),
    code: () => 'FIELD_NOT_WRITABLE',
  });
  const inFields = cellsOf(FIELD_GROUPS, {
    inject: (body, cell, value) => ({
      ...body,
      fields: { ...(body['fields'] as Record<string, unknown>), [cell.key]: value },
    }),
    code: (cell) =>
      cell.key === 'source' && GENERIC_WRITES.has(cell.operation)
        ? 'SOURCE_SPOOFED'
        : 'FIELD_NOT_WRITABLE',
  });

  async function inventory(): Promise<void> {
    const before = await durable();
    const fixture = await createHarness('d06_inventory', { keepStatements: STATEMENTS_KEPT });
    try {
      await roomToApprove(fixture);
      const carrying: CommandName[] = [];
      for (const cell of TOP_LEVEL_CELLS) {
        if (cell.key !== SYSTEM_OWNED_FIELDS[0] || cell.surface !== 'api') continue;
        // A plan's `fields` is not a record's, and the two revokes are this file's own recipes.
        // A client's `fields` (C41-A's `record.create`, #2642's `record.update`) holds no derived
        // field: every client field is generic, so neither recipe carries a system-owned one.
        const own = [
          'preset.plan',
          'grant.revoke',
          'delegation.revoke',
          'record.create',
          'record.update',
        ];
        if (own.includes(cell.operation)) continue;
        // eslint-disable-next-line no-await-in-loop -- one recipe at a time, as a person would
        const { body } = await positive(cell.operation, fixture);
        const fields = body['fields'];
        if (typeof fields === 'object' && fields !== null && !Array.isArray(fields)) {
          carrying.push(cell.operation);
        }
      }
      expect(carrying.toSorted()).toStrictEqual([...FIELDS_PAYLOAD_OPERATIONS]);
      expect(
        await durable(),
        'inventory recipes leave the refusal fixture unchanged',
      ).toStrictEqual(before);
    } finally {
      await fixture.close();
    }
  }

  if (PART.index === 1) {
    it('reads the installed field metadata the payload cells are generated from', async () => {
      const { world } = harness;
      const rows = await world.db.admin.execute<{ readonly key: string }>(
        `select fd.key from public.field_defs fd
         join public.record_types rt on rt.business_id = fd.business_id and rt.id = fd.record_type_id
        where fd.business_id = $1 and rt.key = 'task' and fd.write_mode = 'system'
        order by 1`,
        [world.alpha],
      );
      expect(rows.map((row) => row.key)).toStrictEqual(SYSTEM_PAYLOAD_FIELDS);
      expect(SYSTEM_OWNED_FIELDS.length).toBeGreaterThan(0);
    });

    it(
      'lists exactly the operations whose positive body carries record fields',
      async () => {
        inventoryWork = inventory();
        await inventoryWork;
      },
      INVENTORY_TIMEOUT_MS,
    );
  }

  it.each(TOP_CELLS)(
    '$operation refuses top-level $key on $surface, and writes nothing',
    async (cell) => {
      await topLevel.run(cell);
    },
    CELL_MS,
  );

  /**
   * Inside `fields`, the refusal is the field engine's rather than the
   * envelope's. `source` is `SOURCE_SPOOFED` on the generic write path, which
   * is `tasks-write.ts` behind `task.create` and `task.update`, for the reason
   * `protected-fields.test.ts` gives: claiming a provenance is a different
   * mistake from writing a derived value. The operation-owned commands never
   * reach that check and the engine refuses it as the derived field it is.
   */
  it.each(FIELD_CELLS)(
    '$operation refuses fields.$key on $surface, and writes nothing',
    async (cell) => {
      await inFields.run(cell);
    },
    CELL_MS,
  );

  // Last in the file, so it reads the tally of every cell above, this part's. Under a `-t`
  // filter it is filtered out with the rest and asserts nothing.
  it('ran every cell between a succeeding positive control and a succeeding clean retry', () => {
    expect(tally.total()).toBe(TOP_CELLS.length + FIELD_CELLS.length);
    // Against the lists before they were grouped, so a cell the groups lost is missed here.
    expect(tally.total()).toBe(TOP_LISTED.length + FIELD_LISTED.length);
    expect(tally.unproved()).toStrictEqual([]);
  });
});
