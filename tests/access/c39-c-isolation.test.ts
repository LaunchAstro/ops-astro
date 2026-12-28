// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C isolation: two businesses, two clients and a same-business wrong client: every client-login act and read answers alike for foreign and fabricated ids and leaks nothing
/* eslint-disable max-lines-per-function -- the crossings, one schedule */
//
// A client's login is reached only through that client (C39-C isolation):
// two businesses, two clients, a teammate holding `access:share` at one
// client only. Naming the other client in the same business is refused on
// authority; naming another business's client, or one nobody made, is one
// answer; no answer names another client's contact, address or state, and
// nothing of the other is written.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Member } from '../commands/fixture.ts';
import {
  as,
  asIn,
  c,
  codeOf,
  enrol,
  inviteLogin,
  invitedLogin,
  noDatabase,
  placed,
  readAs,
  shareAt,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { enrol as enrolPerson, grantTo } from '../commands/fixture.ts';

useClientLoginWorld();

const COMMANDS = ['client_login.resend', 'client_login.revoke'] as const;

/** The write by name, or the read `client_login.get`, as `who` in `business`. */
const reach = async (who: Member, business: string, name: string, clientId: string) =>
  name === 'client_login.get'
    ? await readAs(who, business, name, { clientId })
    : await asIn(who, business, name, { clientId });

const REACHES = ['client_login.get', ...COMMANDS] as const;

/** Every invitation and grant row, as text: nothing of either client moves. */
async function stored(): Promise<string> {
  const rows = await w.db.admin.execute<{ t: string }>(
    `select coalesce(string_agg(to_jsonb(i)::text, ' ' order by i.id), '') ||
            (select coalesce(string_agg(to_jsonb(g)::text, ' ' order by g.id), '') from grants g) as t
       from invitations i`,
  );
  return rows[0]?.t ?? '';
}

describe.skipIf(noDatabase)(
  "a client's login reached through that client alone (C39-C isolation)",
  () => {
    it('two businesses, two clients, one grant each, and a same-business wrong client', async () => {
      const mine = await placed();
      const neighbour = await placed();
      const bravo = await placed(w.bravo);
      const sharer: Member = await enrolPerson(w.db.app, w.alpha, 'Kit Client Lead');
      await shareAt(sharer, mine.clientId);
      const bravoSharer: Member = await enrolPerson(w.db.app, w.bravo, 'Bo Client Lead');
      await w.db.app.withBusiness(w.bravo, async (tx) => {
        await grantTo(
          tx,
          bravoSharer,
          'share',
          { kind: 'party', id: bravo.clientId },
          false,
          'access',
        );
      });
      // Each client has a live login to reach.
      expect((await enrol((await invitedLogin(neighbour)).token)).status).toBe(200);
      await invitedLogin(bravo);
      expect(codeOf(await inviteLogin(sharer, mine))).toBe('applied');

      const before = await stored();
      // Same business, wrong client: refused on authority.
      expect(codeOf(await inviteLogin(sharer, neighbour))).toBe('SCOPE_NOT_GRANTED');
      for (const command of REACHES) {
        // eslint-disable-next-line no-await-in-loop -- one crossing at a time
        const answer = await reach(sharer, w.alpha, command, neighbour.clientId);
        expect({ command, code: codeOf(answer) }).toStrictEqual({
          command,
          code: 'SCOPE_NOT_GRANTED',
        });
        expect(JSON.stringify(answer)).not.toContain(neighbour.address);
        expect(JSON.stringify(answer)).not.toContain(neighbour.personId);
      }
      // Another business's client, and one nobody made: one answer, naming nothing.
      for (const command of REACHES) {
        // eslint-disable-next-line no-await-in-loop
        const crossing = await reach(c.bravoAdmin, w.bravo, command, mine.clientId);
        // eslint-disable-next-line no-await-in-loop
        const fabricated = await reach(c.bravoAdmin, w.bravo, command, randomUUID());
        expect({ command, code: codeOf(crossing) }).toStrictEqual({
          command,
          code: codeOf(fabricated),
        });
        expect(JSON.stringify(crossing)).not.toContain(mine.address);
        expect(JSON.stringify(crossing)).not.toContain(mine.personId);
      }
      expect(
        codeOf(
          await as(c.bravoAdmin, 'client_login.invite', {
            clientId: mine.clientId,
            contactRecordId: mine.personId,
          }),
        ),
      ).toBe(
        codeOf(
          await as(c.bravoAdmin, 'client_login.invite', {
            clientId: randomUUID(),
            contactRecordId: mine.personId,
          }),
        ),
      );
      // Bravo's client-scoped teammate reaches its own client and nothing of alpha's.
      expect(codeOf(await reach(bravoSharer, w.bravo, 'client_login.get', bravo.clientId))).toBe(
        'applied',
      );
      expect(await stored()).toBe(before);

      // The reach that is granted: the sharer reads its own client's login and no address in it.
      const own = await reach(sharer, w.alpha, 'client_login.get', mine.clientId);
      expect(codeOf(own)).toBe('applied');
      expect(JSON.stringify(own)).not.toContain(mine.address);
    });
  },
);
