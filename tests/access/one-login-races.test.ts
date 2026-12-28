// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 races on separate connections: two accepts, two creates, create beside accept or resend across expiry, a late resend beside another business's create, and an accept beside the other business's provisioning leave at most one hold that can become a login, with no deadlock
/* eslint-disable max-lines-per-function, no-await-in-loop -- each case keeps its schedule in one place, its rounds one at a time */
//
// One email, one login, under concurrency (#1999 D3): every act that makes or
// extends a hold on an address takes the address's lock first in its own
// work, and judges the other businesses after it. So two businesses racing
// for one address end with at most one hold that can become a login, and
// none of these schedules deadlocks. Each runs on separate connections, both
// queued behind one holder of a shared lock so either may win.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import {
  acceptInvitation,
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import { advisoryLock, connect, type Database } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { addressFor, c, codeOf, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { invited, latch, one, seated } from './enrolment-accept-world.ts';

useInvitationWorld();

/** A fresh person holding `access:share` in `business`, so no case spends another's hour. */
async function inviterIn(business: string): Promise<Member> {
  const who = await enrol(w.db.app, business, `Inviter ${randomUUID().slice(0, 6)}`);
  await w.db.app.withBusiness(business, async (tx) => {
    await grantTo(tx, who, 'share', undefined, false, 'access');
  });
  return who;
}

const act = async (
  database: Database,
  business: string,
  who: Member,
  command: string,
  body: Readonly<Record<string, unknown>>,
): Promise<CommandResult> =>
  await executeCommand(database, business, who.presented, 'api', {
    command,
    operationId: randomUUID(),
    ...body,
  } as never);

/**
 * An invitation in `business` to `address` with a live link, made as data from before the
 * rule: sent to an address of its own, then moved to `address`.
 */
async function preRule(business: string, address: string) {
  const sent = await invited(business === w.alpha ? c.admin : c.bravoAdmin, 'member', business);
  // An invitation's address is fixed now, so the move is made as a restore writes it.
  await w.db.admin.transaction(async (execute) => {
    await execute('set local session_replication_role = replica');
    await execute('update public.invitations set address = $2 where id = $1', [sent.id, address]);
  });
  return sent;
}

/** Both started behind `address`'s lock held on its own connection, then let go together. */
async function together<A, B>(
  address: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const holder = connect(w.db.appUrl);
  try {
    const gate = latch();
    const holding = holder.withBusiness(w.alpha, async (tx) => {
      await advisoryLock(tx, `login-address:${address}`);
      await gate.opened;
    });
    await delay(100);
    const both = Promise.all([first(), second()]);
    await delay(300);
    gate.open();
    await holding;
    return await both;
  } finally {
    await holder.close();
  }
}

/** Live pending invitations, and active person logins confirmed for it, across every business. */
const holdsOf = async (address: string) =>
  await one<{ pending: number; logins: number }>(
    `select (select count(*)::int from invitations
              where address = $1 and state = 'pending' and expires_at > now()) as pending,
            (select count(*)::int from person_identifiers p
               join person_logins pl on pl.business_id = p.business_id
                                    and pl.person_id = p.person_id and pl.active
              where p.kind = 'email' and p.review_state = 'confirmed' and p.value = $1) as logins`,
    [address],
  );

const taken: LoginProvider = {
  endSessions: async (): Promise<ProviderAnswer<void>> =>
    await Promise.resolve({ ok: false, fault: 'unreachable' }),
  deactivate: async (): Promise<ProviderAnswer<void>> =>
    await Promise.resolve({ ok: false, fault: 'unreachable' }),
  createUser: async () => await Promise.resolve({ ok: true, value: 'taken' as const }),
};

describe.skipIf(noDatabase)('one email, one login, under concurrency', () => {
  it('two accepts at once of pending invitations for one address in two businesses are both refused, and one revoke lets the other accept', async () => {
    const address = addressFor('two-accepts');
    const [alpha, bravo] = [await preRule(w.alpha, address), await preRule(w.bravo, address)];
    const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
    try {
      const answers = await together(
        address,
        async () => await acceptInvitation(a, alpha.token),
        async () => await acceptInvitation(b, bravo.token),
      );
      expect(answers).toStrictEqual([
        { ok: false, code: 'LOGIN_HELD_ELSEWHERE' },
        { ok: false, code: 'LOGIN_HELD_ELSEWHERE' },
      ]);
      expect(await holdsOf(address)).toStrictEqual({ pending: 2, logins: 0 });
      expect(
        codeOf(
          await act(w.db.app, w.bravo, c.bravoAdmin, 'invitation.revoke', {
            invitationId: bravo.id,
          }),
        ),
      ).toBe('applied');
      expect(await acceptInvitation(a, alpha.token)).toStrictEqual({ ok: true });
      expect(await seated(alpha.id)).toMatchObject({ state: 'accepted', logins: 1 });
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });

  it('two creates at once for one address in two businesses leave one pending invitation', async () => {
    const [inAlpha, inBravo] = [await inviterIn(w.alpha), await inviterIn(w.bravo)];
    for (let round = 0; round < 4; round += 1) {
      const address = addressFor('two-creates');
      const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
      try {
        const body = { name: 'Ivy Invitee', email: address, role: 'member' };
        const answers = await together(
          address,
          async () => await act(a, w.alpha, inAlpha, 'invitation.create', body),
          async () => await act(b, w.bravo, inBravo, 'invitation.create', body),
        );
        expect(answers.map((answer) => codeOf(answer)).toSorted()).toStrictEqual([
          'LOGIN_HELD_ELSEWHERE',
          'applied',
        ]);
        expect(await holdsOf(address)).toStrictEqual({ pending: 1, logins: 0 });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    }
  });

  it('a create beside an accept in one business across the old invitation expiry ends consistent, with no deadlock', async () => {
    const creator = await inviterIn(w.alpha);
    for (let round = 0; round < 3; round += 1) {
      const sent = await invited();
      await w.db.admin.execute(
        `update public.invitations set expires_at = clock_timestamp() + interval '350 milliseconds'
          where id = $1`,
        [sent.id],
      );
      const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
      try {
        const [accepted, created] = await together(
          sent.address,
          async () => await acceptInvitation(a, sent.token),
          async () =>
            await act(b, w.alpha, creator, 'invitation.create', {
              name: 'Ivy Again',
              email: sent.address,
              role: 'member',
            }),
        );
        // Accepted first: the address is a member's, and the create is refused.
        if (accepted.ok) expect(codeOf(created)).toBe('UNIQUE_VALUE_TAKEN');
        expect(['applied', 'UNIQUE_VALUE_TAKEN']).toContain(codeOf(created));
        const holds = await holdsOf(sent.address);
        expect(holds.pending + holds.logins).toBeLessThanOrEqual(1);
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    }
  });

  it('a create beside a resend across the old invitation expiry, and a late resend beside another business create, leave at most one live hold, with no deadlock', async () => {
    const [creator, bravoCreator] = [await inviterIn(w.alpha), await inviterIn(w.bravo)];
    for (const where of [w.alpha, w.bravo]) {
      const resender = await inviterIn(w.alpha);
      const address = addressFor('resend-race');
      const made = await act(w.db.app, w.alpha, resender, 'invitation.create', {
        name: 'Ivy Invitee',
        email: address,
        role: 'member',
      });
      const invitationId = String((made as { recordId?: unknown }).recordId);
      await w.db.admin.execute(
        `update public.invitations set expires_at = clock_timestamp() + interval '350 milliseconds'
          where id = $1`,
        [invitationId],
      );
      const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
      try {
        const answers = await together(
          address,
          async () => await act(a, w.alpha, resender, 'invitation.resend', { invitationId }),
          async () =>
            await act(b, where, where === w.alpha ? creator : bravoCreator, 'invitation.create', {
              name: 'Ivy Again',
              email: address,
              role: 'member',
            }),
        );
        for (const answer of answers) expect(codeOf(answer)).not.toMatch(/FAULT|DEADLOCK/u);
        const holds = await holdsOf(address);
        expect(holds.pending, where).toBeLessThanOrEqual(1);
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    }
  });

  it('an accept beside the other business provisioning of the same address never leaves two working logins', async () => {
    const address = addressFor('accept-provision');
    const bravo = await preRule(w.bravo, address);
    expect(await acceptInvitation(w.db.app, bravo.token)).toStrictEqual({ ok: true });
    const alpha = await preRule(w.alpha, address);
    const [owed] = await w.db.admin.execute<{ id: string }>(
      'select id from public.login_provisions where invitation_id = $1',
      [bravo.id],
    );
    const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
    try {
      const [accepted] = await together(
        address,
        async () => await acceptInvitation(a, alpha.token),
        async () => await settleLoginProvisions(b, w.bravo, taken, { only: [String(owed?.id)] }),
      );
      expect(['LOGIN_HELD_ELSEWHERE', 'accepted']).toContain(
        accepted.ok ? 'accepted' : accepted.code,
      );
      expect((await holdsOf(address)).logins).toBeLessThanOrEqual(1);
      // Once bravo's login is refused, alpha's same link accepts.
      if (!accepted.ok) expect(await acceptInvitation(a, alpha.token)).toStrictEqual({ ok: true });
      expect(await holdsOf(address)).toMatchObject({ logins: 1 });
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });
});
