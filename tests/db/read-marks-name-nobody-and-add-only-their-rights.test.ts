// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// #3999, case 18 and the migration: what a read's row, the alert log and the
// alert hold is no id, login or business, nor a digest anybody could make of
// one; one record is one mark under one key; the migration adds the rights it
// names and no other, changes no row, and refuses a row whose kind, marks and
// number do not belong together. Every name is made up.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOST_MARKS } from '../../apps/api/alerts/outbox.ts';
import type { SinkEvent } from '../../apps/api/alerts/sink.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  createFreshDatabase,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { attempt, Client } from './backup-identity.fixture.ts';
import { noDatabase, read, useVolume } from './read-volume-world.ts';

const MIGRATION = '20261226010000_read_volume_marks';

let db: FreshDatabase;
beforeAll(async () => {
  if (!noDatabase) db = await createFreshDatabase({ part: 'volumemarks' });
}, 180_000);
afterAll(async () => await db?.drop());
const { admin, appending, forwarder, own, signals } = useVolume(() => db);

/** The plain digest of `value`, as anybody could make it. */
const plain = (value: string): string => createHash('sha256').update(value).digest('hex');

describe.skipIf(noDatabase)('18: what is stored', () => {
  it('no row, log line, alert or event names a record, a login or a business', async () => {
    const subject = `person-${randomUUID()}`;
    const clients = [randomUUID(), randomUUID(), randomUUID()];
    const who = `supabase\u0000${subject}`;
    await signals(...clients.map((id) => read(who, [id], 'questionnaire-answers', 'made-up-co')));
    const stored = await admin('select * from ops.api_events');
    expect(stored).toHaveLength(3);
    const sent: SinkEvent[] = [];
    await forwarder(sent).once();
    expect(sent).toHaveLength(1);
    const logged = await admin('select * from ops.security_alert_log');
    expect(logged).toHaveLength(1);
    const text = JSON.stringify([stored, logged, sent]);
    const names = [subject, who, 'made-up-co', ...clients];
    for (const name of [...names, 'supabase', ...clients.map((id) => id.replaceAll('-', ''))]) {
      expect(text.includes(name), name).toBe(false);
    }
    // Nor the plain digest of a login or a record, which a guess could be held against.
    for (const guess of names) {
      for (const digest of [plain(guess), plain(JSON.stringify(['made-up-co', guess]))]) {
        expect(text.includes(digest), 'a plain digest').toBe(false);
      }
    }
  });

  it('a mark is the same for one record, and another in another business or under another key', async () => {
    const markOf = async (business: string, key?: Uint8Array) => {
      await admin('truncate ops.api_events');
      const one = read('x', ['c1'], 'questionnaire-answers', business);
      await appending((alerts) => alerts.observe(one), key);
      const found = await admin<{ mark: string }>(
        'select records::text as mark from ops.api_events',
      );
      return found[0]?.mark;
    };
    const mark = await markOf('alpha');
    expect(mark).toMatch(/^\{-?\d{1,19}\}$/u);
    expect(await markOf('alpha')).toBe(mark);
    expect(await markOf('bravo')).not.toBe(mark);
    expect(await markOf('alpha', randomBytes(32))).not.toBe(mark);
  });

  it('an answer of more than a thousand keeps a thousand marks and the rest by number', async () => {
    const many = Array.from({ length: 1500 }, (_, index) => `task-${index}`);
    await signals(read('x', many, 'task-list'));
    const kept = await admin('select weight, cardinality(records) as marks from ops.api_events');
    expect(kept).toEqual([{ weight: 1500, marks: MOST_MARKS }]);
  });
});

/** Every right a standing role has in effect on a column of `ops` and `public`. */
const RIGHTS = `
  select r.rolname || ' ' || p.name || ' ' || c.oid::regclass || '.' || a.attname as held
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped,
         pg_roles r, (values ('select'), ('insert'), ('update'), ('references')) p (name)
   where n.nspname in ('ops', 'public') and c.relkind in ('r', 'p', 'v')
     and not r.rolsuper and r.rolname !~ '(_login|_lk|_fw)'
     and r.rolname ~ '^(ops_astro_|anon$|authenticated$|service_role$)'
     and has_column_privilege(r.oid, c.oid, a.attnum, p.name)`;

