// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import { PROTECTED_TASK_FIELDS } from '../../packages/core-records/src/tasks/spine.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { TARGET_FREE } from '../acceptance/cd-target-free.ts';

// These counts also appear in database conformance. Check the repository
// contracts here so the counts do not wait for a database to run.
it('the task spine names twenty-seven protected fields', () => {
  expect(PROTECTED_TASK_FIELDS).toHaveLength(27);
});

it('the carriage upgrade contains four migrations in its reserved interval', () => {
  const carriage = readMigrations('migrations').filter(
    (migration) => migration.version >= '20261013010000' && migration.version < '20261013010400',
  );
  expect(carriage).toHaveLength(4);
});

// #2642 added record.update and record.get: 222 operations, 153 bearing an identifier.
// #2644 added record.link, record.unlink and record.set_main_contact, and record.create now
// names a client (clientRecordId): 225 operations, 157 bearing an identifier.
// #2703 added service.list, which names nothing: 226 operations, 157 bearing one.
// #2643 added record.set_external_id, which names a client record: 227 and 158.
// #2715 added questionnaire.answer and questionnaire.get, each naming a client: 229 and 160.
// #2716 added questionnaire.submit, naming its client too: 230 operations, 161 bearing one.
// #2123 added the four media upload commands, each naming a task or an asset: 234 and 165.
// The brand voice upgrade names its client too: 235 and 166.
// A client's login added its invite, resend and revoke and its read, each naming the client:
// 239 operations, 170 bearing an identifier.
// The voice app's copy added questionnaire.import, naming its client: 240 and 171.
// A client's face added session.portal, which names nothing: 241 operations, 171 bearing one.
// client_tag.list names nothing: 242 operations, 171 bearing one.
// Private references add four operations, each naming a client or reference: 246 and 175.
// The operator handoff adds one client-bearing read: 247 and 176.
it('the exported catalogue contains the 247 operations covered by the audit matrix', () => {
  expect(COMMAND_SURFACE).toHaveLength(247);
});

it('the timing matrix covers 176 identifier-bearing operations', () => {
  const targetFree = new Set(TARGET_FREE.map(([name]) => name));
  expect(COMMAND_SURFACE.filter((entry) => !targetFree.has(entry.name))).toHaveLength(176);
});
