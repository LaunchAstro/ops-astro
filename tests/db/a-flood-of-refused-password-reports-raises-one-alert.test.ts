// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: the sign-in page's reports through the real outbox and forwarder: a flood over several instances and addresses raises one alert in 15 minutes, five refusals for one address still raise it, the API's own failures keep theirs, two forwarders send one, and the new read right is the forwarder's alone
// #1452: the page's reports of refused passwords, through the function entries
// that stand for API instances, the real outbox and the real forwarder. A flood
// over several instances and many addresses raises one alert in 15 minutes, five
// refusals for one address still raise it, the failures the API saw itself keep
// their own, two forwarders at once send one, and an API ahead of the migration
// that takes the signal answers the page as it always does.

import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutboxAlerts } from '../../apps/api/alerts/outbox.ts';
import type { SinkEvent } from '../../apps/api/alerts/sink.ts';
import { createFunctionHandler } from '../../apps/api/function.ts';
import { REPORT_SLOTS } from '../../apps/api/refused-password-room.ts';
import { createForwarder } from '../../apps/forwarder/forward.ts';
import {
  connectAsAdmin,
  connectOutbox,
  type AdminConnection,
} from '../../packages/core-records/src/index.ts';
import { serveTestKeySet, type ServedKeySet } from '../support/sign-in.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { createEmptyDatabase, databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createApiFixture, ISSUER, type ApiFixture } from '../api/fixture.ts';
import { Client, loginIn } from './backup-identity.fixture.ts';

const HOST = 'ops.example.test';
const ROOT = resolve(import.meta.dirname, '../..');
const KEY = randomBytes(32);
const KEY_ID = 'test/refused-flood@1';
const ALERT = 'refused-passwords';

let fixture: ApiFixture;
let keySet: ServedKeySet;
let logins: { url: string; name: string }[] = [];
let forwarders: AdminConnection[] = [];

const admin = async <T = Record<string, unknown>>(text: string): Promise<readonly T[]> =>
  await fixture.db.admin.execute<T>(text);
const count = async (): Promise<number> =>
  (await admin<{ n: number }>('select count(*)::int as n from ops.api_events'))[0]?.n ?? -1;

function instance() {
  return createFunctionHandler({
    ...fixture.environment,
    DELEGATION_CREDENTIAL_KEY_ID: KEY_ID,
    DELEGATION_CREDENTIAL_KEYS: `${KEY_ID}:${randomBytes(32).toString('base64url')}`,
    DATABASE_URL: fixture.db.appUrl,
    DATABASE_LOOKUP_URL: logins[0]?.url,
    GOTRUE_URL: ISSUER,
    SUPABASE_KEY_SET_URL: keySet.url,
    SERVED_HOST: HOST,
    OPS_ENVIRONMENT: 'staging',
    ALERT_SCOPE_KEY: KEY.toString('hex'),
    RECOVERY_BUSINESS_KEYS: 'none',
  });
}

/** The page's report, as it posts it; an instance answers once its rows are in. */
async function report(to: ReturnType<typeof instance>, email: string): Promise<void> {
  const answer = await to(
    new Request(`https://${HOST}/api/session/refused`, {
      method: 'POST',
      headers: {
        host: HOST,
        'content-type': 'application/json',
        'x-ops-astro-csrf': '1',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ email }),
    }),
  );
  expect(answer.status).toBe(204);
  expect(await answer.text()).toBe('');
}

function forwarder(sent: SinkEvent[], database = forwarders[0]) {
  if (database === undefined) throw new Error('no forwarder login');
  return createForwarder({
    database,
    send: (event) => Promise.resolve(void sent.push(event)),
    where: 'staging',
    root: ROOT,
  });
}

const kinds = (sent: readonly SinkEvent[]) => sent.map((event) => event.tags['alert']);
/** Every row and every raise `minutes` older: what a wait of that long leaves. */
const later = async (minutes: number): Promise<void> => {
  await admin(`update ops.api_events set at = at - interval '${minutes} minutes'`);
  await admin(`update ops.security_alert_log set at = at - interval '${minutes} minutes'`);
};

