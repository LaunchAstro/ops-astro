// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: an administrator's invitation or resend judges access:manage again after its last wait, so manage running out during the audit chain wait refuses SCOPE_NOT_GRANTED and writes nothing
//
// An administrator's invitation asks `access:manage` as well as the declared
// `access:share`. The act may wait after that ask (its limiter, the audit
// chain), so `access:manage` is judged again last, after every wait: an
// administrator's invitation or resend whose `access:manage` runs out during
// the act's last wait is refused `SCOPE_NOT_GRANTED` and writes nothing.

import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { advisoryLock, connect } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  addressFor,
  as,
  codeOf,
  invitationRow,
  noDatabase,
  useInvitationWorld,
  w,
} from './c39-t-world.ts';

useInvitationWorld();

/** A person holding `access:share` for good and `access:manage` until it is cut short. */
async function manager(): Promise<Member> {
  const who = await enrol(w.db.app, w.alpha, 'Mae Manager');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, who, 'share', undefined, false, 'access');
    await grantTo(tx, who, 'manage', undefined, false, 'access');
  });
  return who;
}

const manageEndsSoon = async (who: Member): Promise<void> => {
  await w.db.admin.execute(
    `update public.grants set expires_at = clock_timestamp() + interval '1500 milliseconds'
      where subject_id in ($1, $2) and collection = 'access' and action = 'manage'`,
    [who.personId, who.actorId],
  );
};

async function waitingOnALock(): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polled until the act waits
    const [row] = await w.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`,
    );
    if ((row?.n ?? 0) > 0) return;
    // oxlint-disable-next-line no-await-in-loop -- polled until the act waits
    await sleep(25);
  }
  throw new Error('the act never waited');
}

/** `act` run while alpha's audit chain is held, let go once `access:manage` has run out. */
async function acrossTheChain(act: () => Promise<CommandResult>): Promise<CommandResult> {
  const holder = connect(w.db.appUrl);
  try {
    const { running } = await holder.withBusiness(w.alpha, async (tx) => {
      await advisoryLock(tx, w.alpha.toLowerCase());
      const started = act();
      await Promise.race([waitingOnALock(), started]);
      await sleep(2500);
      return { running: started };
    });
    return await running;
  } finally {
    await holder.close();
  }
}

describe.skipIf(noDatabase)("an administrator's invitation judged after its last wait", () => {
  it("an administrator's invitation or resend whose access:manage lapses during the act's last wait is refused", async () => {
    const creator = await manager();
    await manageEndsSoon(creator);
    const address = addressFor('late-admin');
    const created = await acrossTheChain(
      async () =>
        await as(creator, 'invitation.create', {
          name: 'Ada Admin',
          email: address,
          role: 'admin',
        }),
    );
    expect(codeOf(created)).toBe('SCOPE_NOT_GRANTED');
    const [row] = await w.db.admin.execute('select 1 from public.invitations where address = $1', [
      address,
    ]);
    expect(row).toBeUndefined();

    const resender = await manager();
    const made = await as(resender, 'invitation.create', {
      name: 'Ada Admin',
      email: addressFor('resent-admin'),
      role: 'admin',
    });
    expect(codeOf(made)).toBe('applied');
    const invitationId = String((made as { recordId?: unknown }).recordId);
    const before = await invitationRow(invitationId);
    await manageEndsSoon(resender);
    const resent = await acrossTheChain(
      async () => await as(resender, 'invitation.resend', { invitationId }),
    );
    expect(codeOf(resent)).toBe('SCOPE_NOT_GRANTED');
    expect(await invitationRow(invitationId)).toStrictEqual(before);
  });
});
