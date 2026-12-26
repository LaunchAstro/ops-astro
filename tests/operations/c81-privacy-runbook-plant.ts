// SPDX-License-Identifier: AGPL-3.0-only
//
// C81's dry run, its two acts on made-up data: a canary person planted (their
// person row, an identifier, a task and an incident naming them), and the
// runbook's erasure of every copy of them but the incident. Shared by
// `c81-privacy-runbook.test.ts` and the backup leg. A helper, not a suite.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { BusinessId, Database } from '../../packages/core-records/src/tenancy/database.ts';
import { bearer, call, personPath, type World } from '../acceptance/world.ts';
import type { Hit } from './c81-privacy-runbook-finder.ts';

export interface Canary {
  readonly personId: string;
  /** The one word that names them, kept whole by the search column. */
  readonly canary: string;
  readonly name: string;
}

/** The canary person in alpha: their row, an identifier, a task and an incident; the incident's id. */
export async function plantCanaryPerson(world: World, planted: Canary): Promise<string> {
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await tx.query(
      `insert into public.people (business_id, id, display_name) values ($1, $2, $3)`,
      [world.alpha, planted.personId, planted.name],
    );
    await tx.query(
      `insert into public.person_identifiers
         (business_id, id, person_id, kind, value, observed_value, source_system)
       values ($1, $2, $3, 'email', $4, $4, 'dry-run')`,
      [world.alpha, randomUUID(), planted.personId, `${planted.canary}@example.test`],
    );
  });
  const as = async (path: string, body: object) =>
    await call(
      world.api,
      personPath('alpha', path),
      { operationId: `c81p-${randomUUID()}`, ...body },
      bearer(world.ada.token),
    );
  const task = await as('/task/create', { fields: { title: `Call back ${planted.name}` } });
  expect(task.status, 'the task naming them').toBe(200);
  const incident = await as('/privacy/record_incident', {
    whatHappened: 'A made-up folder link reached the wrong person.',
    foundAt: new Date().toISOString(),
    foundBy: 'The second operator',
    affected: planted.name,
    informationKinds: ['contact'],
  });
  expect(incident.status, 'the incident naming them').toBe(200);
  return String((incident.body['detail'] as Record<string, unknown>)['incidentId']);
}

/** The runbook's erasure of the person and the records found, as the application, in one transaction. */
export async function eraseCanaryPerson(
  app: Database,
  business: BusinessId,
  personId: string,
  found: readonly Hit[],
): Promise<void> {
  const recordIds = found.filter((hit) => hit.table === 'records').map((hit) => hit.id);
  await app.withBusiness(business, async (tx) => {
    await tx.query(`delete from public.person_identifiers where person_id = $1`, [personId]);
    await tx.query(`delete from public.people where id = $1`, [personId]);
    // The record step as the runbook gives it: its unique values and links,
    // then the record.
    for (const step of [
      `delete from public.record_unique_values where record_id = any($1::uuid[])`,
      `select public.delete_record_links($1::uuid[])`,
      `delete from public.records where id = any($1::uuid[])`,
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      await tx.query(step, [recordIds]);
    }
  });
}
