// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 attacked with fixed interleavings on separate connections, both win orders: accepts, creates, resends, revokes, expiry and provisioning on one address across two businesses, case and spacing variants, and the limiter across two addresses leave at most one hold, write nothing on a refusal and end inside a bound
/* eslint-disable max-lines, max-lines-per-function, no-await-in-loop -- each schedule keeps its interleaving in one place */
//
// One email, one login, attacked on separate connections with fixed
// interleavings. Each schedule pins which act holds the address first: the
// leader is stopped on the lock it takes right after the address's (an
// accept's or a resend's invitation row, a create's address limiter), the
// follower is started and seen waiting on an advisory lock, and only then is
// the leader let go. Both win orders are run where the order matters. After
// each, at most one business holds the address as a live pending invitation
// or a confirmed address with an active login, a refused act wrote nothing,
// and every act ended inside its bound (no deadlock, no hang).

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { expireInvitations } from '../../packages/core-commands/src/commands/invitations.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import {
  acceptInvitation,
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { addressFor, c, codeOf, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { invited, latch, NOTHING, one, seated } from './enrolment-accept-world.ts';

useInvitationWorld();

const BOUND = 20_000;

/** The work, or a `HUNG` failure naming it once the bound passes. */
async function within<T>(work: Promise<T>, what: string, ms = BOUND): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`HUNG: ${what} did not end in ${String(ms)} ms`)),
      ms,
    );
  });
  try {
    return await Promise.race([work, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** Backends of this database waiting on a lock: advisory, or a row's. */
async function waiters(kind: 'advisory' | 'row'): Promise<number> {
  const [row] = await w.db.admin.execute<{ n: number }>(
    `select count(distinct l.pid)::int as n
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()
        and case when $1::text = 'advisory' then l.locktype = 'advisory'
                 else l.locktype in ('transactionid', 'tuple') end`,
    [kind],
  );
  return row?.n ?? 0;
}

/** Resolves once `n` backends wait on `kind`; fails naming the schedule step otherwise. */
async function until(kind: 'advisory' | 'row', n: number, step: string): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    if ((await waiters(kind)) >= n) return;
    await delay(25);
  }
  throw new Error(`NEVER_WAITED: ${step} (wanted ${String(n)} on ${kind})`);
}

interface Held {
  release(): Promise<void>;
}

/** One statement's locks held in `business` on a connection of their own, until released. */
async function holding(business: string, sql: string, values: unknown[]): Promise<Held> {
  const db = connect(w.db.appUrl);
  const [gate, ready] = [latch(), latch()];
  const done = db.withBusiness(business, async (tx) => {
    await tx.query(sql, values);
    ready.open();
    await gate.opened;
  });
  await Promise.race([ready.opened, done]);
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      gate.open();
      try {
        await done;
      } finally {
        await db.close();
      }
    },
  };
}

const LOCK = 'select pg_advisory_xact_lock(hashtextextended($1, 0))';

/** The invitation's row, as an accept or a resend takes it right after the address. */
const rowOf = async (business: string, invitationId: string): Promise<Held> =>
  await holding(
    business,
    'select id from invitations where business_id = $1 and id = $2 for update',
    [business, invitationId],
  );

/** The address limiter, the lock a member's create takes right after the address. */
const limiterOf = async (business: string, address: string): Promise<Held> =>
  await holding(business, LOCK, [`limit:${business}:invitation:address:${address}`]);

const keyHeld = async (business: string, key: string): Promise<Held> =>
  await holding(business, LOCK, [key]);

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

const creating = async (
  database: Database,
  business: string,
  who: Member,
  email: string,
): Promise<CommandResult> =>
  await act(database, business, who, 'invitation.create', {
    name: 'Ivy Invitee',
    email,
    role: 'member',
  });

/** An invitation in `business` to `address` with a live link, as data from before the rule. */
async function preRule(business: string, address: string) {
  const sent = await invited(business === w.alpha ? c.admin : c.bravoAdmin, 'member', business);
  // An invitation's address is fixed now, so the move is made as a restore writes it.
  await w.db.admin.transaction(async (execute) => {
    await execute('set local session_replication_role = replica');
    await execute('update public.invitations set address = $2 where id = $1', [sent.id, address]);
  });
  return { ...sent, address };
}

