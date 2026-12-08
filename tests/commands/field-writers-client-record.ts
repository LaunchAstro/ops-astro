// SPDX-License-Identifier: AGPL-3.0-only
//
// The P21 contract's shapes (`field-writers.test.ts`), and its one writer that
// is no task's: `record.update` (#2642, S2650-2), a client record's facts,
// whose history is its field's, read by `record.get` rather than `task.read`.
// Apart from the suite to keep it under the line limit.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import type { AgentWorld, Decider } from './agent-fixture.ts';

export type Body = Readonly<Record<string, unknown>>;
/** The write to send, and the field names it should record. */
export interface Write {
  readonly body: Body;
  readonly keys: readonly string[];
}
export interface Case {
  /** A write that changes something (or, for a command that writes no field, the write itself). */
  readonly change: () => Promise<Write>;
  /** The same command sent with what is already stored, where the command allows it. */
  readonly noop?: () => Promise<Body>;
  /** Where the change shows in a history other than the task's; absent for a task writer. */
  readonly shown?: (write: Write) => Promise<void>;
}

interface Held {
  readonly world: AgentWorld;
  readonly writer: Decider;
  readonly client: string;
}

/** `record.update` on the world's client, at its current revision; `held` reads the suite's state. */
export function clientRecordCase(held: () => Held): Case {
  return {
    change: async () => {
      const { world, client } = held();
      const rows = await world.db.admin.execute<{ readonly revision: string }>(
        'select revision::text as revision from public.records where id = $1',
        [client],
      );
      return {
        body: {
          command: 'record.update',
          operationId: randomUUID(),
          recordId: client,
          expectedRevision: Number(rows[0]?.revision),
          fields: { lifecycle: `P21 ${randomUUID().slice(0, 8)}`, tier: 'P21' },
        },
        keys: ['lifecycle', 'tier'],
      };
    },
    shown: async (write) => {
      const { world, writer, client } = held();
      const record = await executeRead(world.db.app, world.business, writer.presented, {
        read: 'record.get',
        recordId: client,
      } as never);
      const lifecycle = (write.body['fields'] as Body)['lifecycle'];
      expect(record).toHaveProperty(
        'record.fields',
        expect.arrayContaining([
          expect.objectContaining({
            key: 'lifecycle',
            history: expect.arrayContaining([expect.objectContaining({ to: lifecycle })]),
          }),
        ]),
      );
    },
  };
}
