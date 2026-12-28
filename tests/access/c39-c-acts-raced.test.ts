// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C acts raced: two revokes end a client's login once, a resend and a revoke either first leave no live link, a revoke whose caller's key lapses while it waits is refused, and archive, unlink or a corrected card kill the link
/* eslint-disable max-lines-per-function -- each schedule keeps its interleaving in one place */
//
// A client's login's own acts raced against each other and against the
// client's card, on separate connections where the order matters: two revokes
// at once end it once; a resend and a revoke, either first, leave no live link;
// a revoke whose caller's key lapses while it waits is refused; and a link is
// dead once its client is archived, its contact unlinked, or the contact's
// card corrected to another address.

import { describe, expect, it } from 'vitest';
import {
  addressFor,
  as,
  c,
  codeOf,
  enrol,
  grantsOf,
  invitedLogin,
  noDatabase,
  placed,
  send,
  shareAt,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { enrol as enrolMember, grantTo } from '../commands/fixture.ts';
import { act, clientRow, liveAt, twoConnections, until, within } from './c39-c-race-world.ts';
import { one } from './enrolment-accept-world.ts';

useClientLoginWorld();

/** `record:write` at the client for the administrator, who edits its contacts here. */
async function editsContacts(clientId: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, c.admin, 'write', { kind: 'party', id: clientId }, false, 'record');
  });
}

/** The contact's card corrected to `address`, as a teammate edits it. */
async function correctCard(clientId: string, personId: string, address: string): Promise<void> {
  await editsContacts(clientId);
  const { revision } = await one<{ revision: number }>(
    'select revision from records where id = $1',
    [personId],
  );
  const edited = await as(c.admin, 'record.update', {
    recordId: personId,
    clientRecordId: clientId,
    expectedRevision: Number(revision),
    fields: { email: address },
  });
  expect(codeOf(edited)).toBe('applied');
}

describe.skipIf(noDatabase)("a client's login's acts raced", () => {
  it('two revokes at once: one ends the login, the other finds nothing live', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const first = act(a, at.business, c.admin, 'client_login.revoke', { clientId: at.clientId });
      await until('row', 1, 'the first revoke waits on the client row');
      const second = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('advisory', 1, 'the second revoke waits on the access lock');
      await row.release();
      const codes = [codeOf(await within(first, 'first')), codeOf(await within(second, 'second'))];
      expect(codes).toStrictEqual(['applied', 'TRANSITION_NOT_PERMITTED']);
    });
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 0, logins: 1 });
    expect(
      await one('select count(*)::int as n from access_endings where person_id = $1', [
        at.personId,
      ]),
    ).toStrictEqual({ n: 1 });
  });

  it('resend against revoke, the revoke first: nothing pending to send again', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const revoking = act(a, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('row', 1, 'the revoke waits on the client row');
      const resending = act(b, at.business, c.admin, 'client_login.resend', {
        clientId: at.clientId,
      });
      await until('advisory', 1, 'the resend waits on the access lock');
      await row.release();
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
      expect(codeOf(await within(resending, 'resend'))).toBe('TRANSITION_NOT_PERMITTED');
    });
    expect(await send(invitationId)).toMatchObject({ ok: false });
    expect((await enrol(token)).status).toBe(401);
  });

  it('resend against revoke, the resend first: its new link is never mailed and never seats', async () => {
    const at = await placed();
    const { invitationId, token } = await invitedLogin(at);
    await twoConnections(async (a, b) => {
      const row = await clientRow(at);
      const resending = act(a, at.business, c.admin, 'client_login.resend', {
        clientId: at.clientId,
      });
      await until('row', 1, 'the resend waits on the client row');
      const revoking = act(b, at.business, c.admin, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('advisory', 1, 'the revoke waits on the access lock');
      await row.release();
      expect(codeOf(await within(resending, 'resend'))).toBe('applied');
      expect(codeOf(await within(revoking, 'revoke'))).toBe('applied');
    });
    expect(await send(invitationId)).toStrictEqual({ ok: false, code: 'INVITATION_NOT_PENDING' });
    expect((await enrol(token)).status).toBe(401);
    expect(await liveAt(at.clientId)).toStrictEqual({ live: 0, logins: 0 });
  });

  it("a revoke whose caller's key lapses while it waits is refused, and the login stands", async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    expect((await enrol(token)).status).toBe(200);
    const sharer = await enrolMember(w.db.app, w.alpha, 'Lee Client Lead');
    await shareAt(sharer, at.clientId);
    await twoConnections(async (a) => {
      const row = await clientRow(at);
      const revoking = act(a, at.business, sharer, 'client_login.revoke', {
        clientId: at.clientId,
      });
      await until('row', 1, 'the revoke waits on the client row');
      await w.db.admin.execute(
        `update grants set expires_at = now() where subject_id = $1 and collection = 'access'`,
        [sharer.personId],
      );
      await row.release();
      expect(codeOf(await within(revoking, 'revoke'))).toBe('SCOPE_NOT_GRANTED');
    });
    expect(await grantsOf(at.personId)).toHaveLength(2);
  });

  it('a link is dead once its client is archived', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    await w.db.admin.execute(
      'update clients set archived_at = now(), archived_by_actor_id = $2 where id = $1',
      [at.clientId, c.admin.actorId],
    );
    expect((await enrol(token)).status).toBe(401);
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });

  it('a link is dead once its contact is unlinked from the client', async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    await editsContacts(at.clientId);
    expect(
      codeOf(
        await as(c.admin, 'record.unlink', {
          recordId: at.clientId,
          contactRecordId: at.personId,
        }),
      ),
    ).toBe('applied');
    expect((await enrol(token)).status).toBe(401);
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });

  it("a corrected card ends the old address's link: no accept, no resend", async () => {
    const at = await placed();
    const { token } = await invitedLogin(at);
    await correctCard(at.clientId, at.personId, addressFor('corrected'));
    expect(codeOf(await as(c.admin, 'client_login.resend', { clientId: at.clientId }))).toBe(
      'TRANSITION_NOT_PERMITTED',
    );
    expect((await enrol(token)).status).toBe(401);
    expect(await grantsOf(at.personId)).toStrictEqual([]);
  });
});
