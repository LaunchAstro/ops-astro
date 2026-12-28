// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: a client-to-client task.create crossing reaches the grant check on the app's client, the CLI and the API alike, so the named isolation suite proves the grant, not the body shape
import { describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { clientOne, rows, task, useIsolationWorld } from './api-1-isolation-world.ts';
import { threeWays } from './api-1-isolation-surfaces.ts';

describe.skipIf(databaseUrlFromEnvironment() === undefined)('API-1 client crossing', () => {
  useIsolationWorld();
  it('the client-to-client task.create crossing reaches the grant check on every surface', async () => {
    const row = rows.find((entry) => entry.command === 'task.create');
    if (row === undefined) throw new Error('task.create is missing from the catalogue');
    const answers = await threeWays(row, clientOne, 'alpha', { recordId: task.client2 });
    expect(answers).toHaveLength(3);
    expect(answers.map(({ code }) => code)).toEqual([
      'SCOPE_NOT_GRANTED',
      'SCOPE_NOT_GRANTED',
      'SCOPE_NOT_GRANTED',
    ]);
  });
});
