// SPDX-License-Identifier: AGPL-3.0-only
//
// The mail the named owner gets after a recovery (#4075): owed by the reset
// row, made once however often the worker runs, never for an ordinary reset,
// never a day late, and with nothing in it that signs anybody in.

import { randomUUID } from 'node:crypto';
import { expect, it as test } from 'vitest';
import { runCloudMail } from '../../packages/core-custody/src/mail-run.ts';
import { c } from './c39-t-world.ts';
import {
  cipher,
  cloud,
  identity,
  noDatabase,
  sender,
  transport,
  useCloudMailWorld,
  w,
} from './cloud-mail-world.ts';

useCloudMailWorld();

const it = noDatabase ? test.skip : test;
const ADDRESS = 'way-back-owner@example.test';
const RETIRED = 'way-back-owner-before@example.test';
/** From the approved domain, as the sender gate asks before anything is prepared. */
const approved = { ...identity, from: `hello@${sender.subdomain}` };

/** A reset of the admin's login `ago`, carried out for a request unless `ordinary`. */
async function resetRow(ago: string, ordinary = false): Promise<string> {
  const { admin } = w.db;
  const [who] = await admin.execute<{ person: string; login: string; actor: string }>(
    `select pl.person_id as person, pl.login_id as login, a.id as actor
       from public.person_logins pl join public.actors a on a.business_id = pl.business_id
        and a.person_id = pl.person_id
      where pl.business_id = $1 and pl.person_id = $2 and pl.active limit 1`,
    [w.alpha, c.admin.personId],
  );
  await admin.execute(
    `insert into public.person_identifiers (business_id, id, person_id, kind, value,
       observed_value, source_system, review_state)
     select $1, gen_random_uuid(), $2, 'email', $3, $3, 'entered_by_hand', 'confirmed'
      where not exists (select 1 from public.person_identifiers where value = $3)`,
    [w.alpha, who?.person, ADDRESS],
  );
  // Seen later than the one in use, so only its being retired keeps the mail from it.
  await admin.execute(
    `insert into public.person_identifiers (business_id, id, person_id, kind, value,
       observed_value, source_system, review_state, last_observed_at, retired_at, retired_by_actor_id)
     select $1, gen_random_uuid(), $2, 'email', $3, $3, 'entered_by_hand', 'confirmed',
            now() + interval '1 hour', now(), $4
      where not exists (select 1 from public.person_identifiers where value = $3)`,
    [w.alpha, who?.person, RETIRED, who?.actor],
  );
  const request = randomUUID();
  await admin.execute(
    `insert into ops.owner_recovery_requests (id, business_id, person_id, login_id, factor_id)
     values ($1, $2, $3, $4, gen_random_uuid())`,
    [request, w.alpha, who?.person, who?.login],
  );
  const id = randomUUID();
  await admin.execute(
    `insert into public.factor_resets (business_id, id, person_id, login_id, reset_by_actor_id,
       provider_factor_id, reset_at, recovery_request_id, recovery_audit_key_id)
     values ($1, $2, $3, $4, $5, 'factor-made-up', now() - $6::interval, $7::uuid,
       case when $7::uuid is not null then 'made-up/key' end)`,
    [w.alpha, id, who?.person, who?.login, who?.actor, ago, ordinary ? null : request],
  );
  return id;
}

async function run(mode: 'live' | 'off'): Promise<readonly string[]> {
  await w.db.admin.execute(
    "update ops.mail_control set mode = $1, release_classes = '{staff}', release_evidence = 'made-up test', next_pass_at = now() where singleton",
    [mode],
  );
  const { provider, heard } = transport();
  await runCloudMail({
    cipher,
    identity: approved,
    provider,
    ownerTestTo: 'owner@example.test',
    database: cloud.database,
    businesses: [w.alpha],
    pace: async () => {},
  });
  return heard.filter((each) => each.includes(ADDRESS) || each.includes(RETIRED));
}

it('the owner is told once, in words that sign nobody in', async () => {
  await resetRow('30 hours');
  await resetRow('1 minute', true);
  expect(await run('live')).toEqual([]);
  const id = await resetRow('1 minute');
  expect(await run('off')).toEqual([]);
  const [heard, ...more] = await run('live');
  expect(more).toEqual([]);
  const mail = JSON.parse(heard ?? '{}') as { to: string[]; subject: string; text: string };
  expect(mail.to).toEqual([ADDRESS]);
  expect(mail.subject).toContain('second sign-in step was taken off');
  expect(mail.text).toContain(`${identity.appOrigin}/settings`);
  expect(mail.text).toMatch(/recovery login at \d{4}-\d\d-\d\d \d\d:\d\d UTC/u);
  expect(mail.text).not.toContain('#');
  expect(await run('live')).toEqual([]);
  expect(
    await w.db.admin.execute('select id, state from ops.mail_jobs where kind = $1', ['recovery']),
  ).toEqual([{ id, state: 'accepted' }]);
});
