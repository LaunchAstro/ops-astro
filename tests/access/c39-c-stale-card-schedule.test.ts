// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C stale card read at invite: a card corrected between the invite's unlocked read and its read under the client's and contact's locks refuses the invite, which writes nothing
/* eslint-disable max-lines-per-function -- the schedule keeps its interleaving in one place */
//
// A client's login invited while a teammate corrects the contact's card, each
// on a connection of its own: the invite reads the card's address unlocked to
// take that address's lock, then reads it again under the client's and the
// contact's locks. A correction committed between the two reads is refused on
// the contact, never invited to the old address, and leaves no invitation,
// link or send behind; the attempt's own refusal is kept, as every refused
// command's is. Each pause is read from the database before it is let go.
// Every name and address is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { grantTo } from '../commands/fixture.ts';
import {
  addressFor,
  c,
  codeOf,
  inviteLogin,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { act, holding, liveAt, twoConnections, within } from './c39-c-race-world.ts';
import { holderRunning, holdsAddress, rowHolder, waitingOn } from './c39-c-pause-world.ts';
import { one } from './enrolment-accept-world.ts';

useClientLoginWorld();

/** The audit chain's key for a business, as its trigger takes it. */
const CHAIN = 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))';

/** The invite's lock on its client's row, after the address's (`client-login-rows.ts`). */
const INVITE_CLIENT_LOCK = 'select archived_at is not null as archived from public.clients';

/** `record:write` at the client for the administrator, who edits its contacts here. */
async function editsContacts(clientId: string): Promise<void> {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, c.admin, 'write', { kind: 'party', id: clientId }, false, 'record');
  });
}

/** What an invite and its send would leave: invitations, their links, delivery attempts. */
async function invitationsAt(
  clientId: string,
  addresses: readonly string[],
): Promise<Record<string, unknown>> {
  return await one(
    `select (select count(*)::int from invitations where client_id = $1) as at_client,
            (select count(*)::int from invitations where address = any ($2::text[])) as to_either,
            (select count(*)::int from enrolment_tokens) as links,
            (select count(*)::int from invitation_delivery_attempts) as attempts`,
    [clientId, addresses],
  );
}

/** The invite's audit events for this operation: its outcome and refusal code. */
async function audited(operationId: string): Promise<readonly Record<string, unknown>[]> {
  const rows = await w.db.admin.execute<Record<string, unknown>>(
    `select command, outcome, refusal_code from audit_events
      where operation_id = $1 order by seq`,
    [operationId],
  );
  return rows.map((row) => Object.fromEntries(Object.entries(row)));
}

describe.skipIf(noDatabase)(
  "a client's login invited while the contact's card is corrected",
  () => {
    it("a card corrected between the invite's two reads refuses the invite, which invites no one", async () => {
      const at = await placed();
      await editsContacts(at.clientId);
      const corrected = addressFor('corrected');
      const { revision } = await one<{ revision: number }>(
        'select revision from records where id = $1',
        [at.personId],
      );
      const before = await invitationsAt(at.clientId, [at.address, corrected]);
      const mails = w.provider.outbox.length;
      const operationId = randomUUID();
      await twoConnections(async (a, b) => {
        const chain = await holding(w.alpha, CHAIN, [w.alpha]);
        try {
          const holder = await holderRunning(CHAIN, 'the audit chain is held');
          const correcting = act(a, w.alpha, c.admin, 'record.update', {
            recordId: at.personId,
            clientRecordId: at.clientId,
            expectedRevision: Number(revision),
            fields: { email: corrected },
          });
          const edit = await waitingOn(
            holder,
            'advisory',
            'the correction waits on the audit chain',
          );
          expect(
            await rowHolder('clients', at.clientId),
            "the correction holds the client's row",
          ).toBe(edit.pid);
          const inviting = act(b, w.alpha, c.admin, 'client_login.invite', {
            clientId: at.clientId,
            contactRecordId: at.personId,
            operationId,
          });
          const invite = await waitingOn(
            edit,
            'row',
            "the invite waits on the client's row, held by the correction",
            INVITE_CLIENT_LOCK,
          );
          expect(
            await holdsAddress(invite, at.address),
            "the waiting invite read the old address and holds that address's lock",
          ).toBe(true);
          expect(await holdsAddress(invite, corrected)).toBe(false);
          await chain.release();
          expect(codeOf(await within(correcting, 'correction'))).toBe('applied');
          expect(await within(inviting, 'invite')).toMatchObject({
            refused: true,
            code: 'TRANSITION_NOT_PERMITTED',
            names: ['contactRecordId'],
          });
        } finally {
          await chain.release().catch(() => null);
        }
      });
      expect(await invitationsAt(at.clientId, [at.address, corrected])).toStrictEqual(before);
      expect(await liveAt(at.clientId)).toStrictEqual({ live: 0, logins: 0 });
      expect(w.provider.outbox.length, 'no mail').toBe(mails);
      expect(await audited(operationId)).toStrictEqual([
        {
          command: 'client_login.invite',
          outcome: 'refused',
          refusal_code: 'TRANSITION_NOT_PERMITTED',
        },
      ]);

      // The refusal holds nothing: invited again, under a new operation, the corrected address.
      expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
      expect(
        await one(
          `select count(*)::int as n, min(address) as address
             from invitations where client_id = $1`,
          [at.clientId],
        ),
      ).toStrictEqual({ n: 1, address: corrected });
    });
  },
);
