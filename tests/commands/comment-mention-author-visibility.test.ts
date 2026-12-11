// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { grantTo, WHOLE_BUSINESS } from './fixture.ts';
import {
  alpha,
  as,
  clientA,
  db,
  outcomeOf,
  owner,
  person,
  revisionOf,
  setUp,
  taskFor,
  tearDown,
} from './duplicate-world.ts';

beforeAll(setUp, 180_000);
afterAll(tearDown);

it('refuses a readable recipient whom the author cannot see without saving or notifying', async () => {
  const task = await taskFor(alpha, owner, 'Internal planning', clientA);
  const author = await person('Scoped author');
  const hidden = await person(`Hidden teammate ${randomUUID()}`);
  await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, author, 'read', { kind: 'record', id: task });
    await grantTo(tx, author, 'comment', { kind: 'record', id: task });
    await grantTo(tx, hidden, 'read', { kind: 'record', id: task });
  });
  const body = `**Plan** with @Hidden ${randomUUID()}`;
  const answer = await as(alpha, author, {
    command: 'task.comment',
    recordId: task,
    expectedRevision: await revisionOf(task),
    body,
    audience: 'internal',
    mentions: [hidden.personId.toUpperCase()],
  });
  expect(outcomeOf(answer)).toMatchObject({ code: 'MENTION_NOT_READABLE' });
  expect(JSON.stringify(answer)).not.toContain('Hidden teammate');
  expect(JSON.stringify(answer)).toContain(hidden.personId.toUpperCase());
  const saved = await db.admin.execute(
    `select id from public.records where business_id = $1 and data ->> 'body' = $2`,
    [alpha, body],
  );
  expect(saved).toEqual([]);
  const notifications = await db.admin.execute(
    `select id from public.inbox_items where business_id = $1 and subject_record_id = $2 and recipient_person_id = $3`,
    [alpha, task, hidden.personId],
  );
  expect(notifications).toEqual([]);
});

it('saves formatted words with a visible readable recipient and raises one mention', async () => {
  const task = await taskFor(alpha, owner, 'Team planning', clientA);
  const author = await person('Visible author');
  const recipient = await person('Visible teammate');
  await db.app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, author, 'read', { kind: 'record', id: task });
    await grantTo(tx, author, 'comment', { kind: 'record', id: task });
    await grantTo(tx, author, 'read', WHOLE_BUSINESS, false, 'person');
    await grantTo(tx, recipient, 'read', { kind: 'record', id: task });
  });
  const body = '**Plan** with @Visible teammate\n\n- First';
  const answer = await as(alpha, author, {
    command: 'task.comment',
    recordId: task,
    expectedRevision: await revisionOf(task),
    body,
    audience: 'internal',
    mentions: [recipient.personId],
  });
  expect(outcomeOf(answer)).toMatchObject({ applied: true });
  const saved = await db.admin.execute<{ body: string }>(
    `select data ->> 'body' as body from public.records where business_id = $1 and data ->> 'task' = $2`,
    [alpha, task],
  );
  expect(saved).toContainEqual({ body });
  const notifications = await db.admin.execute(
    `select id from public.inbox_items where business_id = $1 and subject_record_id = $2 and recipient_person_id = $3 and reason = 'mention'`,
    [alpha, task, recipient.personId],
  );
  expect(notifications).toHaveLength(1);
});
