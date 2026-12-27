// SPDX-License-Identifier: AGPL-3.0-only
//
// The owner's paper, renewed (#4075), stopped at each step in turn: one of the
// papers in hand always opens the way back, and what is said names which to
// keep. The administrator here is no superuser, as the hosted one is not.

import { setTimeout as pause } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it as test } from 'vitest';
import { connectAsAdmin, type AdminConnection } from '../../packages/core-records/src/index.ts';
import { openRecovery } from '../../scripts/ops/owner-recovery-main.ts';
import { paperPassword, RECOVERY_LOGIN, renew } from '../../scripts/ops/owner-recovery-setup.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useEndAccessWorld } from './c58-end-access-world.ts';

useEndAccessWorld();

const RENEWER = 'way_back_renewer';
const it = serverUrl === undefined ? test.skip : test;
let renewer: AdminConnection;

const addressFor = (username: string, password: string): string => {
  const url = new URL(serverUrl ?? '');
  [url.pathname, url.username, url.password] = [`/${harness.world.db.name}`, username, password];
  return url.toString();
};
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
const drop = async (role: string): Promise<void> => {
  const { admin } = harness.world.db;
  await admin.execute(`drop owned by ${role}`).catch(() => null);
  await admin.execute(`drop role if exists ${role}`);
};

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
});
afterAll(async () => {
  if (serverUrl === undefined) return;
  await renewer.close();
  await drop(RECOVERY_LOGIN);
  await drop(RENEWER);
});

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
async function made(): Promise<string> {
  const { paper, code } = await run(renewer);
  expect(code).toBe(0);
  const { admin, name } = harness.world.db;
  await admin.execute(`grant connect on database "${name}" to ${RECOVERY_LOGIN}`);
  return paper;
}

it('nothing stops it: the new paper opens, the old one does not, and its open connection is ended', async () => {
  const old = await made();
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
  const old = await made();
  const { paper, code, words } = await run(renewer, () => {
    throw new Error('the window was closed');
  });
  expect([code, words]).toEqual(['the window was closed', '']);
  expect([await letIn(old), await letIn(paper)]).toEqual([true, false]);
});

it('refused at each statement of the change: the old paper opens, and both are to be kept', async () => {
  const old = await made();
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
  const before = await made();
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
  const old = await made();
  const { paper, code, words } = await run({
    execute: renewer.execute,
    transaction: async (body, options) => {
      await renewer.transaction(body, options);
      throw new Error('the line broke');
    },
  });
  expect(code).toBe(1);
  expect(words).toContain('KEEP BOTH PAPERS');
  expect([await letIn(paper), await letIn(old)]).toEqual([true, false]);
});

it('changed, and the old connection may not be ended: the new paper stands and the owner is told', async () => {
  const old = await made();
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