async function flood(over: readonly ReturnType<typeof instance>[], addresses: number) {
  for (let n = 0; n < addresses; n += 1) {
    const at = over[n % over.length];
    // oxlint-disable-next-line no-await-in-loop -- in turn, spread over the instances
    if (at !== undefined) await report(at, `flood-${n}@example.test`);
  }
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('reports of refused passwords', () => {
  beforeAll(async () => {
    fixture = await createApiFixture('refusedflood');
    keySet = await serveTestKeySet();
    logins = [
      await loginIn(fixture.db, 'ops_astro_lookup', 'lk'),
      await loginIn(fixture.db, 'ops_astro_forwarder', 'fw'),
    ];
    forwarders = [0, 1].map(() => connectAsAdmin(logins[1]?.url ?? '', { source: 'forwarder' }));
  }, 180_000);

  beforeEach(async () => {
    await admin('truncate ops.api_events, ops.api_alerts, ops.security_alert_log');
  });

  afterAll(async () => {
    await Promise.all(forwarders.map(async (one) => await one.close()));
    await keySet?.close();
    await fixture?.drop();
    const cleanup = new Client(databaseUrlFromEnvironment() ?? '');
    const drops = logins.map(({ name }) => cleanup.query(`drop role if exists "${name}"`));
    await Promise.all(drops).finally(() => cleanup.end());
  });

  floodCases();
  besideCases();
  orderCases();
  rightCases();
});

function floodCases() {
  it('a flood over three instances and many addresses raises one alert in 15 minutes, and one in the next', async () => {
    const over = [instance(), instance(), instance()];
    const sent: SinkEvent[] = [];
    const forward = forwarder(sent);
    await flood(over, 1_500);
    await forward.once();
    await forward.once();
    expect(kinds(sent)).toEqual([ALERT]);
    await later(14);
    await flood([instance(), instance()], 1_500);
    await forward.once();
    expect(kinds(sent), 'still inside the 15 minutes').toEqual([ALERT]);
    await later(1);
    await flood([instance()], 1_500);
    await forward.once();
    await forward.once();
    expect(kinds(sent)).toEqual([ALERT, ALERT]);
  }, 120_000);

  it('writes no more rows for one instance than its slots may pass', async () => {
    await flood([instance()], 3_000);
    expect(await count()).toBeLessThanOrEqual(REPORT_SLOTS * 5);
  }, 60_000);

  it('two forwarders at once send one alert', async () => {
    const one = instance();
    for (let n = 0; n < 5; n += 1) await report(one, 'mia@example.test'); // oxlint-disable-line no-await-in-loop -- in turn
    const sent: SinkEvent[] = [];
    await Promise.all(forwarders.map(async (each) => await forwarder(sent, each).once()));
    await flood([instance()], 1_500);
    await Promise.all(forwarders.map(async (each) => await forwarder(sent, each).once()));
    expect(kinds(sent)).toEqual([ALERT]);
    expect(await admin('select kind from ops.security_alert_log')).toHaveLength(1);
  }, 60_000);
}

function besideCases() {
  it('five refusals for one address over two instances raise the alert; four, or five addresses once each, do not', async () => {
    const [a, b] = [instance(), instance()];
    const sent: SinkEvent[] = [];
    for (let n = 0; n < 5; n += 1) await report(a, `person-${n}@example.test`); // oxlint-disable-line no-await-in-loop -- in turn
    for (const to of [a, b, a, b]) await report(to, 'mia@example.test'); // oxlint-disable-line no-await-in-loop -- in turn
    await forwarder(sent).once();
    expect(kinds(sent)).toEqual([]);
    expect(JSON.stringify(await admin('select * from ops.api_events'))).not.toContain('mia');
    await report(b, 'MIA@example.test');
    await forwarder(sent).once();
    expect(kinds(sent)).toEqual([ALERT]);
  });

  it('failures the API saw itself raise their own alert while a flood holds the page’s', async () => {
    const sent: SinkEvent[] = [];
    await flood([instance(), instance()], 1_500);
    await forwarder(sent).once();
    const outbox = connectOutbox(fixture.db.appUrl, { source: 'runtime' });
    const alerts = createOutboxAlerts({ outbox, key: KEY, where: 'staging', root: ROOT });
    for (let n = 0; n < 5; n += 1)
      alerts.observe({ kind: 'sign-in-failed', business: 'alpha', person: 'mia' });
    await alerts.settled();
    await outbox.close();
    await forwarder(sent).once();
    expect(kinds(sent)).toEqual([ALERT, 'sign-in-failures']);
  }, 60_000);
}

function orderCases() {
  it('an API ahead of the migration answers the page as before and logs the fault', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const definition = await admin<{ text: string }>(
      `select pg_get_constraintdef(oid) as text from pg_constraint where conname = 'api_events_kind_check'`,
    );
    const now = String(definition[0]?.text);
    const before = now.replace(", 'password-refused'::text", '');
    expect(before).not.toBe(now);
    const put = async (text: string) => {
      await admin('alter table ops.api_events drop constraint api_events_kind_check');
      await admin(`alter table ops.api_events add constraint api_events_kind_check ${text}`);
    };
    await put(before);
    try {
      await report(instance(), 'mia@example.test');
      expect(await count()).toBe(0);
      expect(logged.mock.calls.flat().join(' ')).toContain('the outbox did not take an event');
      expect(logged.mock.calls.flat().join(' ')).not.toContain('mia');
    } finally {
      await put(now);
      logged.mockRestore();
    }
  });

  it('a forwarder ahead of the migration still makes its passes', async () => {
    await admin('revoke select (kind) on ops.security_alert_log from ops_astro_forwarder');
    try {
      await admin(`insert into ops.api_events (kind) values ('secret-scan-failed')`);
      const sent: SinkEvent[] = [];
      await forwarder(sent).once();
      expect(kinds(sent)).toEqual(['secret-scan-failed']);
    } finally {
      await admin('grant select (kind) on ops.security_alert_log to ops_astro_forwarder');
    }
  });
}

