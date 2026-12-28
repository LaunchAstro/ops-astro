// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 proof 19: through the real command route, an address another business holds as a pending invitation, a teammate login or a client login refuses invitation.create and a resend with one byte-identical LOGIN_HELD_ELSEWHERE, writing nothing; a free, expired or released address is invited
/* eslint-disable max-lines-per-function -- each case keeps its holders and controls in one place */
//
// #1999 D3, one email one login, where an invitation is made: through the
// real command route, an address another business holds, as a live pending
// invitation or as the confirmed address of a person with a working login
// (teammate or client alike), is refused `LOGIN_HELD_ELSEWHERE` and nothing
// is written; the answer is byte for byte the same whatever the holder's
// kind, and names no business. A resend of an invitation whose address
// another business has come to hold is refused and extends nothing. An
// expired invitation, a login whose mapping is off, and an address no one
// holds are no hold; another case or spaces are the same address. A
// malformed address is still `FIELD_VALUE_INVALID`, judged from the caller's
// own input. Held-elsewhere refusals count toward the person's hourly
// invitation limit: each, and its replay, answers the same 409, and past the
// limit the next create answers `RATE_LIMITED` naming the account.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../acceptance/role-case-harness.ts';
import { enrolCaller, type Caller } from '../acceptance/cast.ts';
import { serverUrl } from '../acceptance/world.ts';
import { INVITATION_LIMITS } from '../../packages/core-commands/src/commands/invitations.ts';
import { HELD_ELSEWHERE, holdIn, release, type HoldKind } from './held-elsewhere-world.ts';

let harness: Harness;
let inviter: Caller;
let bravoActor: string;

const address = (name: string): string => `${name}-${randomUUID().slice(0, 8)}@example.test`;

const create = async (email: string) =>
  await harness.asPerson(
    'invitation.create',
    { name: 'Ivy Invitee', email, role: 'member' },
    'alpha',
    inviter,
  );

/** How many invitations and people alpha holds, to show a refusal wrote neither. */
const alphaRows = async (): Promise<{ invitations: number; people: number }> => {
  const [row] = await harness.world.db.admin.execute<{ invitations: number; people: number }>(
    `select (select count(*)::int from public.invitations where business_id = $1) as invitations,
            (select count(*)::int from public.people where business_id = $1) as people`,
    [harness.world.alpha],
  );
  return row ?? { invitations: -1, people: -1 };
};

const held = (email: string, kind: HoldKind) =>
  holdIn(harness.world.db.app, harness.world.bravo, email, kind, bravoActor);

beforeAll(async () => {
  if (serverUrl === undefined) return;
  harness = await createHarness('oneloginroute');
  inviter = await enrolCaller(harness.world.db, harness.world.alpha, 'alpha', 'inviter', {
    membership: true,
    actions: ['share'],
    collections: ['access'],
  });
  bravoActor = String(harness.world.bea.actorId);
}, 120_000);

afterAll(async () => {
  if (serverUrl === undefined) return;
  await harness?.close();
});

