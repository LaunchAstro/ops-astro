// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: its reason is in tests/db/suites-history.json
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './role-case-harness.ts';
import {
  TOP_LEVEL_CELLS,
  declarationFor,
  probeValue,
  roomToApprove,
  surfacesOf,
} from './d06-cases.ts';
import { serverUrl } from './world.ts';

describe.skipIf(serverUrl === undefined)('C39-T invitation recipes in the D06 matrix', () => {
  let harness: Harness;
  beforeAll(async () => {
    harness = await createHarness('invitecontrols');
    await roomToApprove(harness);
  });
  afterAll(async () => {
    await harness?.close();
  });

  it.each(TOP_LEVEL_CELLS.filter((cell) => cell.operation === 'invitation.create'))(
    'invitation recipe supports the $surface positive control for $key',
    async (cell) => {
      const send = surfacesOf(harness);
      const positive = async () => {
        const prepared = await harness.positiveBody(declarationFor('invitation.create'));
        if ('exception' in prepared) throw new Error(prepared.exception);
        return { ...prepared.body, operationId: randomUUID() };
      };
      const control = await send(cell.surface, cell.operation, await positive());
      expect(control.code, `${cell.key} on ${cell.surface}: positive control`).toBe('ok');
      const body = await positive();
      const refused = await send(cell.surface, cell.operation, {
        ...body,
        [cell.key]: probeValue(cell.key),
      });
      expect(refused.code).toBe('FIELD_NOT_WRITABLE');
      const clean = await send(cell.surface, cell.operation, {
        ...body,
        operationId: randomUUID(),
      });
      expect(clean.code, `${cell.key} on ${cell.surface}: clean retry`).toBe('ok');
    },
    // Each generated cell gets its own budget; growing the matrix cannot
    // make unrelated controls share one test's clock.
    60_000,
  );
});