/** The businesses holding `address` as the lookup counts it: live pending, or a working login. */
async function holders(address: string): Promise<string[]> {
  const rows = await w.db.admin.execute<{ business: string }>(
    `select business_id as business from invitations
      where address = $1 and state = 'pending' and expires_at > now()
     union
     select p.business_id from person_identifiers p
       join person_logins pl on pl.business_id = p.business_id
                            and pl.person_id = p.person_id and pl.active
      where p.kind = 'email' and p.review_state = 'confirmed' and lower(btrim(p.value)) = $1`,
    [address],
  );
  return rows.map((row) => row.business).toSorted();
}

const name = (business: string): string => (business === w.alpha ? 'alpha' : 'bravo');
const HELD = { ok: false, code: 'LOGIN_HELD_ELSEWHERE' } as const;
const UNSEATED = { state: 'pending', ...NOTHING };

const taken: LoginProvider = {
  endSessions: async (): Promise<ProviderAnswer<void>> =>
    await Promise.resolve({ ok: false, fault: 'unreachable' }),
  deactivate: async (): Promise<ProviderAnswer<void>> =>
    await Promise.resolve({ ok: false, fault: 'unreachable' }),
  createUser: async () => await Promise.resolve({ ok: true, value: 'taken' as const }),
};

/** Two fresh app connections, closed after the work. */
async function onTwo<T>(work: (a: Database, b: Database) => Promise<T>): Promise<T> {
  const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
  try {
    return await work(a, b);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

describe.skipIf(noDatabase)('one email, one login, attacked with fixed interleavings', () => {
  it.each(['alpha', 'bravo'])(
    'two accepts of pending invitations for one address in two businesses, %s holding the address while the other waits on it, are both refused and seat nothing',
    async (leader) => {
      const address = addressFor('attack-two-accepts');
      const alpha = await preRule(w.alpha, address);
      const bravo = await preRule(w.bravo, address);
      const [first, second] =
        leader === 'alpha'
          ? [
              { in: w.alpha, sent: alpha },
              { in: w.bravo, sent: bravo },
            ]
          : [
              { in: w.bravo, sent: bravo },
              { in: w.alpha, sent: alpha },
            ];
      await onTwo(async (a, b) => {
        const row = await rowOf(first.in, first.sent.id);
        try {
          const leading = acceptInvitation(a, first.sent.token);
          await until('row', 1, 'the leading accept holds the address');
          const following = acceptInvitation(b, second.sent.token);
          await until('advisory', 1, 'the following accept waits on the address');
          await row.release();
          expect(await within(Promise.all([leading, following]), 'two accepts')).toStrictEqual([
            HELD,
            HELD,
          ]);
        } finally {
          await row.release();
        }
      });
      expect(await seated(alpha.id)).toMatchObject(UNSEATED);
      expect(await seated(bravo.id)).toMatchObject(UNSEATED);
    },
    60_000,
  );

  it.each(['accept', 'create'])(
    'an accept in alpha beside a create of its address in bravo, the %s holding the address first, seats alpha and refuses bravo',
    async (leader) => {
      const sent = await invited();
      const creator = await inviterIn(w.bravo);
      await onTwo(async (a, b) => {
        const lock =
          leader === 'accept'
            ? await rowOf(w.alpha, sent.id)
            : await limiterOf(w.bravo, sent.address);
        try {
          const accepting = leader === 'accept' ? acceptInvitation(a, sent.token) : undefined;
          const created =
            leader === 'create' ? creating(b, w.bravo, creator, sent.address) : undefined;
          await until(
            leader === 'accept' ? 'row' : 'advisory',
            1,
            `the ${leader} holds the address`,
          );
          const accepted = accepting ?? acceptInvitation(a, sent.token);
          const create = created ?? creating(b, w.bravo, creator, sent.address);
          await until(
            'advisory',
            leader === 'accept' ? 1 : 2,
            'the other act waits on the address',
          );
          await lock.release();
          const [acceptAnswer, createAnswer] = await within(
            Promise.all([accepted, create]),
            'accept beside create',
          );
          expect(acceptAnswer).toStrictEqual({ ok: true });
          expect(codeOf(createAnswer)).toBe('LOGIN_HELD_ELSEWHERE');
        } finally {
          await lock.release();
        }
      });
      expect(await holders(sent.address)).toStrictEqual([w.alpha]);
      expect(await seated(sent.id)).toMatchObject({ state: 'accepted', logins: 1, owed: 1 });
    },
    60_000,
  );

  it('an accept holding the address across its invitation lapse, with a create in bravo begun after the lapse waiting on it, seats nothing and lets bravo invite', async () => {
    const sent = await invited();
    const creator = await inviterIn(w.bravo);
    await w.db.admin.execute(
      `update invitations set expires_at = clock_timestamp() + interval '1200 milliseconds'
        where id = $1`,
      [sent.id],
    );
    await onTwo(async (a, b) => {
      const row = await rowOf(w.alpha, sent.id);
      try {
        const accepting = acceptInvitation(a, sent.token);
        await until('row', 1, 'the accept holds the address');
        await delay(1500);
        const create = creating(b, w.bravo, creator, sent.address);
        await until('advisory', 1, 'the create waits on the address');
        await row.release();
        const [accepted, created] = await within(
          Promise.all([accepting, create]),
          'accept across lapse',
        );
        expect(accepted).toStrictEqual({ ok: false, code: 'ENROLMENT_LINK_INVALID' });
        expect(codeOf(created)).toBe('applied');
      } finally {
        await row.release();
      }
    });
    expect(await holders(sent.address)).toStrictEqual([w.bravo]);
    expect(await seated(sent.id)).toMatchObject(UNSEATED);
  }, 60_000);

  it.each(['settle', 'accept'])(
    "an accept in alpha beside bravo's provisioning answered taken for the same address, the %s first, never leaves two working logins and the link accepts once bravo's hold is gone",
    async (leader) => {
      const address = addressFor('attack-provision');
      const bravo = await preRule(w.bravo, address);
      expect(await acceptInvitation(w.db.app, bravo.token)).toStrictEqual({ ok: true });
      const alpha = await preRule(w.alpha, address);
      const [owed] = await w.db.admin.execute<{ id: string }>(
        'select id from public.login_provisions where invitation_id = $1',
        [bravo.id],
      );
      const settle = async (database: Database) =>
        await settleLoginProvisions(database, w.bravo, taken, { only: [String(owed?.id)] });
      await onTwo(async (a, b) => {
        if (leader === 'settle') {
          // The stamp has switched bravo's mapping off and waits, uncommitted, on bravo's worker key.
          const worker = await keyHeld(w.bravo, `worker-actor:${w.bravo}`);
          try {
            const settling = settle(b);
            await until('advisory', 1, "bravo's stamp waits on its worker key");
            expect(await within(acceptInvitation(a, alpha.token), 'accept')).toStrictEqual(HELD);
            expect(await seated(alpha.id)).toMatchObject(UNSEATED);
            await worker.release();
            await within(settling, 'settle');
          } finally {
            await worker.release();
          }
          expect(await within(acceptInvitation(a, alpha.token), 'accept again')).toStrictEqual({
            ok: true,
          });
        } else {
          const row = await rowOf(w.alpha, alpha.id);
          try {
            const accepting = acceptInvitation(a, alpha.token);
            await until('row', 1, 'the accept holds the address');
            await within(settle(b), 'settle beside a held address');
            await row.release();
            expect(await within(accepting, 'accept')).toStrictEqual({ ok: true });
          } finally {
            await row.release();
          }
        }
      });
      expect(await holders(address)).toStrictEqual([w.alpha]);
      expect(await seated(alpha.id)).toMatchObject({ state: 'accepted', logins: 1 });
    },
    60_000,
  );

  it.each(['resend', 'create'])(
    'a resend of a live invitation in alpha beside a create of its address in bravo, the %s holding the address first, extends alpha and refuses bravo',
    async (leader) => {
      const resender = await inviterIn(w.alpha);
      const creator = await inviterIn(w.bravo);
      const address = addressFor('attack-resend');
      const made = await creating(w.db.app, w.alpha, resender, address);
      const invitationId = String((made as { recordId?: unknown }).recordId);
      await onTwo(async (a, b) => {
        const lock =
          leader === 'resend'
            ? await rowOf(w.alpha, invitationId)
            : await limiterOf(w.bravo, address);
        try {
          const resent =
            leader === 'resend'
              ? act(a, w.alpha, resender, 'invitation.resend', { invitationId })
              : undefined;
          const created = leader === 'create' ? creating(b, w.bravo, creator, address) : undefined;
          await until(
            leader === 'resend' ? 'row' : 'advisory',
            1,
            `the ${leader} holds the address`,
          );
          const resend = resent ?? act(a, w.alpha, resender, 'invitation.resend', { invitationId });
          const create = created ?? creating(b, w.bravo, creator, address);
          await until(
            'advisory',
            leader === 'resend' ? 1 : 2,
            'the other act waits on the address',
          );
          await lock.release();
          const answers = await within(Promise.all([resend, create]), 'resend beside create');
          expect(answers.map((answer) => codeOf(answer))).toStrictEqual([
            'applied',
            'LOGIN_HELD_ELSEWHERE',
          ]);
        } finally {
          await lock.release();
        }
      });
      expect(await holders(address)).toStrictEqual([w.alpha]);
    },
    60_000,
  );

  it.each(['resend', 'create'])(
    'a resend begun before its invitation lapsed beside a create in bravo begun after, the %s holding the address first, refuses the resend and leaves bravo the one hold',
    async (leader) => {
      const resender = await inviterIn(w.alpha);
      const creator = await inviterIn(w.bravo);
      const address = addressFor('attack-resend-lapse');
      const made = await creating(w.db.app, w.alpha, resender, address);
      const invitationId = String((made as { recordId?: unknown }).recordId);
      await w.db.admin.execute(
        `update invitations set expires_at = clock_timestamp() + interval '1200 milliseconds'
          where id = $1`,
        [invitationId],
      );
      await onTwo(async (a, b) => {
        if (leader === 'resend') {
          const row = await rowOf(w.alpha, invitationId);
          try {
            const resend = act(a, w.alpha, resender, 'invitation.resend', { invitationId });
            await until('row', 1, 'the resend holds the address');
            await delay(1500);
            const create = creating(b, w.bravo, creator, address);
            await until('advisory', 1, 'the create waits on the address');
            await row.release();
            const answers = await within(Promise.all([resend, create]), 'resend across lapse');
            expect(answers.map((answer) => codeOf(answer))).toStrictEqual([
              'TRANSITION_NOT_PERMITTED',
              'applied',
            ]);
          } finally {
            await row.release();
          }
        } else {
          // The resend begins before the lapse and is held at alpha's access lock, before the
          // address; the create begins after it and takes the address first.
          const access = await keyHeld(w.alpha, `access:${w.alpha}`);
          const limiter = await limiterOf(w.bravo, address);
          try {
            const resend = act(a, w.alpha, resender, 'invitation.resend', { invitationId });
            await until('advisory', 1, "the resend waits on alpha's access lock");
            await delay(1500);
            const create = creating(b, w.bravo, creator, address);
            await until('advisory', 2, 'the create holds the address');
            await access.release();
            await until('advisory', 2, 'the resend waits on the address');
            await limiter.release();
            const answers = await within(Promise.all([resend, create]), 'create across lapse');
            expect(answers.map((answer) => codeOf(answer))).toStrictEqual([
              'TRANSITION_NOT_PERMITTED',
              'applied',
            ]);
          } finally {
            await access.release();
            await limiter.release();
          }
        }
      });
      expect(await holders(address)).toStrictEqual([w.bravo]);
    },
    60_000,
  );

  it.each(['committed', 'uncommitted'])(
    "an accept in alpha judged while bravo's revoke of its invitation to the same address is %s seats alpha only once the revoke has committed",
    async (state) => {
      const address = addressFor('attack-revoke');
      const alpha = await preRule(w.alpha, address);
      const bravo = await preRule(w.bravo, address);
      await onTwo(async (a) => {
        if (state === 'committed') {
          const row = await rowOf(w.alpha, alpha.id);
          try {
            const accepting = acceptInvitation(a, alpha.token);
            await until('row', 1, 'the accept holds the address');
            const revoked = act(w.db.app, w.bravo, c.bravoAdmin, 'invitation.revoke', {
              invitationId: bravo.id,
            });
            expect(codeOf(await within(revoked, 'revoke beside a held address'))).toBe('applied');
            await row.release();
            expect(await within(accepting, 'accept')).toStrictEqual({ ok: true });
          } finally {
            await row.release();
          }
        } else {
          const row = await rowOf(w.bravo, bravo.id);
          try {
            const revoked = act(w.db.app, w.bravo, c.bravoAdmin, 'invitation.revoke', {
              invitationId: bravo.id,
            });
            await until('row', 1, 'the revoke waits on its row');
            expect(await within(acceptInvitation(a, alpha.token), 'accept')).toStrictEqual(HELD);
            await row.release();
            expect(codeOf(await within(revoked, 'revoke'))).toBe('applied');
          } finally {
            await row.release();
          }
          expect(await within(acceptInvitation(a, alpha.token), 'accept again')).toStrictEqual({
            ok: true,
          });
        }
      });
      expect(await holders(address)).toStrictEqual([w.alpha]);
    },
    60_000,
  );

  it.each(['before', 'during'])(
    "an accept in alpha beside bravo's expiry worker ending a lapsed invitation to the same address, the worker %s the accept, seats alpha",
    async (when) => {
      const address = addressFor('attack-expiry');
      const alpha = await preRule(w.alpha, address);
      const bravo = await preRule(w.bravo, address);
      await w.db.admin.execute(
        `update invitations set expires_at = clock_timestamp() - interval '1 second' where id = $1`,
        [bravo.id],
      );
      await onTwo(async (a, b) => {
        if (when === 'before') {
          expect(await within(expireInvitations(b, w.bravo), 'expiry')).toContain(bravo.id);
          expect(await within(acceptInvitation(a, alpha.token), 'accept')).toStrictEqual({
            ok: true,
          });
        } else {
          // The worker has expired bravo's row and waits, uncommitted, on bravo's worker key.
          const worker = await keyHeld(w.bravo, `worker-actor:${w.bravo}`);
          try {
            const expiring = expireInvitations(b, w.bravo);
            await until('advisory', 1, "bravo's expiry waits on its worker key");
            expect(await within(acceptInvitation(a, alpha.token), 'accept')).toStrictEqual({
              ok: true,
            });
            await worker.release();
            expect(await within(expiring, 'expiry')).toContain(bravo.id);
          } finally {
            await worker.release();
          }
        }
      });
      expect(await holders(address)).toStrictEqual([w.alpha]);
    },
    60_000,
  );

  it.each(['alpha', 'bravo'])(
    'creates of one address written in different case and spacing in two businesses, %s holding the address first, contend on one lock and leave one pending invitation',
    async (leader) => {
      const [inAlpha, inBravo] = [await inviterIn(w.alpha), await inviterIn(w.bravo)];
      const address = addressFor('attack-case');
      const variants = {
        [w.alpha]: `  ${address.toUpperCase()}\t`,
        [w.bravo]: ` ${address.replace(/^./u, (ch) => ch.toUpperCase())} `,
      };
      const first = leader === 'alpha' ? w.alpha : w.bravo;
      const second = first === w.alpha ? w.bravo : w.alpha;
      const who = (business: string): Member => (business === w.alpha ? inAlpha : inBravo);
      await onTwo(async (a, b) => {
        const limiter = await limiterOf(first, address);
        try {
          const leading = creating(a, first, who(first), variants[first] ?? '');
          await until('advisory', 1, `${name(first)}'s create holds the address`);
          const following = creating(b, second, who(second), variants[second] ?? '');
          await until('advisory', 2, `${name(second)}'s create waits on the same address lock`);
          await limiter.release();
          const answers = await within(Promise.all([leading, following]), 'two creates');
          expect(answers.map((answer) => codeOf(answer))).toStrictEqual([
            'applied',
            'LOGIN_HELD_ELSEWHERE',
          ]);
        } finally {
          await limiter.release();
        }
      });
      expect(await holders(address)).toStrictEqual([first]);
    },
    60_000,
  );

  it('an accept holding its address beside a create in bravo of the same address in other case and spacing makes the create wait and refuses it', async () => {
    const sent = await invited();
    const creator = await inviterIn(w.bravo);
    await onTwo(async (a, b) => {
      const row = await rowOf(w.alpha, sent.id);
      try {
        const accepting = acceptInvitation(a, sent.token);
        await until('row', 1, 'the accept holds the address');
        const create = creating(b, w.bravo, creator, `\t ${sent.address.toUpperCase()}  `);
        await until('advisory', 1, 'the create waits on the same address lock');
        await row.release();
        const [accepted, created] = await within(Promise.all([accepting, create]), 'case');
        expect(accepted).toStrictEqual({ ok: true });
        expect(codeOf(created)).toBe('LOGIN_HELD_ELSEWHERE');
      } finally {
        await row.release();
      }
    });
    expect(await holders(sent.address)).toStrictEqual([w.alpha]);
  }, 60_000);

  it('creates, resends and both expiry workers across two businesses and two addresses, started together, all end inside the bound and leave each address held by one business', async () => {
    const [inAlpha, inBravo] = [await inviterIn(w.alpha), await inviterIn(w.bravo)];
    for (let round = 0; round < 3; round += 1) {
      const [x, y] = [addressFor('attack-limit-x'), addressFor('attack-limit-y')];
      // In alpha: a lapsed invitation to x (the create's expiry and the worker's), a live one to y.
      const lapsed = await creating(w.db.app, w.alpha, inAlpha, x);
      const live = await creating(w.db.app, w.alpha, inAlpha, y);
      const [lapsedId, liveId] = [lapsed, live].map((made) =>
        String((made as { recordId?: unknown }).recordId),
      );
      await w.db.admin.execute(
        `update invitations set expires_at = clock_timestamp() - interval '1 second' where id = $1`,
        [lapsedId],
      );
      const dbs = Array.from({ length: 6 }, () => connect(w.db.appUrl));
      const [d0, d1, d2, d3, d4, d5] = dbs as [
        Database,
        Database,
        Database,
        Database,
        Database,
        Database,
      ];
      const access = [
        await keyHeld(w.alpha, `access:${w.alpha}`),
        await keyHeld(w.bravo, `access:${w.bravo}`),
      ];
      try {
        const work = Promise.allSettled([
          creating(d0, w.alpha, inAlpha, x),
          act(d1, w.alpha, inAlpha, 'invitation.resend', { invitationId: liveId }),
          creating(d2, w.bravo, inBravo, y),
          creating(d3, w.bravo, inBravo, x),
          expireInvitations(d4, w.alpha),
          expireInvitations(d5, w.bravo),
        ]);
        await until('advisory', 4, 'the four commands wait on the access locks');
        for (const held of access) await held.release();
        const settled = await within(work, `round ${String(round)}`, 30_000);
        const said = settled.map((outcome) =>
          outcome.status === 'fulfilled'
            ? Array.isArray(outcome.value)
              ? 'expired'
              : codeOf(outcome.value as CommandResult)
            : `threw ${String((outcome.reason as { code?: unknown }).code ?? outcome.reason)}`,
        );
        const [alphaX, resent, bravoY, bravoX, ...workers] = said;
        // One of the two creates of x wins its address; y stays alpha's, its resend extends it.
        expect([alphaX, bravoX].toSorted(), `round ${String(round)}`).toStrictEqual([
          'LOGIN_HELD_ELSEWHERE',
          'applied',
        ]);
        expect([resent, bravoY], `round ${String(round)}`).toStrictEqual([
          'applied',
          'LOGIN_HELD_ELSEWHERE',
        ]);
        expect(workers, `round ${String(round)}`).toStrictEqual(['expired', 'expired']);
      } finally {
        for (const held of access) await held.release();
        await Promise.all(dbs.map(async (db) => await db.close()));
      }
      expect(await holders(x)).toHaveLength(1);
      expect(await holders(y)).toStrictEqual([w.alpha]);
      const pending = await one<{ n: number }>(
        `select count(*)::int as n from invitations where address = $1 and state = 'pending'`,
        [x],
      );
      expect(pending.n).toBe(1);
    }
  }, 180_000);
});
