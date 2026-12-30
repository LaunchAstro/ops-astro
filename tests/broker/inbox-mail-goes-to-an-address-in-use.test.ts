// SPDX-License-Identifier: AGPL-3.0-only
//
// #4096: an inbox email goes to the person's latest confirmed address that is in
// use. A newer one that was retired is passed over by all three that ask: whom to
// try, the send, and the gate that releases a queued mail.

import { beforeEach, expect, it as vitestIt } from 'vitest';
import { sendInboxEmail } from '../../packages/core-custody/src/index.ts';
import { mailAuthorityNow, type MailJob } from '../../packages/core-custody/src/mail-authority.ts';
import { whomToTry } from '../../packages/core-custody/src/mail-candidates.ts';
import { mailAddressDigest } from '../../packages/core-custody/src/mail-outbox.ts';
import { itemFor, MAIL, noDatabase, useEmailWorld, w } from './email-world.ts';
import { choices, extra, freshInbox, timing, useTimingWorld } from './email-timing-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useEmailWorld();
useTimingWorld();

const NEWER = 'newer@example.test';

/** One of the person's confirmed addresses, seen an hour from now, retired or in use. */
const newer = async (retired: boolean): Promise<void> => {
  await w.db.admin.execute(
    `insert into public.person_identifiers
       (business_id, id, person_id, kind, value, observed_value, source_system, review_state,
        last_observed_at, retired_at, retired_by_actor_id)
     values ($1, gen_random_uuid(), $2, 'email', $3, $3, 'test', 'confirmed',
             now() + interval '1 hour', case when $4 then now() end, case when $4 then $5::uuid end)`,
    [w.alpha, w.person, NEWER, retired, extra.personAuthor],
  );
};
const retireAll = async (): Promise<void> => {
  await w.db.admin.execute(
    `update public.person_identifiers set retired_at = now(), retired_by_actor_id = $3
      where business_id = $1 and person_id = $2 and retired_at is null`,
    [w.alpha, w.person, extra.personAuthor],
  );
};
/** Whether the release gate lets a queued mail about `item` go to `address`. */
const released = async (item: string, address: string): Promise<boolean> =>
  await w.db.app.withBusiness(
    w.alpha,
    async (tx) =>
      await mailAuthorityNow(tx, {
        kind: 'inbox',
        item_ids: [item],
        recipient_class: 'client',
        address_digest: mailAddressDigest(address),
      } as unknown as MailJob),
  );
const tried = async (): Promise<readonly string[]> =>
  await w.db.app.withBusiness(w.alpha, async (tx) => await whomToTry(tx, timing(), 'daily', 5));

beforeEach(async () => {
  if (noDatabase) return;
  await freshInbox();
  await w.db.admin.execute(
    'delete from public.person_identifiers where person_id = $1 and value = $2',
    [w.person, NEWER],
  );
  await w.db.admin.execute(
    'update public.person_identifiers set retired_at = null, retired_by_actor_id = null where person_id = $1',
    [w.person],
  );
});

it('passes over a retired, newer address for the one in use', async () => {
  await newer(true);
  const item = await itemFor(w.task, 'mention');
  expect(await released(item, w.canary)).toBe(true);
  expect(await released(item, NEWER)).toBe(false);
  expect(await sendInboxEmail(w.db.app, w.alpha, item, w.broker, MAIL)).toMatchObject({ ok: true });
  const sent = w.provider.outbox.at(-1)?.body ?? '';
  expect(sent.includes(w.canary)).toBe(true);
  expect(sent.includes(NEWER)).toBe(false);
});

it('takes the newer one while it is in use', async () => {
  await newer(false);
  const item = await itemFor(w.task, 'mention');
  expect(await released(item, NEWER)).toBe(true);
  expect(await released(item, w.canary)).toBe(false);
  expect(await sendInboxEmail(w.db.app, w.alpha, item, w.broker, MAIL)).toMatchObject({ ok: true });
  expect((w.provider.outbox.at(-1)?.body ?? '').includes(NEWER)).toBe(true);
});

it('writes to nobody, and tries nobody, whose every address is retired', async () => {
  choices.set(`${w.person}/mention`, 'daily_batch');
  const item = await itemFor(w.task, 'mention');
  expect(await tried()).toEqual([w.person]);
  await retireAll();
  expect(await tried()).toEqual([]);
  expect(await released(item, w.canary)).toBe(false);
  const before = w.provider.received.length;
  expect(await sendInboxEmail(w.db.app, w.alpha, item, w.broker, MAIL)).toEqual({
    ok: false,
    code: 'NO_ADDRESS',
  });
  expect(w.provider.received).toHaveLength(before);
});
