// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Proves two References imports of one voice source for two clients, each on its own connection, stage one copy and refuse the other by source id.
//
// Two imports of one voice reference at once, each on a connection of its own, naming two
// clients of one business. Each import locks only its own client, so the client lock cannot
// order them. The business key every import takes after its client, before it reads a copy
// identity, does: the first import is held inside the store's upload open, with its client and
// the business key taken, and the second is seen waiting on that key. Released, the first
// commits its identity and the second finds it bound to the other client. The proof is ordered
// by what the database and the store stand-in report, never by a sleep. Every name is made up.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMediaStore } from '../../packages/core-commands/src/index.ts';
import { MEDIA_STORE } from '../acceptance/media-envelope.ts';
import { MediaStoreDouble } from '../review/media-store-double.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { serverUrl } from '../acceptance/world.ts';
import { createClient, harness, member, useClientsWorld } from '../authority/c32-clients-world.ts';
import { codeOf, sendOwn } from './brand-voice-submit-racers.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { gate, waitingOn } from '../support/lock-waits.ts';
import { file } from './client-references-import-world.ts';
import type { ReferenceExportFile } from '../../apps/cli/reference-export.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

const detail = (answer: CommandResult): Record<string, unknown> =>
  isCommandRefusal(answer) ? {} : (answer.detail as Record<string, unknown>);

/** The store stand-in, held inside its first upload open until the test lets it go. */
class HeldOpen extends MediaStoreDouble {
  readonly opened = gate();
  readonly finish = gate();
  override async open(key: string): Promise<{ readonly uploadId: string }> {
    this.opened.release();
    await this.finish.promise;
    return await super.open(key);
  }
}

const prepareOwn = (one: ReferenceExportFile, store: MediaStoreDouble): Promise<CommandResult> => {
  const { world } = harness;
  return withMediaStore(store, () =>
    sendOwn(world.db.appUrl, world.alpha, member(world.ada), {
      command: 'reference.import',
      operationId: randomUUID(),
      phase: 'prepare',
      clientId: one.clientId,
      files: [one],
      apply: true,
    }),
  );
};

test('two imports naming one source for two clients on separate connections stage one copy', async () => {
  const { world } = harness;
  const first = file(await createClient('Race import first'));
  const second = {
    ...file(await createClient('Race import second')),
    voiceReferenceId: first.voiceReferenceId,
  };
  const held = new HeldOpen(64);
  const winner = prepareOwn(first, held);
  await held.opened.promise;
  const loser = prepareOwn(second, MEDIA_STORE);
  try {
    await waitingOn(world.db.admin, 'advisory', 'pg_advisory_xact_lock');
  } finally {
    held.finish.release();
  }
  const answers = await Promise.all([winner, loser]);
  expect(answers.map((answer) => codeOf(answer))).toEqual(['applied', 'applied']);
  expect(detail(answers[0]!)['refused']).toEqual([]);
  expect(detail(answers[1]!)['uploads']).toEqual([]);
  expect(detail(answers[1]!)['refused']).toEqual([
    { voiceReferenceId: first.voiceReferenceId, code: 'SOURCE_MISMATCH' },
  ]);
  const ledger = await world.db.admin.execute<{ client_id: string; reference_client: string }>(
    `select c.client_id::text, r.client_id::text as reference_client
       from public.client_reference_copies c
       join public.client_references r on r.business_id = c.business_id and r.id = c.reference_id
      where c.business_id = $1 and c.voice_source_id = $2`,
    [world.alpha, first.voiceReferenceId],
  );
  expect(ledger).toEqual([{ client_id: first.clientId, reference_client: first.clientId }]);
  const [strays] = await world.db.admin.execute<{ count: number }>(
    'select count(*)::int as count from public.client_references where business_id = $1 and client_id = $2',
    [world.alpha, second.clientId],
  );
  expect(strays?.count, 'the refused import keeps no reference row').toBe(0);
});
