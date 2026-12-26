// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one database, its cases in order */
//
// #3999 in the forwarder: the count and the quiet time are the stored rows and
// the alert log, so a forwarder that starts anew goes on where the last one
// was, and each half works with the other's form from before the migration. The
// number before a case is the one it has in
// `tests/api/one-caller-reading-several-clients-raises-one-alert.test.ts`,
// where the rest run on a hand clock. Every name is made up.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SinkEvent } from '../../apps/api/alerts/sink.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { Client } from './backup-identity.fixture.ts';
import { ALERT, kinds, noDatabase, read, useVolume } from './read-volume-world.ts';

let db: FreshDatabase;
beforeAll(async () => {
  if (!noDatabase) db = await createFreshDatabase({ part: 'volumefw' });
}, 180_000);
afterAll(async () => await db?.drop());
const { admin, forwarder, later, own, pass, rows, signals } = useVolume(() => db);

/** A read's row as an API from before the migration writes it, on the application's own login. */
async function older(weight: number): Promise<void> {
  const app = new Client(db.appUrl);
  try {
    await app.query(
      'insert into ops.api_events (kind, scope, weight, event) values ($1, $2, $3, $4::text::jsonb)',
      ['export', 'ab'.repeat(32), weight, null],
    );
  } finally {
    await app.end();
  }
}

describe.skipIf(noDatabase)('the count in the forwarder', () => {
  it('1: a page left open for an hour is a few records, however many rows it wrote', async () => {
    const list = Array.from({ length: 80 }, (_, index) => `task-${index}`);
    for (let round = 0; round < 20; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one refresh after another
      await signals(read('x', list, 'task-list'), read('x', ['task-0'], 'task'));
      // oxlint-disable-next-line no-await-in-loop
      await later(3);
    }
    expect(await pass()).toEqual([]);
  });

  it('5: a client outside the hour is out of the count', async () => {
    await signals(read('x', ['c1']));
    await later(5);
    await signals(read('x', ['c2']));
    await later(57);
    await signals(read('x', ['c3']));
    expect(await pass()).toEqual([]);
    await signals(read('x', ['c4']));
    expect(await pass()).toEqual([ALERT]);
  });

  it('10: two callers, and one caller in two businesses, are never added together', async () => {
    await signals(
      read('x', ['c1', 'c2']),
      read('y', ['c3', 'c4']),
      read('x', ['c3', 'c4'], 'questionnaire-answers', 'bravo'),
    );
    expect(await pass()).toEqual([]);
  });

  it('rows are cleared past the hour as before, whether or not a line reads them', async () => {
    const lists = [read('x', ['t1', 't2'], 'task-list'), read('x', ['t1'], 'task')];
    await signals(read('x', ['c1']), ...lists);
    await pass();
    expect(await rows('ops.api_events')).toBe(3);
    await later(61);
    expect(await pass(), 'none is dropped uncounted').toEqual([]);
    expect(await rows('ops.api_events')).toBe(0);
  });
});

describe.skipIf(noDatabase)('the quiet time in the forwarder', () => {
  it('7 and 8: a caller who has rung hides neither another caller nor another kind', async () => {
    await signals(read('x', ['c1', 'c2', 'c3']));
    expect(await pass()).toEqual([ALERT]);
    await signals(read('x', ['c4', 'c5', 'c6']));
    expect(await pass(), 'the same caller, the same kind').toEqual([]);
    await signals(read('y', ['c1', 'c2', 'c3']));
    expect(await pass(), 'another caller').toEqual([ALERT]);
    await signals(read('x', ['c1', 'c2', 'c3', 'c4', 'c5'], 'client-record'));
    expect(await pass(), 'another kind').toEqual([ALERT]);
  });

  it('9: the same caller and kind raise nothing for a day, and one alert after it', async () => {
    const ten = Array.from({ length: 10 }, (_, index) => `more-${index}`);
    await signals(read('x', ['c1', 'c2', 'c3']));
    expect(await pass()).toEqual([ALERT]);
    await later(23 * 60 + 58);
    await signals(read('x', ten));
    expect(await pass()).toEqual([]);
    await later(3);
    await signals(read('x', ten.slice(0, 1)));
    expect(await pass(), 'the last hour’s are still there to count').toEqual([ALERT]);
  });

  it('15: a forwarder that starts anew goes on from the rows and the log', async () => {
    await signals(read('x', ['c1', 'c2']));
    expect(await pass()).toEqual([]);
    await signals(read('x', ['c3']));
    expect(await pass(), 'counted by a second forwarder').toEqual([ALERT]);
    await signals(read('x', ['c4', 'c5', 'c6']));
    expect(await pass(), 'kept quiet by a third').toEqual([]);
  });

  it('two forwarders at once raise one alert', async () => {
    await signals(read('x', ['c1', 'c2', 'c3']));
    const sent: SinkEvent[] = [];
    await Promise.all([forwarder(sent, 0).once(), forwarder(sent, 1).once()]);
    expect(kinds(sent)).toEqual([ALERT]);
    expect(await rows('ops.security_alert_log')).toBe(1);
  });
});

