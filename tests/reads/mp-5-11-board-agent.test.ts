// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: its reason is in tests/db/suites-history.json
//
// MP-5-11 isolation, the third crossing: another person under a live
// delegation. The board is not an operation an agent's delegation carries, so
// it is refused, and the refusal carries no state position or canary from
// another task.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { agentWorld, codeOf, type AgentWorld } from '../commands/agent-fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'mp-5-11-board-agent: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

const CANARY = `canary-${randomUUID()}`;

describe.skipIf(serverUrl === undefined)(
  'MP-5-11 isolation: an agent under a live delegation',
  () => {
    let world: AgentWorld;

    beforeAll(async () => {
      world = await agentWorld('b8', `mp511-agent-${randomUUID().slice(0, 8)}`);
    }, 180_000);

    afterAll(async () => {
      await world?.drop();
    });

    it('is refused the board and shown no position or canary', async () => {
      const decider = await world.decider('decider');
      const other = await world.asPerson(decider, {
        command: 'task.create',
        operationId: randomUUID(),
        fields: { title: CANARY },
      });
      const otherId = isCommandRefusal(other) ? '' : (other.recordId ?? '');
      const picked = await world.pickUp(decider, 'the agent’s task');
      const answer = await world.asAgent(
        { command: 'task.board', operationId: randomUUID(), board: null },
        picked.credential,
      );
      expect(codeOf(answer)).toBe('DELEGATION_EXCLUDES_OPERATION');
      const text = JSON.stringify(answer);
      expect(text).not.toContain(CANARY);
      expect(text).not.toContain(otherId);
      expect(text).not.toMatch(/"statePosition"/u);
    });
  },
);
