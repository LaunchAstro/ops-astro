// SPDX-License-Identifier: AGPL-3.0-only
//
// API-2 reach, by construction: an agent never decides, shares or manages, so
// no row with one of those actions is in an agent credential's reach,
// whatever keys a credential row carries. The ticked keys and the scope's
// check constraint are the other two layers, not this one.

import { expect, it } from 'vitest';
import { CREDENTIAL_REACH } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/index.ts';

it('API-2 reach: no decide, share or manage row is in an agent credential reach', () => {
  const personal = COMMAND_SURFACE.filter((row) =>
    ['decide', 'share', 'manage'].includes(row.action),
  ).map((row) => row.name);
  expect(personal).toContain('task.decide');
  expect(personal.filter((name) => CREDENTIAL_REACH.has(name))).toEqual([]);
});

// An agent reads Docs only under its task's delegation (#2522), where the task is named, a task
// holding a client is refused and the person's business docs:read is asked. A standing credential
// names no task, so ticking docs:read on one must not reach either read.
it('API-2 reach: an agent credential never reaches the Docs reads', () => {
  expect(['docs.tree', 'docs.page'].filter((name) => CREDENTIAL_REACH.has(name as never))).toEqual(
    [],
  );
});

// The Docs writes, likewise (#2930): their client-folder guards stand on the task's delegation, which
// a standing credential does not have, so ticking docs:write on one reaches none of them.
it('API-2 reach: an agent credential never reaches the Docs writes', () => {
  const writes = ['docs.create_folder', 'docs.create_page', 'docs.update_page'];
  expect(writes.filter((name) => CREDENTIAL_REACH.has(name as never))).toEqual([]);
});
