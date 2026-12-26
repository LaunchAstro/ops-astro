// SPDX-License-Identifier: AGPL-3.0-only
//
// What the upgrade drill says about an error it did not expect
// (scripts/local/upgrade-drill-errors.ts). The message stays withheld, as it
// may quote a row, but the class and the first place in the repository that
// raised it are named. Before this, run-side-reference-upgrade-valid and
// run-side-rows-upgrade failed every day with `TypeError; its message is
// withheld` and nothing else (M5 pre-check batches, 21 and 22 Dec 2026).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { describeForeignError } from '../../scripts/local/upgrade-drill-errors.ts';

const root = resolve(import.meta.dirname, '../..');
const here = 'tests/ci/upgrade-drill-error-line.test.ts';
/**
 * The line that raises the TypeError: the one after its marker comment, found
 * rather than typed. The marker is joined here so this line does not carry it.
 */
const marker = ['// raises', 'synthetic-row-quote'].join(': ');
const raisingLine =
  readFileSync(resolve(root, here), 'utf8')
    .split('\n')
    .findIndex((line) => line.includes(marker)) + 2;

function raised(): unknown {
  const row: { readonly value?: { readonly text: string } } = {};
  try {
    // raises: synthetic-row-quote
    return (row.value as { readonly text: string }).text;
  } catch (error) {
    // Give it a message that stands in for a quoted row.
    (error as Error).message = 'synthetic-row-quote: secret row content';
    return error;
  }
}

it('names the class and the repository file and line, never the message', () => {
  const line = describeForeignError(raised(), root);
  expect(raisingLine).toBeGreaterThan(0);
  expect(line).toContain('TypeError');
  expect(line).toContain(`raised at ${here}:${String(raisingLine)}`);
  expect(line).toContain('its message is withheld');
  expect(line).not.toContain('synthetic-row-quote');
  expect(line).not.toContain(root);
});

it('keeps a SQLSTATE and says when no frame is in the repository', () => {
  const error = Object.assign(new Error('relation quoted row'), { code: '42P01' });
  error.stack = 'Error: relation quoted row\n    at run (/elsewhere/lib/pg.js:10:5)';
  const line = describeForeignError(error, root);
  expect(line).toBe(
    'Error (SQLSTATE 42P01); its message is withheld, as it may quote a row; raised outside the repository',
  );
});

it('skips frames in installed packages', () => {
  const error = new TypeError('quoted');
  error.stack =
    `TypeError: quoted\n    at x (file://${root}/node_modules/pg/lib/client.js:1:1)\n` +
    `    at y (file://${root}/scripts/local/upgrade-drill.mjs:240:7)`;
  expect(describeForeignError(error, root)).toContain(
    'raised at scripts/local/upgrade-drill.mjs:240',
  );
});

it('keeps the migration wording: its version and SQLSTATE alone', () => {
  const error = Object.assign(
    new Error('migrate: 20261007174204_run_bound_keys failed on: insert into quoted row'),
    { code: '23505' },
  );
  expect(describeForeignError(error, root)).toBe(
    "migration 20261007174204_run_bound_keys failed (SQLSTATE 23505); its statement and the server's message are withheld",
  );
});
