// SPDX-License-Identifier: AGPL-3.0-only
//
// The recovery login as set-up makes it and the installed command uses it
// (#4075): its password opens the two calls and nothing else, one connection
// at a time, and a renewed one shuts the old one out. Set-up's naming: one
// active owner by a confirmed address, or nobody. And the renewal stopped at
// each step in turn: one of the papers in hand always opens the way back, and
// what is said names which to keep.
//
// Roles belong to the whole server, and these change one of a fixed name and
// make an administrator like the hosted one, who is no superuser: so all of it
// is in this one file, on a Postgres of its own.

import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it as test } from 'vitest';
import postgres from 'postgres';
import { connectAsAdmin, type AdminConnection } from '../../packages/core-records/src/index.ts';
import { openRecovery } from '../../scripts/ops/owner-recovery-main.ts';
import {
  nameTheOwner,
  paperPassword,
  RECOVERY_LOGIN,
  renew,
  renewRecoveryLogin,
} from '../../scripts/ops/owner-recovery-setup.ts';
import { serverUrl } from '../acceptance/world.ts';
import { usePrivateTraceCluster } from '../support/private-trace-cluster.ts';
import { harness, useEndAccessWorld } from './c58-end-access-world.ts';
import { namedOwner, setRole } from './owner-way-back-world.ts';

usePrivateTraceCluster();
useEndAccessWorld();

const it = serverUrl === undefined ? test.skip : test;

/** This file's database at its own server, for `username`. */
const addressFor = (username: string, password: string): string => {
  const url = new URL(harness.world.db.appUrl);
  [url.username, url.password] = [username, password];
  return url.toString();
};

const RENEWER = 'way_back_renewer';
let renewer: AdminConnection;
const drop = async (role: string): Promise<void> => {
  const { admin } = harness.world.db;
  await admin.execute(`drop owned by ${role}`).catch(() => null);
  await admin.execute(`drop role if exists ${role}`);
};

// The administrator makes roles and is no superuser, so may not act as those it made; it makes
// the login here. A named run keeps its one server for the files after this one: both roles go.
beforeAll(async () => {
  if (serverUrl === undefined) return;
  const { admin, name } = harness.world.db;
  await drop(RECOVERY_LOGIN);
  await drop(RENEWER);
  const word = paperPassword();
  await admin.execute(`create role ${RENEWER} login createrole password '${word}'`);
  await admin.execute(`grant ops_astro_owner_recovery to ${RENEWER} with admin option`);
  await admin.execute(`grant connect on database "${name}" to ${RENEWER}`);
  renewer = connectAsAdmin(addressFor(RENEWER, word), { source: 'admin' });
  await renewRecoveryLogin(renewer, paperPassword());
});
afterAll(async () => {
  if (serverUrl === undefined) return;
  await renewer?.close();
  await drop(RECOVERY_LOGIN);
  await drop(RENEWER);
});

/** This database's address with the recovery login's name and no password. */
async function made(password: string): Promise<string> {
  const { admin, name } = harness.world.db;
  await renewRecoveryLogin(admin, password);
  await admin.execute(`grant connect on database "${name}" to ${RECOVERY_LOGIN}`);
  return addressFor(RECOVERY_LOGIN, '');
}

it('the paper’s password opens the two calls, one connection at a time, and a renewed one shuts it out', async () => {
  await namedOwner('kim');
  const [first, second] = [paperPassword(), paperPassword()];
  const address = await made(first);
  const calls = await openRecovery(address, first);
  expect(await calls.state()).toMatchObject({ refusal: null });
  await expect(openRecovery(address, first)).rejects.toMatchObject({ code: '53300' });
  expect(await calls.ask()).toBe('asked');
  await calls.close();
  await expect(openRecovery(address, second)).rejects.toMatchObject({ code: '28P01' });
  await made(second);
  await expect(openRecovery(address, first)).rejects.toMatchObject({ code: '28P01' });
  await (await openRecovery(address, second)).close();
});

it('the login holds nothing by itself: no call and no table without taking its one role', async () => {
  const password = paperPassword();
  const sql = postgres(await made(password), { password, max: 1, onnotice: () => {} });
  try {
    for (const text of [
      'select * from ops.owner_recovery_state()',
      'select ops.ask_owner_recovery()',
      'select 1 from public.people',
      'select 1 from ops.owner_recovery',
      'set role ops_astro_app',
      'create table public.x (n int)',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      await expect(sql.unsafe(text), text).rejects.toMatchObject({ code: '42501' });
    }
  } finally {
    await sql.end();
  }
});

it('set-up names one active owner by a confirmed address, and nobody else', async () => {
  const { person } = await namedOwner('lea');
  const { admin } = harness.world.db;
  await admin.execute('delete from ops.owner_recovery');
  const address = 'lea-way-back@example.test';
  await admin.execute(
    `insert into public.person_identifiers (business_id, id, person_id, kind, value,
       observed_value, source_system, review_state)
     values ($1, gen_random_uuid(), $2, 'email', $3, $3, 'entered_by_hand', 'confirmed')`,
    [harness.world.alpha, person.personId, address],
  );
  const named = async () =>
    await admin.execute<{ person_id: string }>('select person_id from ops.owner_recovery');
  await setRole(person.personId, 'admin');
  expect(await nameTheOwner(admin, address)).toHaveProperty('refused');
  expect(await named()).toEqual([]);
  await setRole(person.personId, 'owner');
  const retired = async (now: boolean) => {
    await admin.execute(
      `update public.person_identifiers set retired_at = case when $2 then now() end,
         retired_by_actor_id = case when $2 then $3::uuid end where value = $1`,
      [address, now, person.actorId],
    );
  };
  await retired(true);
  expect(await nameTheOwner(admin, address)).toHaveProperty('refused');
  await retired(false);
  expect(await nameTheOwner(admin, 'nobody@example.test')).toHaveProperty('refused');
  expect(await nameTheOwner(admin, address.toUpperCase())).toEqual({
    subjectDigest: createHash('sha256').update(person.presented.subject).digest('hex'),
  });
  expect(await named()).toEqual([{ person_id: person.personId }]);
});

const open = async (password: string) =>
  await openRecovery(addressFor(RECOVERY_LOGIN, ''), password);
/** Whether `password` is let in; the connection is ended again. One just closed may still count. */
async function letIn(password: string): Promise<boolean> {
  for (let tried = 0; ; tried += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      const calls = await open(password);
      // oxlint-disable-next-line no-await-in-loop
      await calls.close();
      return true;
    } catch (error) {
      const { code } = error as { readonly code?: unknown };
      if (code === '28P01') return false;
      if (code !== '53300' || tried === 20) throw error;
      // oxlint-disable-next-line no-await-in-loop
      await pause(50);
    }
  }
}

