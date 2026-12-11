// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it as vitestIt } from 'vitest';
import { issueShare } from '../../packages/core-records/src/authority/shares.ts';
import { sendInboxEmail } from '../../packages/core-custody/src/index.ts';
import { attemptsOf, itemFor, MAIL, noDatabase, useEmailWorld, w } from './email-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useEmailWorld();

it('a client identity grant sends no task email until that task is explicitly shared', async () => {
  await w.db.admin.execute(
    "update public.grants set revoked_at = now() where business_id = $1 and subject_id = $2 and scope_kind = 'record'",
    [w.alpha, w.person],
  );
  const item = await itemFor(w.task, 'mention');
  const before = w.provider.received.length;
  expect(await sendInboxEmail(w.db.app, w.alpha, item, w.broker, MAIL)).toEqual({
    ok: false,
    code: 'ITEM_WITHHELD',
  });
  expect(await attemptsOf(item)).toEqual([]);
  expect(w.provider.received.length).toBe(before);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const [actor] = await tx.query<{ id: string }>(
      "select id from public.actors where business_id = $1 and person_id = $2 and kind = 'person'",
      [tx.businessId, w.person],
    );
    if (actor === undefined) throw new Error('fixture recipient actor missing');
    await issueShare(tx, actor.id, { collection: 'task', recordId: w.task, personId: w.person });
  });
  expect(await sendInboxEmail(w.db.app, w.alpha, item, w.broker, MAIL)).toMatchObject({
    ok: true,
    state: 'accepted',
  });
  expect(w.provider.received.length).toBe(before + 1);
});
