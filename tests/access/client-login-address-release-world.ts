// SPDX-License-Identifier: AGPL-3.0-only
//
// The address-release cases' tools: the provider stand-in on loopback with the
// real adapter pointed at it, the endings loop's whole pass against it, a
// client login accepted, made, revoked and its ending settled, the rows each
// case asserts (provision, mapping, ending), and providers that pause a make
// or a release at a gate. Every name and address is made up.

import { afterAll, beforeAll, expect } from 'vitest';
import { retryOwedSteps, type PassCount } from '../../apps/endings/pass.ts';
import {
  settleAccessEndings,
  type LoginProvider,
  type ProviderAnswer,
  type SettleReport,
} from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { w, type Placed } from './c39-c-world.ts';
import { one } from './enrolment-accept-world.ts';
import { acceptedAt, revoked } from './c39-c-reinvite-world.ts';
import { startUsersStandIn, type StandInUsers } from './provider-users-standin.ts';

export const standIn: { users: StandInUsers | undefined } = { users: undefined };

/** The stand-in, started for the file and closed after it. */
export function useProviderStandIn(): void {
  beforeAll(async () => {
    standIn.users = await startUsersStandIn();
  });
  afterAll(async () => {
    await standIn.users?.close();
  });
}

export const provider = (): StandInUsers => {
  if (standIn.users === undefined) throw new Error('the stand-in is not started');
  return standIn.users;
};

/** The reserved address an ended login's provider user is moved to. */
export const released = (subject: string): string => `${subject}@released.invalid`;

/** The endings loop's whole pass, against the stand-in (or `logins`), claims lapsing at once. */
export const pass = async (logins: LoginProvider = provider().provider): Promise<PassCount> =>
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);

const notShared = async (): Promise<boolean> => await Promise.resolve(false);

/** One settle of the business's owed endings against the stand-in. */
export const settleEndings = async (
  at: Pick<Placed, 'business'>,
  shared: (subject: string) => Promise<boolean> = notShared,
): Promise<SettleReport> =>
  await settleAccessEndings(w.db.app, at.business as BusinessId, provider().provider, {
    sharedElsewhere: shared,
  });

export interface Provision extends Record<string, unknown> {
  readonly id: string;
  readonly login_id: string;
  readonly subject: string;
  readonly state: string;
}

/** The provision an invitation's accept wrote, its login and subject. */
export const provisionOf = async (invitationId: string): Promise<Provision> =>
  await one<Provision>(
    `select p.id, p.login_id, l.subject, p.state from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
      where p.invitation_id = $1`,
    [invitationId],
  );

export const mappingOf = async (loginId: string): Promise<{ active: boolean }> =>
  await one<{ active: boolean }>('select active from person_logins where login_id = $1', [loginId]);

/** Whether every ending of the login has both provider steps stamped. */
export const endingOf = async (loginId: string): Promise<{ settled: boolean }> =>
  await one<{ settled: boolean }>(
    `select bool_and(sessions_ended_at is not null and login_deactivated_at is not null) as settled
       from access_endings where login_id = $1`,
    [loginId],
  );

/** Who the stand-in says holds `address`, and whether that user is banned. */
export function holderOf(address: string): { readonly id?: string; readonly banned: boolean } {
  const id = provider().users.get(address.toLowerCase());
  return id === undefined ? { banned: false } : { id, banned: provider().banned.has(id) };
}

/** Accepted, made at the provider, revoked and its ending settled. */
export async function endedAndSettled(
  at: Placed,
): Promise<Provision & Awaited<ReturnType<typeof acceptedAt>>> {
  const first = await acceptedAt(at);
  await pass();
  const made = await provisionOf(first.invitationId);
  expect(made.state).toBe('done');
  expect(await revoked(at)).toBe('applied');
  await settleEndings(at);
  expect(await endingOf(made.login_id)).toEqual({ settled: true });
  return { ...first, ...made };
}

/**
 * The stand-in whose make is paused at `gate`: before it is sent (`sent: 'after'`, the default),
 * or after the provider made it with its answer still to come (`sent: 'before'`). A lost answer
 * is a fault whatever the provider did.
 */
export function makingAt(
  gate: Promise<void>,
  asked: () => void,
  options: { readonly sent?: 'before' | 'after'; readonly lost?: boolean } = {},
): LoginProvider {
  const users = provider().provider;
  return {
    ...users,
    createUser: async (subject, email): Promise<ProviderAnswer<'made' | 'taken'>> => {
      let answer: ProviderAnswer<'made' | 'taken'> | undefined;
      if (options.sent === 'before') answer = await users.createUser?.(subject, email);
      asked();
      await gate;
      if (options.sent !== 'before') answer = await users.createUser?.(subject, email);
      if (options.lost === true) return { ok: false, fault: 'unreachable' };
      return answer ?? { ok: false, fault: 'unreachable' };
    },
  };
}

/** The stand-in whose release is sent, then paused at `gate` before its answer comes back. */
export function releasingAt(
  gate: Promise<void>,
  asked: () => void,
  options: { readonly lost?: boolean } = {},
): LoginProvider {
  const users = provider().provider;
  return {
    ...users,
    releaseAddress: async (subject): Promise<ProviderAnswer<void>> => {
      const answer = await users.releaseAddress?.(subject);
      asked();
      await gate;
      if (options.lost === true) return { ok: false, fault: 'unreachable' };
      return answer ?? { ok: false, fault: 'unreachable' };
    },
  };
}
