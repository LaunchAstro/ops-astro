// SPDX-License-Identifier: AGPL-3.0-only
//
// #3187: review media past an upload limit is refused in the words a client reference's start has,
// sent through the person envelope on a real database.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { MediaUploadLimits } from '../../packages/core-records/src/identity/quota.ts';
import { serverUrl } from '../acceptance/world.ts';
import { createClient, harness, member, useClientsWorld } from '../authority/c32-clients-world.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import {
  answerOf,
  mediaStart,
  over,
  sendUnder,
  startOf,
  uploader,
} from './client-references-limits-world.ts';

useClientsWorld();
const test = it.skipIf(serverUrl === undefined);

test("a review upload past the business's limit is refused in the words a reference's is", async () => {
  const { world } = harness;
  const elsewhere = await createClient('Another client');
  const other = await uploader([elsewhere]);
  expect(answerOf(await sendUnder({}, other, startOf(elsewhere)))).toBe('applied');
  // One client's review, begun by the administrator, and a teammate who may add to it alone.
  const begun = await mediaStart();
  expect(answerOf(await sendUnder({}, member(world.ada), begun))).toBe('applied');
  const [review] = await world.db.admin.execute<{ readonly party_id: string }>(
    `select party_id from public.reviews where task_id = $1 and kind = 'media'`,
    [begun['taskId']],
  );
  const teammate = await enrol(world.db.app, world.alpha, `Reviewer ${randomUUID().slice(0, 6)}`);
  await world.db.app.withBusiness(world.alpha, (tx) =>
    grantTo(tx, teammate, 'write', { kind: 'party', id: review!.party_id }, false, 'review'),
  );
  const send = async (limits: Partial<MediaUploadLimits>) =>
    await sendUnder(limits, teammate, { ...begun, operationId: randomUUID() });
  expect(await sendUnder({}, teammate, startOf(elsewhere))).toMatchObject({
    refused: true,
    code: 'SCOPE_NOT_GRANTED',
  });
  expect(answerOf(await send({}))).toBe('applied');

  for (const [holder, limits] of [
    ['business', { business: 1 }],
    ['businessBytes', { businessBytesPerDay: 1 }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one limit, then the next
    const refused = await send(limits);
    expect(answerOf(refused)).toEqual(over(holder));
    expect(isCommandRefusal(refused) && refused.fixes).toEqual([
      'This business has reached its upload limit for now; start a new upload later.',
    ]);
  }
  // Their own limit is their own use, so it says when.
  const own = await send({ person: 1 });
  expect(answerOf(own)).toEqual(over('person'));
  expect(isCommandRefusal(own) && own.fixes).toEqual([
    expect.stringMatching(/^Too many media uploads started for this person; .* in \d+ seconds\.$/u),
  ]);
});