/** The standing roles; a login some suite makes on this server for itself is none of them. */
const STANDING = `not r.rolsuper and r.rolname !~ '(_login|_lk|_fw)'
  and r.rolname ~ '^(ops_astro_|anon$|authenticated$|service_role$)'`;

/** Every right a standing role has in effect on a table or column of `ops` and `public`. */
const RIGHTS = `
  with relation as (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     where n.nspname in ('ops', 'public') and c.relkind in ('r', 'p', 'v'))
  select r.rolname || ' ' || p.name || ' ' || c.oid::regclass || '.' || a.attname as held
    from relation c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped,
         pg_roles r, (values ('select'), ('insert'), ('update'), ('references')) p (name)
   where ${STANDING} and has_column_privilege(r.oid, c.oid, a.attnum, p.name)
  union all
  select r.rolname || ' ' || p.name || ' ' || c.oid::regclass
    from relation c, pg_roles r, (values ('delete'), ('truncate'), ('trigger')) p (name)
   where ${STANDING} and has_table_privilege(r.oid, c.oid, p.name)`;

function rightCases() {
  it('the alert log’s kind is read by the forwarder, the application with the mail role in it, and the backup, and by no other role', async () => {
    const held = await admin<{ held: string }>(
      `select r.rolname || ' ' || a.attname as held from pg_roles r, pg_attribute a
        where a.attrelid = 'ops.security_alert_log'::regclass and a.attnum > 0 and ${STANDING}
          and has_column_privilege(r.oid, a.attrelid, a.attnum, 'select') order by 1`,
    );
    expect(held.map((row) => row.held)).toEqual([
      'ops_astro_app at',
      'ops_astro_app kind',
      // The backup reads every table whole (0045).
      'ops_astro_backup at',
      'ops_astro_backup kind',
      'ops_astro_backup seq',
      'ops_astro_forwarder at',
      'ops_astro_forwarder kind',
      // A member of the application role (20261214064900), so it reads what that reads.
      'ops_astro_mail at',
      'ops_astro_mail kind',
    ]);
  });

  it('the migration adds one right to one role, the forwarder’s reading of that kind, and takes none away', async () => {
    const MIGRATION = '20261223070000_api_events_password_refused';
    const all = readMigrations('migrations').filter((one) => one.version <= MIGRATION);
    expect(all.at(-1)?.version).toBe(MIGRATION);
    const db = await createEmptyDatabase({ part: 'refusedright' });
    try {
      const rights = async () =>
        (await db.admin.execute<{ held: string }>(RIGHTS)).map((row) => row.held);
      await applyMigrations(db.admin, all.slice(0, -1));
      const before = new Set(await rights());
      await applyMigrations(db.admin, all);
      const after = new Set(await rights());
      expect([...after].filter((one) => !before.has(one))).toEqual([
        'ops_astro_forwarder select ops.security_alert_log.kind',
      ]);
      expect([...before].filter((one) => !after.has(one))).toEqual([]);
    } finally {
      await db.drop();
    }
  }, 180_000);
}
