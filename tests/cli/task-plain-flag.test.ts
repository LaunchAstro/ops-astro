// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { prepare, takesValue } from '../../apps/cli/verbs.ts';

it('passes the plain switch only when requested on a task read', () => {
  expect(takesValue('plain')).toBe(false);
  const plain = prepare(['task', 'get', 'T-1', '--plain'], false);
  expect(plain).toMatchObject({ request: { recordId: 'T-1', detail: 'standard', plain: true } });
  const normal = prepare(['task', 'get', 'T-1'], false);
  if (!('request' in normal)) throw new Error('Task get did not prepare');
  expect(normal.request).not.toHaveProperty('plain');
});

it('refuses plain on a write instead of silently dropping it', () => {
  expect(prepare(['task', 'create', '--title', 'Name', '--plain'], false)).toMatchObject({
    exit: 2,
    out: 'usage: --plain is for task get',
  });
});
