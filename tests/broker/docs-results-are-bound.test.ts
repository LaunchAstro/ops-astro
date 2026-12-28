// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Own business, grants and custody; hostile receipt rows, current authority and source routing are judged at the real broker boundary.
import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { insertBusiness } from '../identity/fixture.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { docsResult } from '../../packages/core-custody/src/broker-docs.ts';
import { CLOUD, noDatabase, s, useBrokerWorld, world } from './broker-world.ts';
import {
  docsBroker,
  grantDocs,
  model,
  operationOf,
  readyRead,
  replied,
} from './docs-turn-world.ts';

useBrokerWorld('docs_bound');
beforeAll(async () => {
  if (!noDatabase) await grantDocs();
});
const live = it.skipIf(noDatabase);
const codeOf = (result: Awaited<ReturnType<typeof model>>) =>
  isCommandRefusal(result) ? result.code : (result.detail['outcome'] ?? result.detail['state']);

live(
  'reads the current page version from Docs rather than the operation answer or worker bytes',
  async () => {
    const { work, seeded, parts } = await readyRead();
    await s.db.admin.execute(
      "update public.docs_pages set body = 'FRESH_DOCS_BODY', version = 2 where business_id = $1 and id = $2",
      [s.business, seeded.pageId],
    );
    world.provider.script([replied('Read.')]);
    expect(codeOf(await model(work, 1, parts))).toBe('settled');
    const sent = JSON.stringify(world.provider.seen.at(-1));
    expect(sent).toContain('FRESH_DOCS_BODY');
    expect(sent).toContain('version');
    expect(sent).not.toContain('BROKER_DOCS_MARK');
    const [second] = await s.db.admin.execute<{ answer_source: string }>(
      'select answer_source from public.model_calls where lease_id = $1 order by accepted_at desc limit 1',
      [work.picked['leaseId']],
    );
    expect(second?.answer_source).toBe('outside');
  },
);
live('keeps all Docs outside, so a cloud-only route refuses without sending it', async () => {
  const { work, parts } = await readyRead();
  const before = world.provider.seen.length;
  expect(codeOf(await model(work, 1, parts, { ...docsBroker(), routes: [CLOUD] }))).toBe(
    'LOCAL_MODEL_REQUIRED',
  );
  expect(world.provider.seen).toHaveLength(before);
});
live('refuses a task that gains a client before any Docs bytes are sent', async () => {
  const { work, parts } = await readyRead();
  await s.db.admin.execute(
    "update public.records set uuid_7 = $2::uuid, data = data || jsonb_build_object('client', $2::text) where id = $1",
    [work.taskId, randomUUID()],
  );
  const before = world.provider.seen.length;
  expect(codeOf(await model(work, 1, parts))).toBe('CLIENT_MODEL_USE_OFF');
  expect(world.provider.seen).toHaveLength(before);
});
live.each([
  ['made up', (work: Awaited<ReturnType<typeof readyRead>>['work']) => `${operationOf(work)}9`],
  ['another attempt', () => `docs:${randomUUID()}:1`],
])('refuses a %s receipt without revealing Docs', async (_label, change) => {
  const { work, parts } = await readyRead();
  const changed = [...parts.slice(0, 2), { ...parts[2], operationId: change(work) }];
  const before = world.provider.seen.length;
  const result = await model(work, 1, changed);
  expect(codeOf(result)).toBe('PROVENANCE_UNBOUND');
  expect(JSON.stringify(result)).not.toContain('BROKER_DOCS_MARK');
  expect(world.provider.seen).toHaveLength(before);
});
live.each(['actor', 'task', 'digest', 'outcome', 'command'])(
  'refuses an inserted %s-mismatched receipt',
  async (changed) => {
    const { work, parts } = await readyRead();
    const receiptId = operationOf(work, 2);
    const column = (key: string, replacement: string) =>
      changed === key
        ? replacement
        : key === 'actor'
          ? 'actor_id'
          : key === 'task'
            ? 'result'
            : key === 'digest'
              ? 'payload_digest'
              : key;
    const keptResult =
      changed === 'outcome'
        ? "result || jsonb_build_object('code', 'NOT_FOUND')"
        : column('task', "jsonb_set(result,'{auditSubjectId}',to_jsonb($5::text))");
    await s.db.admin.execute(
      `with typed as (select $4::uuid as actor, $5::text as task) insert into public.operations (business_id,id,operation_id,command,actor_id,payload_digest,outcome,result,record_id,revision)
    select business_id,$3,$2,${column('command', "'docs.tree'")},${column('actor', '$4::uuid')},${column('digest', "repeat('0',64)")},${column('outcome', "'refused'")},${keptResult},record_id,revision
    from public.operations where business_id = $6 and operation_id = $1`,
      [operationOf(work), receiptId, randomUUID(), s.decider.actorId, randomUUID(), s.business],
    );
    const before = world.provider.seen.length;
    expect(
      codeOf(await model(work, 1, [...parts.slice(0, 2), { ...parts[2], operationId: receiptId }])),
    ).toBe('PROVENANCE_UNBOUND');
    expect(world.provider.seen).toHaveLength(before);
  },
);
live('binds every page operand, even when a receipt is otherwise this attempt’s', async () => {
  const { work, seeded } = await readyRead();
  const read = async (pageId: string) =>
    await s.db.app.withBusiness(
      s.business,
      async (tx) =>
        await docsResult(tx, String(work.picked['leaseId']), work.taskId, operationOf(work), {
          id: 'c1',
          name: 'docs.page',
          args: { pageId },
        }),
    );
  expect(await read(seeded.pageId)).toContain('BROKER_DOCS_MARK');
  expect(await read(randomUUID())).toBeUndefined();
});
live('another business cannot bind a known applied receipt from this run', async () => {
  const { work, seeded } = await readyRead();
  const other = (await insertBusiness(s.db.app, `other-docs-${randomUUID()}`)) as BusinessId;
  const result = await s.db.app.withBusiness(
    other,
    async (tx) =>
      await docsResult(tx, String(work.picked['leaseId']), work.taskId, operationOf(work), {
        id: 'c1',
        name: 'docs.page',
        args: { pageId: seeded.pageId },
      }),
  );
  expect(result).toBeUndefined();
});
live('a revoked business Docs grant prevents a fresh bind', async () => {
  const { work, parts } = await readyRead();
  await s.db.admin.execute(
    "update public.grants set revoked_at = clock_timestamp() where business_id = $1 and collection = 'docs' and action = 'read' and scope_kind = 'business'",
    [s.business],
  );
  expect(codeOf(await model(work, 1, parts))).toBe('PROVENANCE_UNBOUND');
});