/** One renewal by `admin`: the papers written, what was said, and the exit code or what it threw. */
async function run(admin: Pick<AdminConnection, 'execute' | 'transaction'>, atShow?: () => void) {
  const papers: string[] = [];
  const said: string[] = [];
  const code = await renew(
    admin,
    async (password) => {
      papers.push(await Promise.resolve(password));
      atShow?.();
    },
    (line) => said.push(line),
  ).catch((error: unknown) => (error as Error).message);
  return { paper: papers[0] ?? '', papers: papers.length, words: said.join(' '), code };
}

/** A renewal nothing stops, and its paper. */
async function renewed(): Promise<string> {
  const { paper, code } = await run(renewer);
  expect(code).toBe(0);
  const { admin, name } = harness.world.db;
  await admin.execute(`grant connect on database "${name}" to ${RECOVERY_LOGIN}`);
  return paper;
}

it('nothing stops it: the new paper opens, the old one does not, and its open connection is ended', async () => {
  const old = await renewed();
  const standing = await open(old);
  const { paper, code, words } = await run(renewer);
  expect(code).toBe(0);
  expect(words).toContain('Made: the new password stands');
  expect(words).not.toContain('may still stand');
  await expect(standing.state()).rejects.toThrow();
  await standing.close();
  expect([await letIn(paper), await letIn(old)]).toEqual([true, false]);
});

it('stopped while the new paper is written: nothing was changed, and the old one opens', async () => {
  const old = await renewed();
  const { paper, code, words } = await run(renewer, () => {
    throw new Error('the window was closed');
  });
  expect([code, words]).toEqual(['the window was closed', '']);
  expect([await letIn(old), await letIn(paper)]).toEqual([true, false]);
});

it('refused at each statement of the change: the old paper opens, and both are to be kept', async () => {
  const old = await renewed();
  let statements = 0;
  /** The administrator, whose change is refused at its statement number `at`. */
  const stoppedAt = (at: number) => ({
    execute: renewer.execute,
    transaction: (async (body) => {
      statements = 0;
      return await renewer.transaction(
        async (execute) =>
          await body(async (text, values) => {
            statements += 1;
            if (statements === at) throw new Error('refused');
            return await execute(text, values);
          }),
      );
    }) as AdminConnection['transaction'],
  });
  await run(stoppedAt(0));
  const all = statements;
  expect(all).toBeGreaterThan(4);
  const before = await renewed();
  expect(await letIn(old)).toBe(false);
  for (let at = 1; at <= all; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one renewal after another
    const { paper, papers, code, words } = await run(stoppedAt(at));
    expect([papers, code], String(at)).toEqual([1, 1]);
    expect(words).toContain('KEEP BOTH PAPERS');
    // oxlint-disable-next-line no-await-in-loop
    expect([await letIn(before), await letIn(paper)], String(at)).toEqual([true, false]);
  }
});

it('changed, and the answer lost: the new paper opens, and both are to be kept till it is tried', async () => {
  const old = await renewed();
  const { paper, code, words } = await run({
    execute: renewer.execute,
    transaction: async (body, options) => {
      await renewer.transaction(body, options);
      throw new Error('the line broke');
    },
  });
  expect(code).toBe(1);
  expect(words).toContain('KEEP BOTH PAPERS');
  expect(words).toContain('destroy neither. Run "renew" again until it says "Made"');
  expect([await letIn(paper), await letIn(old)]).toEqual([true, false]);
});

it('changed, and the old connection may not be ended: the new paper stands and the owner is told', async () => {
  const old = await renewed();
  const standing = await open(old);
  const { paper, code, words } = await run({
    transaction: renewer.transaction,
    execute: async () => await Promise.reject(new Error('permission denied')),
  });
  expect(code).toBe(0);
  expect(words).toContain('Made: the new password stands');
  expect(words).toContain('A connection opened with the old password may still stand');
  expect(await standing.state()).toHaveProperty('last');
  await standing.close();
  expect([await letIn(paper), await letIn(old)]).toEqual([true, false]);
});