describe.skipIf(noDatabase)('each half with the other’s older form', () => {
  it('16: rows of an older API count for nothing, are said once in the log, and break nothing', async () => {
    const lines = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await older(4000);
      await older(4000);
      const sent: SinkEvent[] = [];
      const one = forwarder(sent);
      await one.once();
      await one.once();
      await signals(read('x', ['c1', 'c2', 'c3']));
      await one.once();
      expect(kinds(sent), 'the new rows alone').toEqual([ALERT]);
      expect(lines.mock.calls).toEqual([
        [expect.stringContaining('reads arrive without a kind this version knows')],
      ]);
      expect(await rows('ops.api_events'), 'kept as any other within the hour').toBe(2);
      await later(61);
      expect(await pass()).toEqual([]);
      expect(await rows('ops.api_events')).toBe(0);
    } finally {
      lines.mockRestore();
    }
  });

  it('an older forwarder reads, counts and clears the rows this API writes, and logs its alert', async () => {
    await signals(read('x', ['c1', 'c2']), { kind: 'secret-scan-failed' });
    // The statements of the forwarder from before the migration, on its own login.
    await own().database.transaction(async (execute) => {
      await execute('set local role ops_astro_forwarder');
      const page = await execute<{ id: string; kind: string; weight: number }>(
        `select id, kind, scope, weight, event, at, at::text as at_key from ops.api_events
          where (at, id) > ($1::text::timestamptz, $2::bigint) order by at, id limit $3`,
        ['-infinity', '0', 500],
      );
      const counted = page.map((row) => [row.kind, row.weight]);
      expect(counted).toEqual([
        ['export', 2],
        ['secret-scan-failed', 1],
      ]);
      await execute(
        `with kept as (insert into ops.api_alerts (id, kind)
           select id, kind from unnest($1::text[], $2::text[]) with ordinality as a(id, kind, n)
           order by n on conflict (id) do nothing returning kind)
         insert into ops.security_alert_log (kind) select kind from kept`,
        [['a'.repeat(32)], ['secret-scan-failed']],
      );
      const ids = page.map((row) => row.id);
      await execute('delete from ops.api_events where id = any($1::bigint[])', [ids]);
    });
    expect(await admin('select kind, scope from ops.security_alert_log')).toEqual([
      { kind: 'secret-scan-failed', scope: null },
    ]);
    expect(await rows('ops.api_events')).toBe(0);
  });

  it('an API ahead of the migration loses its reads alone, and says so; every other signal arrives', async () => {
    const lines = vi.spyOn(console, 'error').mockImplementation(() => {});
    await admin('alter table ops.api_events rename column records to not_there_yet');
    try {
      await signals(read('x', ['c1']), { kind: 'secret-scan-failed' });
      const arrived = await admin('select kind from ops.api_events');
      expect(arrived).toEqual([{ kind: 'secret-scan-failed' }]);
      expect(lines.mock.calls.flat().join(' ')).toContain('the outbox did not take an event');
    } finally {
      await admin('alter table ops.api_events rename column not_there_yet to records');
      lines.mockRestore();
    }
  });
});
