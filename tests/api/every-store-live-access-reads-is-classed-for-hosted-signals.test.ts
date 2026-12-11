// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 1, structure: a hosted page's Realtime token lists the topics the
// API's access checks allow when it is minted, and a row those checks read
// changing must prompt the page to mint again (`access` on its person topic)
// or be named here with how else it is bounded. A table a check names that is
// in no class fails, so a new store cannot be read for access unseen. The
// commit-time triggers rely on deferral: only the deadline's last statement
// before COMMIT may make them immediate.

import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const READERS = [
  'packages/core-records/src/authority/effective.ts',
  'packages/core-records/src/authority/grant-reach.ts',
  'packages/core-records/src/inbox/access.ts',
  'packages/core-records/src/identity/login-resolution.ts',
  'packages/core-records/src/identity/standing.ts',
  'packages/core-records/src/identity/session-refusal.ts',
  'packages/core-commands/src/reads/live-chat.ts',
  'packages/core-commands/src/reads/live-join.ts',
];

const MIGRATION = 'migrations/20261207100000_live_realtime_publish.sql';

/** Each store a check reads, and what tells a page when it moves. */
const CLASSED: Readonly<Record<string, 'access' | 'content' | 'session' | 'identity'>> = {
  // `access` on the person topic: the page mints again at once.
  'public.grants': 'access',
  'public.delegations': 'access',
  'public.memberships': 'access',
  'public.actors': 'access',
  'public.person_logins': 'access',
  'public.actor_logins': 'access',
  'public.access_endings': 'access',
  'public.ended_sessions': 'access',
  // What a page shows, not who may see it: the topics' own signals, the next change or the floor.
  'public.records': 'content',
  'public.record_types': 'content',
  'public.team_conversation_members': 'content',
  'public.business_settings': 'content',
  'public.people': 'content',
  'public.gates': 'content',
  'public.planned_runs': 'content',
  'public.proposal_versions': 'content',
  'public.run_events': 'content',
  'public.time_entries': 'content',
  // A sign-in's standing: no person to address; the API refuses the next mint and the token expires.
  'ops.session_refusal': 'session',
  'ops.second_factor_subjects': 'session',
  'ops.ended_provider_sessions': 'session',
  'ops.ended_subject_sessions': 'session',
  'ops.subject_resets': 'session',
  // A renewable session's idle end: the next mint after it is refused.
  'ops.session_renewals': 'session',
  // A renewable session ended at its idle end: its renewal answers that ending as idle.
  'ops.idle_ended_sessions': 'session',
  // A provider subject's own row: who it maps to moves through person_logins and actor_logins.
  'public.logins': 'identity',
};

const named = (file: string): string[] => [
  ...new Set(readFileSync(file, 'utf8').match(/\b(?:public|ops)\.[a-z_]+\b/gu) ?? []),
];

const MIGRATIONS = readdirSync('migrations')
  .filter((file) => file.endsWith('.sql'))
  .toSorted()
  .map((file) => `migrations/${file}`);

/** The migration that last defines each `public.` or `ops.` database function. */
const DEFINED = new Map<string, string>();
for (const file of MIGRATIONS) {
  for (const made of readFileSync(file, 'utf8').matchAll(
    /create (?:or replace )?function ((?:public|ops)\.[a-z_]+)/giu,
  )) {
    DEFINED.set(String(made[1]).toLowerCase(), file);
  }
}

/**
 * The stores `files` read: the names they give, and those in the migration
 * defining each database function they call, followed through (a check that
 * asks `ops.session_refusal` reads what that function reads).
 */
function storesRead(files: readonly string[]): string[] {
  const seen = new Set(files);
  const queue = [...files];
  const stores = new Set<string>();
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const name of named(file)) {
      const definedIn = DEFINED.get(name);
      if (definedIn === undefined) stores.add(name);
      else if (!seen.has(definedIn)) {
        seen.add(definedIn);
        queue.push(definedIn);
      }
    }
  }
  return [...stores];
}

// eslint-disable-next-line max-lines-per-function -- one suite over the stores and the migration
describe('the stores hosted access is read from', () => {
  it('every store an access check names is classed', () => {
    const unclassed = storesRead(READERS).filter((table) => !(table in CLASSED));
    expect(unclassed).toStrictEqual([]);
  });

  it('the stores the session refusal reads are classed', () => {
    const read = storesRead(['packages/core-records/src/identity/session-refusal.ts']);
    expect(read).toContain('ops.subject_resets');
    expect(read.filter((table) => !(table in CLASSED))).toStrictEqual([]);
  });

  it('every function the publish migration makes runs as its owner', () => {
    const made = readFileSync(MIGRATION, 'utf8')
      .split(/(?=create (?:or replace )?function )/u)
      .slice(1);
    expect(made).toHaveLength(8);
    for (const definition of made) {
      const head = definition.slice(0, definition.indexOf('$$'));
      expect(head, head.split('(')[0]).toMatch(/\bsecurity definer\b/u);
    }
  });

  it('every store classed as access tells its person to mint again', () => {
    const migration = readFileSync(MIGRATION, 'utf8');
    for (const [table, kind] of Object.entries(CLASSED)) {
      if (kind !== 'access') continue;
      const trigger = new RegExp(
        `create trigger \\w+_live_access[\\s\\S]*?on ${table.replace('.', '\\.')}\\s`,
        'u',
      );
      expect(migration, table).toMatch(trigger);
    }
  });

  // `checkDeferred` sends `set constraints all immediate` as the last statement before the COMMIT
  // of a transaction with a deadline (deadline.ts): after every write, so it fires them as COMMIT would.
  it('no other code makes the commit-time triggers fire early', () => {
    let found = '';
    try {
      found = execFileSync(
        'git',
        ['grep', '-il', '-e', 'set constraints', '--', 'apps', 'packages', 'scripts'],
        { encoding: 'utf8' },
      ).trim();
    } catch (cause) {
      // git grep exits 1 when nothing matches, and only then.
      if ((cause as { status?: number }).status !== 1) throw cause;
    }
    expect(found.split('\n')).toStrictEqual(['packages/core-records/src/tenancy/deadline.ts']);
  });
});
