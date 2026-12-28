// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: the hosted conversation sweep is off until switched on, wrap-ups alone deletes nothing, the purge runs by its own word a few at a time, and no request waits much past its deadline
//
// The conversations' sweep in the hosted function (`hosted-conversations.ts`):
// off until it is switched on, wrap-ups alone without a single body looked at
// for deletion, the purge only by its own word, a few at a time, and never
// holding a request much past its own deadline.

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFunctionHandler } from '../../apps/api/function.ts';
import {
  conversationSweepMode,
  FEW,
  hostedConversationSweep,
  MORE_AFTER_MS,
  ROUND_WAIT_MS,
  type ConversationSweepMode,
} from '../../apps/api/hosted-conversations.ts';
import { sweepConversations } from '../../packages/core-commands/src/index.ts';
import { connect, connectAsAdmin } from '../../packages/core-records/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/index.ts';
import { loginIn } from '../db/backup-identity.fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { TEST_ISSUER } from '../support/sign-in.ts';
import { consoleLines, sweeperWorld, type SweeperWorld } from './r7-sweeper-fixture.ts';

const HOUR = 3_600_000;
const KEYRING = {
  DELEGATION_CREDENTIAL_KEY_ID: 'test/hosted-sweep@1',
  DELEGATION_CREDENTIAL_KEYS: `test/hosted-sweep@1:${randomBytes(32).toString('base64url')}`,
};
const unreachable = {
  ...KEYRING,
  DATABASE_URL: 'postgres://app:x@127.0.0.1:1/none',
  DATABASE_LOOKUP_URL: 'postgres://app:x@127.0.0.1:1/none',
  GOTRUE_URL: TEST_ISSUER,
  SERVED_HOST: 'ops.example.test',
};

const ask = (host: string): Request =>
  new Request(`https://${host}/api/sign-in`, { headers: { host } });

describe('the hosted sweep’s setting', () => {
  it('unset is off, and a value it does not know stops the start without repeating it', () => {
    expect(
      [undefined, '', 'off', 'wrap-ups', 'purge'].map((value) => conversationSweepMode(value)),
    ).toEqual(['off', 'off', 'off', 'wrap-ups', 'purge']);
    for (const value of ['on', 'Purge', 'purge ', 'delete']) {
      const start = () => createFunctionHandler({ ...unreachable, CONVERSATION_SWEEP: value });
      expect(start, value).toThrow('CONVERSATION_SWEEP must be off, wrap-ups or purge.');
    }
  });

  it('switched on without the deployment’s businesses, the function does not start', () => {
    const start = () => createFunctionHandler({ ...unreachable, CONVERSATION_SWEEP: 'wrap-ups' });
    expect(start).toThrow('RECOVERY_BUSINESS_KEYS');
    expect(() => createFunctionHandler(unreachable)).not.toThrow();
  });
});

