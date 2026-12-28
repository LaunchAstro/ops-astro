// SPDX-License-Identifier: AGPL-3.0-only
//
// #3822: `withGrantsAfterTask` runs its work in a savepoint, its grants held
// `nowait`. A grant being changed (55P03) sends it back once: it waits for the
// grants outside the savepoint and does the work a last time. No other fault
// is taken for that one, and a second 55P03 leaves as it came.

import { describe, expect, it } from 'vitest';
import {
  withGrantsAfterTask,
  type TenantQuery,
  type TransactionQuery,
} from '../../packages/core-records/src/index.ts';

const fault = (code: string): Error & { readonly code: string } =>
  Object.assign(new Error(code), { code });

const query = async <Row>(): Promise<readonly Row[]> => await Promise.resolve([]);

/** A transaction whose savepoint answers as the driver's does, `steps` naming what ran in turn. */
function transaction(steps: string[]): TransactionQuery {
  const tx: TransactionQuery = {
    businessId: 'outer',
    query,
    savepoint: async (work) => {
      steps.push('savepoint');
      try {
        await work({ ...tx, businessId: 'inner' });
        return true;
      } catch {
        steps.push('rolled back');
        return false;
      }
    },
  };
  return tx;
}

/** `withGrantsAfterTask` over work that fails with each of `codes` in turn, then answers. */
async function run(codes: readonly string[]) {
  const steps: string[] = [];
  const left = [...codes];
  const answer = await withGrantsAfterTask(
    transaction(steps),
    async () => {
      steps.push('hold');
      await Promise.resolve();
    },
    async (tx, wait) => {
      steps.push(`work ${tx.businessId} ${wait}`);
      const code = left.shift();
      if (code !== undefined) throw fault(code);
      return await Promise.resolve('landed');
    },
  ).catch((error: { readonly code?: string }) => `threw ${String(error.code)}`);
  return { answer, steps };
}

describe('grants taken after a task', () => {
  it('are not waited for when nobody is changing them', async () => {
    expect(await run([])).toStrictEqual({
      answer: 'landed',
      steps: ['savepoint', 'work inner nowait'],
    });
  });

  it('are waited for outside the savepoint when one is being changed, and the work runs once more', async () => {
    expect(await run(['55P03'])).toStrictEqual({
      answer: 'landed',
      steps: ['savepoint', 'work inner nowait', 'rolled back', 'hold', 'work outer wait'],
    });
  });

  it('end there: a second busy lock leaves as it came, with no third run', async () => {
    expect(await run(['55P03', '55P03'])).toStrictEqual({
      answer: 'threw 55P03',
      steps: ['savepoint', 'work inner nowait', 'rolled back', 'hold', 'work outer wait'],
    });
  });

  it.each(['40P01', '23505', '57014'])('leave %s as it came, with no second run', async (code) => {
    expect(await run([code])).toStrictEqual({
      answer: `threw ${code}`,
      steps: ['savepoint', 'work inner nowait', 'rolled back'],
    });
  });

  it('are refused without a savepoint to go back to', async () => {
    const bare: TenantQuery = { businessId: 'bare', query };
    await expect(
      withGrantsAfterTask(
        bare,
        async () => await Promise.resolve(),
        async () => await Promise.resolve('landed'),
      ),
    ).rejects.toThrow('grants after a task need a savepoint');
  });
});
