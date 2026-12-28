// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client import creates client and contact records beside existing tasks without changing their history or client lock.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHarness, type Harness } from '../acceptance/role-case-harness.ts';
import { serverUrl } from '../acceptance/world.ts';
import { CONTENT } from './s0-5-client-lock-content.ts';
import { newClient, revisionOf, setPartyBody, useHarness } from './s0-5-client-lock-world.ts';

it('client import is outside the task-content command inventory', () => {
  expect(CONTENT.map(({ name }) => name)).not.toContain('client.import');
});

let harness: Harness;
beforeAll(async () => {
  if (serverUrl === undefined) return;
  harness = await createHarness('import_not_content');
  useHarness(harness);
}, 180_000);
afterAll(async () => {
  await harness?.close();
});

it.skipIf(serverUrl === undefined)(
  'creates a client and contact without changing task history or the client lock',
  async () => {
    const empty = await harness.freshTask('Example empty task beside import');
    const populated = await harness.freshTask('Example populated task beside import');
    expect(
      (
        await harness.asPerson('task.comment', {
          recordId: populated.id,
          expectedRevision: populated.revision,
          body: 'Example task content',
          audience: 'internal',
        })
      ).code,
    ).toBe('ok');
    const tasks = [empty.id, populated.id];
    const snapshot = async () =>
      await harness.world.db.admin.execute(
        `select r.id, r.revision, r.data,
         (select count(*) from audit_events a where a.subject_record_id = r.id) as events
       from records r where r.id = any($1::uuid[]) order by r.id`,
        [tasks],
      );
    const before = await snapshot();
    const imported = await harness.asPerson('client.import', {
      apply: true,
      row: {
        name: 'Example import beside tasks',
        industry: 'Example industry',
        main_contact_name: 'Example imported contact',
        main_contact_email: 'imported@example.test',
      },
    });
    expect(imported.code).toBe('ok');
    expect(imported.body['detail']).toMatchObject({ status: 'created', contactsCreated: 1 });
    expect(await snapshot()).toStrictEqual(before);
    const client = await newClient();
    expect(
      (await harness.asPerson('task.set_party', await setPartyBody(empty.id, client))).code,
    ).toBe('ok');
    const revision = await revisionOf(populated.id);
    const refused = await harness.asPerson(
      'task.set_party',
      await setPartyBody(populated.id, client),
    );
    expect([refused.status, refused.code]).toStrictEqual([409, 'CLIENT_LOCKED']);
    expect(await revisionOf(populated.id)).toBe(revision);
  },
);
