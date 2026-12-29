// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const head = 'a'.repeat(40);
const body = (verdict) => `Reviewer: Sol (Codex)\nHead SHA: ${head}\nVerdict: ${verdict}`;

test('an edited formal refusal supersedes a later positive comment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'edited-verdict-'));
  try {
    writeFileSync(
      join(dir, 'comments.json'),
      JSON.stringify([
        {
          user: { login: 'fixture-reviewer' },
          body: body('approve'),
          updated_at: '2026-10-01T01:00:00Z',
        },
      ]),
    );
    writeFileSync(
      join(dir, 'reviews.json'),
      JSON.stringify([
        {
          user: { login: 'fixture-reviewer' },
          body: body('changes requested'),
          submitted_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-01T02:00:00Z',
        },
      ]),
    );
    const out = spawnSync(
      process.execPath,
      [join(root, 'scripts/sol-verdict-check.mjs'), '--records', dir],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PR_NUMBER: '11',
          HEAD_SHA: head,
          PR_LABELS: 'needs-sol',
          SOL_REVIEWER_ACCOUNT: 'fixture-reviewer',
        },
      },
    );
    assert.equal(out.status, 1, out.stdout + out.stderr);
    assert.match(out.stderr, /the newest record must contain/u);
    assert.doesNotMatch(out.stderr, /MODULE_NOT_FOUND/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
