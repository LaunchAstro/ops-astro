// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #1012: invitation.list leaves out an invitation ended past the business's own retention window, name and address with it, and deletes nothing; a pending one and one whose password link can be renewed are always listed; another business's window changes nothing.
//
// #1012: `invitation.list` leaves out an invitation that ended longer ago than
// the business's own `retention_window_days`, name and address with it, and
// deletes nothing. A pending one is listed however old, and so is an accepted
// one whose password link can still be renewed, since it is renewed from this
// list. Another business's window changes nothing here.

import { beforeEach, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { installBusinessSettings } from '../../packages/core-records/src/records/business-settings.ts';
import type { InvitationListResult } from '../../packages/core-wire/src/index.ts';
import { addressFor, as, c, codeOf, invite } from './c39-t-world.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import { made, pass, teamAccepted, workerOf } from './first-password-world.ts';

useClientLoginWorld();

const setWindow = async (business: string, days: number): Promise<void> => {
  await w.db.app.withBusiness(business, async (tx) => await installBusinessSettings(tx));
  const set = await w.db.admin.execute(
    `update public.business_settings set value = to_jsonb($2::int)
      where business_id = $1 and key = 'retention_window_days' returning id`,
    [business, days],
  );
  expect(set).toHaveLength(1);
};

const endedDaysAgo = async (invitationId: string, days: number): Promise<void> => {
  await w.db.admin.execute(
    `update public.invitations set ended_at = clock_timestamp() - make_interval(days => $2)
      where id = $1`,
    [invitationId, days],
  );
};

/** An invitation revoked `days` ago, and the address it was sent to. */
async function revoked(name: string, days: number): Promise<{ id: string; address: string }> {
  const address = addressFor(name);
  const id = await invite(c.admin, address);
  expect(codeOf(await as(c.admin, 'invitation.revoke', { invitationId: id }))).toBe('applied');
  await endedDaysAgo(id, days);
  return { id, address };
}

const listed = async (): Promise<InvitationListResult['invitations']> => {
  const answer = await executeRead(w.db.app, w.alpha as never, c.admin.presented, {
    read: 'invitation.list',
  } as never);
  expect(answer).toMatchObject({ ok: true });
  return (answer as unknown as InvitationListResult).invitations;
};

const idsListed = async (): Promise<readonly string[]> =>
  (await listed()).map((row) => row.invitationId);

beforeEach(async () => {
  if (noDatabase) return;
  await setWindow(w.alpha, 30);
  await setWindow(w.bravo, 3650);
});

describe.skipIf(noDatabase)('the invitation list and the retention window', () => {
  it('leaves out one ended past the window, its address with it, and deletes nothing', async () => {
    const recent = await revoked('ended-inside', 29);
    const old = await revoked('ended-past', 31);
    const rows = await listed();
    expect(rows.map((row) => row.invitationId)).toContain(recent.id);
    expect(rows.map((row) => row.invitationId)).not.toContain(old.id);
    expect(JSON.stringify(rows)).not.toContain(old.address);
    const kept = await w.db.admin.execute('select 1 from public.invitations where id = $1', [
      old.id,
    ]);
    expect(kept).toHaveLength(1);
  });

  it("follows the business's own window when it is changed", async () => {
    const old = await revoked('window-widened', 31);
    expect(await idsListed()).not.toContain(old.id);
    await setWindow(w.alpha, 90);
    expect(await idsListed()).toContain(old.id);
    await setWindow(w.alpha, 0);
    expect(await idsListed()).not.toContain(old.id);
  });
});

describe.skipIf(noDatabase)('an old invitation something can still be done with', () => {
  it('lists a pending one however long ago it was made and lapsed', async () => {
    const pending = await invite(c.admin, addressFor('pending-long'));
    await w.db.admin.execute(
      `update public.invitations set created_at = now() - interval '400 days',
          expires_at = now() - interval '390 days' where id = $1`,
      [pending],
    );
    const row = (await listed()).find((each) => each.invitationId === pending);
    expect(row).toMatchObject({ state: 'expired' });
  });

  it('lists an accepted one past the window only while its password link can be renewed', async () => {
    const worker = await workerOf();
    await pass(worker);
    const accepted = await teamAccepted();
    await made(accepted);
    await pass(worker);
    const [row] = await w.db.admin.execute<{ id: string }>(
      'select invitation_id as id from public.login_provisions where id = $1',
      [accepted.provision],
    );
    const id = row?.id ?? '';
    await endedDaysAgo(id, 31);
    expect(await idsListed()).not.toContain(id);
    // The mailed link runs out unused, so an administrator may send another from the list.
    await w.db.admin.execute(
      `update public.password_reset_tokens set created_at = created_at - interval '73 hours',
          expires_at = expires_at - interval '73 hours' where login_id = $1`,
      [accepted.login],
    );
    const renewable = (await listed()).find((each) => each.invitationId === id);
    expect(renewable).toMatchObject({ state: 'accepted', canRenewPassword: true });
  });
});
