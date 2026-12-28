// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Forced schedules for letting an ended client login's address go: a make in flight or lost is let go only after its late user is banned, an ending reopened mid-release keeps the mapping, a same-address re-invite is refused until the mapping is off, and one link accepted twice seats one login made once
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// Forced schedules between letting an ended client login's address go and the
// make of that login at the provider. The release leaves a banned provider
// user under the old login's id at a reserved address: it re-keys the user
// when there is one, and makes one when the provider names it gone. GoTrue
// keeps one user per id, so a make of the old id still on its way can never
// take the address afterwards, whether its claim lapsed, its row was
// cancelled, or its answer comes late or never. The mapping is switched off
// only after that, in a statement that reads again that the ending is settled.
// Every name and address is made up.

import { describe, expect, it } from 'vitest';
import {
  releaseEndedAddresses,
  settleLoginProvisions,
  type LoginProvider,
} from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import {
  c,
  codeOf,
  inviteLogin,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { latch } from './enrolment-accept-world.ts';
import { acceptedAt, revoked } from './c39-c-reinvite-world.ts';
import { within } from './c39-c-race-world.ts';
import {
  endedAndSettled,
  endingOf,
  holderOf,
  makingAt,
  mappingOf,
  pass,
  provider,
  provisionOf,
  released,
  releasingAt,
  settleEndings,
  useProviderStandIn,
} from './client-login-address-release-world.ts';

useClientLoginWorld();
useProviderStandIn();

/** The make of one provision, through `logins`, as the endings loop's settle sends it. */
const making = async (business: string, logins: LoginProvider, id: string) =>
  await settleLoginProvisions(w.db.app, business as BusinessId, logins, { only: [id] });

describe.skipIf(noDatabase)(
  "letting an ended client login's address go, raced with its make",
  () => {
    it('a make paused before it is sent, its claim lapsed and cancelled, can never take the address after the release', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const old = await provisionOf(first.invitationId);
      const [gate, asked] = [latch(), latch()];
      const late = making(at.business, makingAt(gate.opened, asked.open), old.id);
      await within(asked.opened, 'the old make claimed');
      expect(await revoked(at)).toBe('applied');
      // No user yet: the ban finds it gone, and the ending settles.
      await settleEndings(at);
      // The claim lapses: the row is cancelled and its ending owed again, so nothing is let go.
      await pass();
      expect((await provisionOf(first.invitationId)).state).toBe('cancelled');
      expect(await mappingOf(old.login_id)).toEqual({ active: true });
      // Banned again on a gone user, then let go: a banned user made under the old id.
      await pass();
      expect(await endingOf(old.login_id)).toEqual({ settled: true });
      expect(await mappingOf(old.login_id)).toEqual({ active: false });
      expect(holderOf(released(old.subject))).toEqual({ id: old.subject, banned: true });

      const second = await acceptedAt(at);
      const replacement = await provisionOf(second.invitationId);
      // The old make is sent now: one user per id, so it fails and changes nothing.
      gate.open();
      expect(await within(late, 'the old make')).toMatchObject({ settled: 0, faults: 1 });
      expect(holderOf(at.address)).toEqual({ banned: false });
      await pass();
      expect(await provisionOf(second.invitationId)).toMatchObject({ state: 'done' });
      expect(holderOf(at.address)).toEqual({ id: replacement.subject, banned: false });
      expect(holderOf(released(old.subject))).toEqual({ id: old.subject, banned: true });
      expect(await mappingOf(replacement.login_id)).toEqual({ active: true });
      expect(await mappingOf(old.login_id)).toEqual({ active: false });
      expect(await provisionOf(first.invitationId)).toMatchObject({ state: 'cancelled' });
    });

    it('a make sent before the revoke whose answer was lost is let go only after its user is banned and moved', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const old = await provisionOf(first.invitationId);
      const opened = latch();
      opened.open();
      await making(
        at.business,
        makingAt(opened.opened, () => {}, { lost: true }),
        old.id,
      );
      expect(holderOf(at.address)).toEqual({ id: old.subject, banned: false });
      expect(await revoked(at)).toBe('applied');
      await settleEndings(at);
      expect(holderOf(at.address)).toEqual({ id: old.subject, banned: true });
      await pass();
      await pass();
      expect(await provisionOf(first.invitationId)).toMatchObject({ state: 'cancelled' });
      expect(holderOf(at.address)).toEqual({ banned: false });
      expect(holderOf(released(old.subject))).toEqual({ id: old.subject, banned: true });
      expect(await mappingOf(old.login_id)).toEqual({ active: false });
    });

    it('a made answer arriving after the release reopens the ending, which is banned again, and the address stays let go', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const old = await provisionOf(first.invitationId);
      const [gate, asked] = [latch(), latch()];
      const late = making(
        at.business,
        makingAt(gate.opened, asked.open, { sent: 'before' }),
        old.id,
      );
      await within(asked.opened, 'the old make sent');
      expect(await revoked(at)).toBe('applied');
      await settleEndings(at);
      await pass();
      await pass();
      expect(await mappingOf(old.login_id)).toEqual({ active: false });
      expect(holderOf(released(old.subject))).toEqual({ id: old.subject, banned: true });
      gate.open();
      await within(late, 'the late answer');
      expect(await endingOf(old.login_id)).toEqual({ settled: false });
      await pass();
      expect(await endingOf(old.login_id)).toEqual({ settled: true });
      expect(holderOf(released(old.subject))).toEqual({ id: old.subject, banned: true });
      expect(holderOf(at.address)).toEqual({ banned: false });
      expect(await mappingOf(old.login_id)).toEqual({ active: false });
      expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
    });

    it('a make never tried is cancelled, and the release leaves a banned user under its id', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const old = await provisionOf(first.invitationId);
      expect(await revoked(at)).toBe('applied');
      await pass();
      expect(await provisionOf(first.invitationId)).toMatchObject({ state: 'cancelled' });
      expect(await mappingOf(old.login_id)).toEqual({ active: false });
      expect(holderOf(released(old.subject))).toEqual({ id: old.subject, banned: true });
      expect(holderOf(at.address)).toEqual({ banned: false });
    });

    it('an ending reopened while the provider lets its address go keeps the mapping until a later pass', async () => {
      const at = await placed();
      const first = await endedAndSettled(at);
      const [gate, asked] = [latch(), latch()];
      const releasing = releaseEndedAddresses(
        w.db.app,
        at.business as BusinessId,
        releasingAt(gate.opened, asked.open),
      );
      await within(asked.opened, 'the release asked');
      await w.db.admin.execute(
        `update access_endings set sessions_ended_at = null, login_deactivated_at = null
        where login_id = $1`,
        [first.login_id],
      );
      gate.open();
      await within(releasing, 'the release');
      expect(await mappingOf(first.login_id)).toEqual({ active: true });
      expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
      await pass();
      expect(await mappingOf(first.login_id)).toEqual({ active: false });
    });

    it('a release the provider did whose answer was lost is done on the next pass', async () => {
      const at = await placed();
      const first = await endedAndSettled(at);
      const opened = latch();
      opened.open();
      const lost = await pass(releasingAt(opened.opened, () => {}, { lost: true }));
      expect(lost.faults).toBeGreaterThan(0);
      expect(holderOf(released(first.subject))).toEqual({ id: first.subject, banned: true });
      expect(await mappingOf(first.login_id)).toEqual({ active: true });
      expect(await pass()).toMatchObject({ faults: 0 });
      expect(await mappingOf(first.login_id)).toEqual({ active: false });
    });

    it('two releases at once both end with the one banned user and the mapping off', async () => {
      const at = await placed();
      const first = await endedAndSettled(at);
      const reports = await within(
        Promise.all([
          releaseEndedAddresses(w.db.app, at.business as BusinessId, provider().provider),
          releaseEndedAddresses(w.db.app, at.business as BusinessId, provider().provider),
        ]),
        'two releases',
      );
      expect(reports.map((report) => report.faults)).toStrictEqual([0, 0]);
      expect(await mappingOf(first.login_id)).toEqual({ active: false });
      expect(holderOf(released(first.subject))).toEqual({ id: first.subject, banned: true });
    });

    it('a provider without the release call lets nothing go and counts a fault', async () => {
      const at = await placed();
      const first = await endedAndSettled(at);
      const { releaseAddress: _dropped, ...without } = provider().provider;
      const report = await releaseEndedAddresses(w.db.app, at.business as BusinessId, without);
      expect(report).toMatchObject({ settled: 0, faults: 1 });
      expect(await mappingOf(first.login_id)).toEqual({ active: true });
      expect(holderOf(at.address)).toEqual({ id: first.subject, banned: true });
    });

    it('a provider whose release call throws lets nothing go and counts a fault', async () => {
      const at = await placed();
      const first = await endedAndSettled(at);
      const throwing: LoginProvider = {
        ...provider().provider,
        releaseAddress: async () => await Promise.reject(new Error('the provider fell over')),
      };
      const report = await releaseEndedAddresses(w.db.app, at.business as BusinessId, throwing);
      expect(report).toMatchObject({ attempted: 1, settled: 0, owed: 1, faults: 1 });
      expect(await mappingOf(first.login_id)).toEqual({ active: true });
      expect(holderOf(at.address)).toEqual({ id: first.subject, banned: true });
    });

    it('an ending whose provider steps were skipped as shared is never let go', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      await pass();
      const made = await provisionOf(first.invitationId);
      expect(await revoked(at)).toBe('applied');
      await settleEndings(at, async () => await Promise.resolve(true));
      await pass();
      expect(await mappingOf(made.login_id)).toEqual({ active: true });
      expect(holderOf(at.address)).toEqual({ id: made.subject, banned: false });
    });
  },
);