describe.skipIf(serverUrl === undefined)(
  'one email, one login, where an invitation is made',
  () => {
    it('invitation.create refuses an address that is pending, or confirmed on a person with an active login, in another business, naming LOGIN_HELD_ELSEWHERE; the same address with no account elsewhere is invited', async () => {
      for (const kind of ['pending', 'teammate', 'client'] as const) {
        const email = address(kind);
        // oxlint-disable-next-line no-await-in-loop -- one holder at a time, each its own address
        const hold = await held(email, kind);
        // oxlint-disable-next-line no-await-in-loop
        const before = await alphaRows();
        // oxlint-disable-next-line no-await-in-loop
        const refused = await create(email);
        expect(refused.status, kind).toBe(409);
        expect(refused.body, kind).toStrictEqual(HELD_ELSEWHERE);
        // oxlint-disable-next-line no-await-in-loop
        expect(await alphaRows(), kind).toStrictEqual(before);
        // Another case and spaces are the same address.
        // oxlint-disable-next-line no-await-in-loop
        const shouted = await create(`  ${email.toUpperCase()} `);
        expect(shouted.body, kind).toStrictEqual(HELD_ELSEWHERE);
        // The hold ended (the invitation revoked, the login's mapping off): invited.
        // oxlint-disable-next-line no-await-in-loop
        await release(harness.world.db.app, hold);
        // oxlint-disable-next-line no-await-in-loop
        expect((await create(email)).code, kind).toBe('ok');
      }
      // Control, green before the rule: an address no business holds is invited.
      expect((await create(address('free'))).code).toBe('ok');
      // An expired invitation elsewhere holds nothing.
      const lapsed = address('lapsed');
      const old = await held(lapsed, 'pending');
      await harness.world.db.admin.execute(
        `update public.invitations set expires_at = now() - interval '1 minute' where id = $1`,
        [old.invitationId],
      );
      expect((await create(lapsed)).code).toBe('ok');
    });

    it('the held-elsewhere refusal is the same whether the other business holds the address as a pending invitation, a teammate login or a client login', async () => {
      const answers = [];
      for (const kind of ['pending', 'teammate', 'client'] as const) {
        const email = address('same');
        // oxlint-disable-next-line no-await-in-loop -- one holder at a time
        await held(email, kind);
        // oxlint-disable-next-line no-await-in-loop
        answers.push(await create(email));
      }
      expect(answers.map((answer) => answer.code)).toStrictEqual([
        HELD_ELSEWHERE.code,
        HELD_ELSEWHERE.code,
        HELD_ELSEWHERE.code,
      ]);
      expect(new Set(answers.map((answer) => `${String(answer.status)} ${answer.text}`)).size).toBe(
        1,
      );
      const text = answers[0]?.text ?? '';
      for (const word of [
        harness.world.bravo,
        'bravo',
        'pending',
        'teammate',
        'client',
        'invitation',
      ])
        expect(text.toLowerCase()).not.toContain(word);
    });

    it('a malformed address is refused FIELD_VALUE_INVALID from the caller own input, before any other business is asked', async () => {
      const refused = await create('not an address');
      expect(refused.status).toBe(422);
      expect(refused.code).toBe('FIELD_VALUE_INVALID');
      expect(refused.body['names']).toStrictEqual(['email']);
    });

    it('resending an invitation whose address another business has come to hold is refused and extends nothing', async () => {
      const email = address('resend');
      const made = await create(email);
      expect(made.code).toBe('ok');
      const invitationId = String(made.body['recordId']);
      const hold = await held(email, 'teammate');
      const lifetime = async () =>
        await harness.world.db.admin.execute<{ expires_at: Date; revision: number }>(
          'select expires_at, revision from public.invitations where id = $1',
          [invitationId],
        );
      const before = await lifetime();
      const resend = async () =>
        await harness.asPerson('invitation.resend', { invitationId }, 'alpha', inviter);
      const refused = await resend();
      expect(refused.status).toBe(409);
      expect(refused.body).toStrictEqual(HELD_ELSEWHERE);
      expect(await lifetime()).toStrictEqual(before);
      // The hold ended: the resend goes ahead.
      await release(harness.world.db.app, hold);
      expect((await resend()).code).toBe('ok');
    });

    it('held-elsewhere refusals over HTTP count toward the person hourly limit: each and its replay answer the same 409, and the create past the limit answers RATE_LIMITED naming account', async () => {
      const prober = await enrolCaller(harness.world.db, harness.world.alpha, 'alpha', 'prober', {
        membership: true,
        actions: ['share'],
        collections: ['access'],
      });
      const asProber = async (email: string, operationId: string = randomUUID()) =>
        await harness.asPerson(
          'invitation.create',
          { name: 'Ivy Invitee', email, role: 'member', operationId },
          'alpha',
          prober,
        );
      const kinds = ['pending', 'teammate', 'client'] as const;
      for (let n = 0; n < INVITATION_LIMITS.perAccountPerHour; n += 1) {
        const email = address('probe');
        // oxlint-disable-next-line no-await-in-loop -- one probe at a time, in order
        await held(email, kinds[n % kinds.length] ?? 'pending');
        const operationId = randomUUID();
        // oxlint-disable-next-line no-await-in-loop
        const refused = await asProber(email, operationId);
        expect(refused.status, String(n)).toBe(409);
        expect(refused.body, String(n)).toStrictEqual(HELD_ELSEWHERE);
        if (n === 0) {
          // oxlint-disable-next-line no-await-in-loop
          const replay = await asProber(email, operationId);
          expect(replay.status).toBe(409);
          expect(replay.text).toBe(refused.text);
        }
      }
      const over = await asProber(address('free'));
      expect(over.status).toBe(409);
      expect(over.body).toStrictEqual({
        refused: true,
        code: 'RATE_LIMITED',
        names: ['account'],
        fixes: ['Too many invitations for this account this hour.'],
      });
    });
  },
);