// oxlint-disable-next-line max-lines-per-function -- one world and its clock, and the cases that share them
describe.skipIf(databaseUrlFromEnvironment() === undefined)('the hosted sweep, run', () => {
  let s: SweeperWorld;
  let keysOf: readonly string[] = [];
  let lookupUrl = '';
  let heard: ReturnType<typeof consoleLines>;

  beforeAll(async () => {
    s = await sweeperWorld('hostedsweep');
    await s.window(s.alpha, 7);
    const rows = await s.w.fixture.db.admin.execute<{ id: string; key: string }>(
      'select id, key from public.businesses where id = any($1::uuid[])',
      [[s.alpha, s.bravo.id]],
    );
    keysOf = [s.alpha, s.bravo.id].map((id) => rows.find((row) => row.id === id)?.key ?? '');
    lookupUrl = (await loginIn(s.w.fixture.db, 'ops_astro_lookup')).url;
  }, 180_000);
  beforeEach(() => {
    heard = consoleLines();
  });
  afterEach(() => {
    heard.restore();
  });
  afterAll(async () => {
    await s?.w.drop();
  });

  /** The sweep on a clock the case moves, over both businesses. */
  function sweepAt(mode: ConversationSweepMode) {
    const clock = { now: 0 };
    const lookup = connectAsAdmin(lookupUrl, { source: 'lookup' });
    const database = connect(s.w.fixture.db.appUrl, { source: 'runtime' });
    const pass = hostedConversationSweep({
      mode,
      businessKeys: keysOf,
      codeRevision: 'abcdef012345',
      database,
      lookup,
      keys: runtimeKeys(KEYRING),
      now: () => clock.now,
    });
    const close = async (): Promise<void> => {
      await Promise.all([lookup.close(), database.close()]);
    };
    return { clock, pass, close };
  }
  /** Everything earlier cases left due is wrapped and purged, without the hosted rounds' limits. */
  async function settled(): Promise<void> {
    for (const businessId of [s.alpha, s.bravo.id, s.alpha, s.bravo.id, s.alpha, s.bravo.id]) {
      // oxlint-disable-next-line no-await-in-loop -- one pass after another
      await sweepConversations(s.db, { businessId, codeRevision: 'made-up' });
    }
  }
  const purges = async (): Promise<number> =>
    await s.w.count(
      `select count(*) as n from public.audit_events where command = 'conversation.purge'
         and business_id = any($1::uuid[])`,
      [[s.alpha, s.bravo.id]],
    );

  it('off does nothing at all, and wrap-ups never deletes a body, however often it runs', async () => {
    const [here, there] = [
      await s.dueInAlpha('Kept in Alpha.'),
      await s.dueInBravo('Kept in Bravo.'),
    ];
    const off = sweepAt('off');
    await off.pass();
    await off.close();
    expect([await s.wrapUps(here), await s.wrapUps(there)]).toEqual([0, 0]);
    const { clock, pass, close } = sweepAt('wrap-ups');
    for (let round = 0; round < 4; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      await pass();
      clock.now += HOUR;
    }
    await close();
    expect([await s.wrapUps(here), await s.wrapUps(there)]).toEqual([1, 1]);
    expect([await s.messages(here), await s.messages(there)]).toEqual([1, 1]);
    expect(await purges()).toBe(0);
    const [written] = await s.w.fixture.db.admin.execute<{ code_revision: string }>(
      'select code_revision from public.conversation_wrap_ups where conversation_id = $1',
      [here],
    );
    expect(written?.code_revision).toBe('abcdef012345');
  });

  it('purge wraps in one round and deletes in a later one, each deletion sealed in the audit log', async () => {
    await settled();
    const before = await purges();
    const id = await s.dueInAlpha('Due in Alpha.');
    const { clock, pass, close } = sweepAt('purge');
    await pass();
    expect([await s.wrapUps(id), await s.messages(id)]).toEqual([1, 1]);
    // It found work, so the next comes a minute on, and none before that.
    clock.now += MORE_AFTER_MS - 1;
    await pass();
    expect(await s.messages(id)).toBe(1);
    clock.now += 1;
    await pass();
    await close();
    expect([await s.wrapUps(id), await s.messages(id)]).toEqual([1, 0]);
    expect(await purges()).toBe(before + 1);
    const [event] = await s.w.fixture.db.admin.execute<{ payload_digest: string }>(
      `select payload_digest from public.audit_events
        where business_id = $1 and command = 'conversation.purge' order by seq desc limit 1`,
      [s.alpha],
    );
    expect(event?.payload_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(event?.payload_digest).not.toBe('0'.repeat(64));
  });

  it('a round takes a few, and one with nothing to do is not asked again for an hour', async () => {
    await settled();
    const ids: string[] = [];
    for (let n = 0; n < FEW + 2; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one conversation after another
      ids.push(await s.dueInAlpha(`Quiet ${n}`));
    }
    const wrapped = async (): Promise<number> =>
      (await Promise.all(ids.map(async (id) => await s.wrapUps(id)))).filter((n) => n > 0).length;
    const { clock, pass, close } = sweepAt('wrap-ups');
    await pass();
    expect(await wrapped()).toBe(FEW);
    clock.now += MORE_AFTER_MS;
    await pass();
    expect(await wrapped()).toBe(FEW + 2);
    clock.now += MORE_AFTER_MS;
    await pass();
    const late = await s.dueInAlpha('Came after the empty round.');
    clock.now += HOUR - 1;
    await pass();
    expect(await s.wrapUps(late)).toBe(0);
    clock.now += 1;
    await pass();
    expect(await s.wrapUps(late)).toBe(1);
    await close();
  });

  it('many conversations not yet due hold up neither the one that is nor a wrap-up', async () => {
    await settled();
    await s.window(s.bravo.id, 30);
    try {
      const young = await Promise.all(
        Array.from({ length: 150 }, async (_, n) => await s.dueInBravo(`Not yet due ${n}`)),
      );
      // Each begins eight days quiet and `age` adds to that: 8 to 28 days here, 31 for the due one.
      await Promise.all(young.map(async (id, n) => await s.w.age(id, n % 21)));
      const old = await s.dueInBravo('Due by the window itself.');
      await s.w.age(old, 23);
      for (let round = 0; round < 2; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a hundred of them at most in one pass
        await sweepConversations(s.db, {
          businessId: s.bravo.id,
          codeRevision: 'made-up',
          purge: false,
        });
      }
      expect(await s.wrapUps(old)).toBe(1);
      const quiet = await s.dueInBravo('Quiet, and without a wrap-up yet.');
      await s.w.age(quiet, 2);
      const { pass, close } = sweepAt('purge');
      const from = performance.now();
      await pass();
      const took = performance.now() - from;
      await close();
      expect([await s.messages(old), await s.wrapUps(quiet)]).toEqual([0, 1]);
      expect(took).toBeLessThan(ROUND_WAIT_MS + 1_000);
      const kept = await s.w.count(
        'select count(*) as n from public.conversation_messages where conversation_id = any($1::uuid[])',
        [young],
      );
      expect(kept).toBe(150);
    } finally {
      await s.window(s.bravo.id, 7);
    }
  }, 120_000);

  it('a conversation another session holds keeps its body, and no request waits much past the deadline', async () => {
    await settled();
    const canary = `CANARY-${randomUUID()}`;
    const stuck = await s.dueInAlpha(canary);
    const free = await s.dueInBravo('Free in Bravo.');
    const holder = connect(s.w.fixture.db.appUrl, { source: 'runtime' });
    const { pass, close } = sweepAt('wrap-ups');
    let took = 0;
    try {
      await holder.withBusiness(s.alpha as never, async (tx) => {
        await tx.query('select 1 from public.conversations where id = $1 for update', [stuck]);
        const from = performance.now();
        // Three requests at once share the one round.
        await Promise.all([pass(), pass(), pass()]);
        took = performance.now() - from;
      });
    } finally {
      await Promise.all([holder.close(), close()]);
    }
    expect(took).toBeLessThan(ROUND_WAIT_MS + 1_000);
    expect([await s.wrapUps(stuck), await s.messages(stuck), await s.wrapUps(free)]).toEqual([
      0, 1, 1,
    ]);
    expect(heard.text()).toContain('conversation sweep: a wrap-up could not be written');
    for (const kept of [canary, stuck, s.alpha]) expect(heard.text()).not.toContain(kept);
  });

  it('the function runs it before it answers its own host, and only as its setting says', async () => {
    await settled();
    const id = await s.dueInAlpha('Swept by a request.');
    const handlerFor = (mode?: string) =>
      createFunctionHandler({
        ...unreachable,
        DATABASE_URL: s.w.fixture.db.appUrl,
        DATABASE_LOOKUP_URL: lookupUrl,
        RECOVERY_BUSINESS_KEYS: keysOf.join(','),
        ...(mode === undefined ? {} : { CONVERSATION_SWEEP: mode }),
      });
    await handlerFor()(ask('ops.example.test'));
    const on = handlerFor('wrap-ups');
    expect((await on(ask('other.example.test'))).status).toBe(421);
    expect(await s.wrapUps(id)).toBe(0);
    await on(ask('ops.example.test'));
    expect([await s.wrapUps(id), await s.messages(id)]).toEqual([1, 1]);
  });
});
