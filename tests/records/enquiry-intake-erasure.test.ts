// SPDX-License-Identifier: AGPL-3.0-only
//
// A person asks for their enquiries to be erased (#3342), as the privacy runbook has it: every
// one is found and exported, at the lead it made and at a client that was there already; the
// owner's statement removes those and no other; and a second search finds none. The application
// itself can remove none.

import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { findCopies } from '../operations/c81-privacy-runbook-finder.ts';
import { bodyOf, enquiry, filed, mountIntake, post, RECORDED } from './enquiry-intake-world.ts';
import {
  IN_RUNBOOK,
  OWNER_REMOVES_ENQUIRIES,
  OWNER_UNNAMES_CLIENT,
} from './owner-removes-enquiries.ts';
import { asOwner } from './owner-removes-submissions.ts';

useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

/** The rows of one table the finder lists for a text: an address or a name they typed. */
async function found(text: string, table = 'enquiries') {
  const url = new URL(String(serverUrl));
  url.pathname = `/${harness.world.db.name}`;
  const answer = await findCopies(url.toString(), ['--text', text, '--export'], 'alpha');
  expect(answer.code, answer.stderr).toBe(0);
  return answer.hits.filter((hit) => hit.table === table);
}

it('the runbook prints both statements these cases run', () => {
  const page = readFileSync(
    new URL('../../docs/local/PRIVACY-RUNBOOK.md', import.meta.url),
    'utf8',
  ).replaceAll(/\s+/gu, ' ');
  for (const statement of IN_RUNBOOK) expect(page).toContain(`\`${statement}\``);
});

describe.skipIf(serverUrl === undefined)('erasing a person’s enquiries', () => {
  it('finds, exports and removes theirs at a new lead and a shared client, and nobody else’s', async () => {
    const own = enquiry({ message: 'My own lead.' });
    const other = enquiry({ message: 'Somebody else.' });
    const shared = { ...own, business: other['business'], message: 'At their client.' };
    for (const data of [own, other]) {
      // oxlint-disable-next-line no-await-in-loop -- each lead is made before the next message
      expect(await post(bodyOf(data))).toEqual(RECORDED);
    }
    // Filed by the address, then once by the other's business name under an address of its own.
    expect(await post(bodyOf(shared))).toEqual(RECORDED);
    const second = enquiry({ business: other['business'], message: `Again, ${own['email']}` });
    expect(await post(bodyOf(second))).toEqual(RECORDED);
    const [theirs] = await filed(other['email']);
    expect(await filed(second['email'])).toMatchObject([{ client_id: theirs?.client_id }]);

    const mine = await found(String(own['email']));
    expect(mine.map((hit) => hit.row?.['message']).toSorted()).toEqual(
      [`Again, ${own['email']}`, 'At their client.', 'My own lead.'].toSorted(),
    );
    const { world } = harness;
    const ids = mine.map((hit) => hit.id);
    await expect(
      world.db.app.withBusiness(
        world.alpha,
        async (tx) => await tx.query(OWNER_REMOVES_ENQUIRIES, [tx.businessId, ids]),
      ),
    ).rejects.toThrow(/permission denied/u);
    const removed = await asOwner<{ readonly id: string }>(
      world.db.admin,
      OWNER_REMOVES_ENQUIRIES,
      [world.alpha, ids],
    );
    expect(removed.map((row) => row.id).toSorted()).toEqual(ids.toSorted());

    expect(await found(String(own['email']))).toEqual([]);
    expect(await filed(other['email'])).toMatchObject([{ message: 'Somebody else.' }]);
  });
});

describe.skipIf(serverUrl === undefined)(
  'the owner’s two statements, one business at a time',
  () => {
    it('takes the person’s name off a lead named after them, and leaves the row', async () => {
      const data = enquiry({ business: '' });
      const name = String(data['name']);
      expect(await post(bodyOf(data))).toEqual(RECORDED);
      const [lead] = await filed(data['email']);
      expect(lead?.client).toBe(name);
      expect((await found(name, 'clients')).map((hit) => hit.id)).toEqual([lead?.client_id]);
      const { db, alpha, bravo } = harness.world;
      expect(await asOwner(db.admin, OWNER_UNNAMES_CLIENT, [bravo, lead?.client_id])).toEqual([]);
      const unnamed = await asOwner(db.admin, OWNER_UNNAMES_CLIENT, [alpha, lead?.client_id]);
      expect(unnamed).toEqual([{ id: lead?.client_id }]);
      expect(await found(name, 'clients')).toEqual([]);
      expect(await filed(data['email'])).toMatchObject([
        { client: `Erased client ${String(lead?.client_id)}` },
      ]);
    });

    it('removes nothing where the business is not the one named', async () => {
      const data = enquiry();
      expect(await post(bodyOf(data))).toEqual(RECORDED);
      const ids = (await found(String(data['email']))).map((hit) => hit.id);
      expect(ids).toHaveLength(1);
      const { db, bravo } = harness.world;
      expect(await asOwner(db.admin, OWNER_REMOVES_ENQUIRIES, [bravo, ids])).toEqual([]);
      expect(await filed(data['email'])).toHaveLength(1);
    });
  },
);
