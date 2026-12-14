// SPDX-License-Identifier: AGPL-3.0-only
//
// API-1 isolation, the record writes in the delegation crossing
// (api-1-isolation-delegation.ts): each command's body on a record the crossing
// names, and the rows a refused write must not leave. Made-up values only.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { clientOf, fixture, label, labelAs, type Name } from './api-1-isolation-world.ts';
import { foreign } from './api-1-isolation-surfaces.ts';

/** A field write on `record`, at a revision the crossing never reaches. */
const written = (record: string, fields: Record<string, unknown>): Record<string, unknown> => ({
  recordId: record,
  expectedRevision: 1,
  fields,
});

/**
 * An agent writes its own task's fields under a delegation (MP-4-7, MP-4-8): never
 * another person's task, another client's or another business's.
 */
export const FIELD_WRITES: Record<string, (record: string) => Record<string, unknown>> = {
  'task.update': (record) => written(record, { title: 'made-up' }),
  'task.assign': (record) => written(record, { assignee: randomUUID() }),
  'task.set_adhoc': (record) => written(record, { ad_hoc: true }),
  'task.set_category': (record) => written(record, { category: 'seo' }),
  'task.set_scores': (record) => written(record, { impact: 7, confidence: 9, ease: 8 }),
  'task.edit_comment': (record) => ({
    recordId: record,
    expectedRevision: 1,
    commentId: randomUUID(),
    body: 'made-up',
  }),
  'task.delete_comment': (record) => ({
    recordId: record,
    expectedRevision: 1,
    commentId: randomUUID(),
  }),
  // An agent asks to delete its own task (#2351): never another person's, client's or business's.
  'task.request_delete': (record) => ({ recordId: record, reason: 'made-up' }),
};

/** The client each crossing task is linked to, set before the crossing runs. */
const clientBehind = new Map<string, string>();

/**
 * Notes the client behind each named task, so a client's facts are crossed at its own record, and
 * proves an answer naming that client is caught as a leak (S2680-1).
 */
export async function linkClientsBehind(
  tasks: readonly (readonly [Name, string])[],
): Promise<void> {
  for (const [name, crossed] of tasks) {
    // eslint-disable-next-line no-await-in-loop -- one task at a time, one connection
    const client = await clientOf(crossed);
    expect(client, crossed).not.toBeNull();
    clientBehind.set(crossed, client!);
    labelAs(client!, `<${name} client>`);
    const leaked = { status: 403, code: 'DELEGATION_OUT_OF_PURPOSE', body: label({ client }) };
    expect(foreign([leaked], null), `${name}'s client is detectable`).toEqual([name]);
  }
}

/**
 * The Docs an agent files and reads naming its task in `taskId` (#2519, #2522), and a client's
 * facts, which it changes only under a delegation minted for that client's record (#2642): each
 * crossing names another person's task, or the client behind it, never the delegated one.
 */
export const DOCS_AND_FACTS: Record<string, (record: string) => Record<string, unknown>> = {
  'docs.create_folder': (record) => ({ name: 'made-up', taskId: record }),
  'docs.create_page': (record) => ({
    folderId: randomUUID(),
    title: 'made-up',
    body: 'made-up',
    taskId: record,
  }),
  'docs.update_page': (record) => ({
    pageId: randomUUID(),
    expectedVersion: 1,
    body: 'made-up',
    taskId: record,
  }),
  'docs.tree': (record) => ({ taskId: record }),
  // #2715: a client's brand voice answers, read only under a delegation for that client's record.
  'questionnaire.get': (record) => ({ clientId: clientBehind.get(record) ?? record }),
  // #2736: a client's references, read the same way, under that client's delegation alone.
  'reference.list': (record) => ({ clientId: clientBehind.get(record) ?? record }),
  'docs.page': (record) => ({ pageId: randomUUID(), taskId: record }),
  'record.update': (record) => written(clientBehind.get(record) ?? record, { tier: 'made-up' }),
  // A client's contacts, kept only under a delegation minted for that client's record: a person
  // made, linked back, made main or unlinked at the client behind another person's task.
  'record.create': (record) => ({
    type: 'person',
    clientRecordId: clientBehind.get(record) ?? record,
    fields: { name: 'made-up' },
  }),
  ...Object.fromEntries(
    ['record.link', 'record.set_main_contact', 'record.unlink'].map((command) => [
      command,
      (record: string) => ({
        recordId: clientBehind.get(record) ?? record,
        contactRecordId: randomUUID(),
      }),
    ]),
  ),
};

/**
 * A pickup's delegation carries no `docs`, so a Docs crossing is refused before its task is asked
 * (#2519); the task crossing under a `docs` delegation is docs-agent.test.ts's and
 * docs-agent-reads.test.ts's. A client's facts and contacts: the delegation is a task's, not that
 * client's, so it is refused before the person is asked.
 */
export const DOCS_AND_FACTS_REASONS: Record<string, string> = Object.fromEntries(
  Object.keys(DOCS_AND_FACTS).map((command) => [
    command,
    command.startsWith('docs.') ? 'DELEGATION_EXCLUDES_OPERATION' : 'DELEGATION_OUT_OF_PURPOSE',
  ]),
);

/** Row counts a refused Docs, facts, contact or change-task write must leave as they were. */
export async function writtenRows(): Promise<Record<string, unknown>> {
  const tables = [
    'docs_folders',
    'docs_pages',
    'docs_page_versions',
    'record_field_changes',
    'review_change_requests',
    'records',
    'people',
    'record_links',
  ];
  const counts = tables.map((table) => `(select count(*)::int from public.${table}) as ${table}`);
  const [row] = await fixture.db.admin.execute<Record<string, unknown>>(
    `select ${counts.join(', ')}`,
    [],
  );
  return row ?? {};
}

/** How many delete requests exist on `tasks`, in any business. */
export async function deleteRequestsOn(tasks: readonly string[]): Promise<number> {
  const rows = await fixture.db.admin.execute<{ n: number }>(
    `select count(*)::int as n from public.task_delete_requests where task_id = any($1::uuid[])`,
    [tasks],
  );
  return rows[0]?.n ?? -1;
}