const ADDED = [
  'ops_astro_app insert ops.api_events.records',
  'ops_astro_app insert ops.api_events.what',
  // The backup reads every table whole (0045), and the forwarder this one (0047).
  'ops_astro_backup select ops.api_events.records',
  'ops_astro_backup select ops.api_events.what',
  'ops_astro_backup select ops.security_alert_log.scope',
  'ops_astro_forwarder insert ops.security_alert_log.scope',
  'ops_astro_forwarder select ops.api_events.records',
  'ops_astro_forwarder select ops.api_events.what',
  'ops_astro_forwarder select ops.security_alert_log.scope',
  // A member of the application role (20261214064900).
  'ops_astro_mail insert ops.api_events.records',
  'ops_astro_mail insert ops.api_events.what',
];

describe.skipIf(noDatabase)('the migration', () => {
  it('adds the four rights it names, takes none away, and leaves the rows as they were', async () => {
    const all = readMigrations('migrations').filter((one) => one.version <= MIGRATION);
    expect(all.at(-1)?.version).toBe(MIGRATION);
    const older = await createEmptyDatabase({ part: 'volumeright' });
    const ask = async (text: string) => await older.admin.execute<Record<string, unknown>>(text);
    try {
      const rights = async () => new Set((await ask(RIGHTS)).map((row) => String(row['held'])));
      await applyMigrations(older.admin, all.slice(0, -1));
      const before = await rights();
      await ask(`insert into ops.api_events (kind, scope, weight)
                   values ('export', '${'ab'.repeat(32)}', 9)`);
      await ask(`insert into ops.security_alert_log (kind) values ('export-volume')`);
      await applyMigrations(older.admin, all);
      const after = await rights();
      expect([...after].filter((one) => !before.has(one)).toSorted()).toEqual(ADDED);
      expect([...before].filter((one) => !after.has(one))).toEqual([]);
      const events = await ask('select weight, what, records from ops.api_events');
      expect(events).toEqual([{ weight: 9, what: null, records: null }]);
      const log = await ask('select kind, scope from ops.security_alert_log');
      expect(log).toEqual([{ kind: 'export-volume', scope: null }]);
    } finally {
      await older.drop();
    }
  }, 180_000);

  it('refuses a row whose kind, marks and number do not belong together, whoever writes it', async () => {
    const app = new Client(db.appUrl);
    const insert = async (...values: readonly unknown[]) =>
      await attempt(
        app,
        `insert into ops.api_events (kind, weight, what, records)
           values ($1, $2, $3, $4::text::bigint[])`,
        [...values],
      );
    const thousand = Array.from({ length: 1000 }, (_, index) => index);
    try {
      expect(await insert('export', 1000, 'task-list', `{${thousand.join(',')}}`)).toBe('ok');
      expect(await insert('export', 5, 'other-list', '{}')).toBe('ok');
      expect(await insert('export', 5, null, null)).toBe('ok');
      for (const row of [
        ['sign-in-failed', 1, 'task', '{1}'],
        ['export', 1, 'made-up', '{1}'],
        ['export', 1, 'task', null],
        ['export', 1, null, '{1}'],
        ['export', 1, 'task', '{1,2}'],
        ['export', 2, 'task', '{1,NULL}'],
        ['export', 1001, 'task-list', `{${[...thousand, 1000].join(',')}}`],
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one row after another, on one session
        expect(await insert(...row), String(row.slice(0, 3))).toBe('23514');
      }
    } finally {
      await app.end();
    }
  });

  it('lets the forwarder alone write and read the log’s scope, and only as a digest', async () => {
    const app = new Client(db.appUrl);
    const login = new Client(own().url);
    const insert = `insert into ops.security_alert_log (kind, scope) values ('export-volume', $1)`;
    const select = 'select scope from ops.security_alert_log';
    try {
      expect(await attempt(app, select)).toBe('42501');
      expect(await attempt(app, insert, ['ab'.repeat(32)])).toBe('42501');
      expect(await attempt(app, 'select what from ops.api_events')).toBe('42501');
      expect(await attempt(login, select), 'the login before it takes the role').toBe('42501');
      await login.query('set role ops_astro_forwarder');
      expect(await attempt(login, select)).toBe('ok');
      expect(await attempt(login, insert, ['ab'.repeat(32)])).toBe('ok');
      expect(await attempt(login, insert, ['a login'])).toBe('23514');
      expect(await attempt(login, 'update ops.security_alert_log set scope = null')).toBe('42501');
    } finally {
      await app.end();
      await login.end();
    }
  });
});
