// SPDX-License-Identifier: AGPL-3.0-only
//
// The alerts about clients' stored files and their scanner, end to end (#4004):
// the application appends the signal as the read or the clean-up that finds one
// does, its kind alone; the real forwarder raises one alert of that kind with
// the catalogue's words at the sink; and the operations view lists it for the
// business that operates the installation and for no other. Neither the row, nor
// the event, nor the view says which file, client or person it is about.
//
// Red before this change: the events table takes none of the kinds.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plainAlert } from '../../apps/api/alerts/catalogue.ts';
import { enrolCaller, type Caller } from '../acceptance/cast.ts';
import {
  bearer,
  call,
  createWorld,
  personPath,
  serverUrl,
  type World,
} from '../acceptance/world.ts';
import { pathOf } from './c55-operations-world.ts';
import { forwarderOn, sink, type AlertView } from './c55-security-alerts-world.ts';

let world: World;
let bravoOperator: Caller;

const alertsOf = async (token: string, businessKey: string): Promise<readonly AlertView[]> => {
  const answer = await call(
    world.api,
    personPath(businessKey, pathOf('operations.read')),
    { operationId: randomUUID() },
    bearer(token),
  );
  expect(answer.status).toBe(200);
  return answer.body['securityAlerts'] as readonly AlertView[];
};

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await createWorld('storedfilealert');
  bravoOperator = await enrolCaller(world.db, world.bravo, 'bravo', 'bravo-ops', {
    membership: true,
    actions: ['read'],
    collections: ['operations'],
  });
}, 120_000);

afterAll(async () => {
  await world?.close();
});

describe.skipIf(serverUrl === undefined)('the alerts about stored files', () => {
  it.each([
    ['stored-file-changed', /^A stored file is no longer the file that was checked/u],
    ['stored-file-stuck', /^A stored file that should be gone is still there after a day/u],
    ['stored-file-waiting', /^A file has waited over an hour to be checked/u],
    ['file-scanner-silent', /^The file scanner has not been seen for 15 minutes/u],
    ['file-scanner-signatures-old', /^The file scanner checks with signatures over 24 hours old/u],
  ] as const)(
    '%s goes out once, with its words and nothing of the file',
    async (kind, concerns) => {
      const { admin, app } = world.db;
      await app.withBusiness(world.alpha, (tx) =>
        tx.query('insert into ops.api_events (kind) values ($1)', [kind]),
      );
      const rows = await admin.execute<Record<string, unknown>>(
        'select * from ops.api_events where kind = $1',
        [kind],
      );
      expect(rows).toHaveLength(1);
      const { id: _id, at: _at, ...said } = rows[0] ?? {};
      // The kind, one event's weight, and no scope, event, record or command.
      expect(Object.values(said).filter((value) => value !== null && value !== '')).toEqual([
        kind,
        1,
      ]);

      const to = sink();
      await forwarderOn(admin, to).once();
      expect(to.events.map((event) => event.tags['alert'])).toStrictEqual([kind]);
      expect(to.events[0]?.message?.formatted).toBe(plainAlert(kind, 'staging').text);
      const shown = (await alertsOf(world.ada.token, 'alpha')).filter(
        (alert) => alert.kind === kind,
      );
      expect(shown).toHaveLength(1);
      expect(shown[0]?.concerns).toMatch(concerns);
      const sent = JSON.stringify([to.events, shown]);
      for (const id of [world.alpha, world.bravo, world.ada.personId])
        expect(sent).not.toContain(id);
      expect(await alertsOf(bravoOperator.token, 'bravo')).toStrictEqual([]);
      // Handled once: the next pass has nothing to say.
      await forwarderOn(admin, to).once();
      expect(to.events).toHaveLength(1);
    },
  );
});
