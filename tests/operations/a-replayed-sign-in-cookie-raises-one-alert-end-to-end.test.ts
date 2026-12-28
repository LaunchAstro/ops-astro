// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: one renewal-cookie-replayed signal through the real outbox (the events table's kind check) and forwarder raises one alert of that kind with the catalogue's words at the sink, listed for the operating business and no other
//
// The alert for a replayed renewable sign-in cookie, end to end: the API's
// real outbox records the `renewal-cookie-replayed` signal (the events table's
// check takes the kind), the real forwarder decodes it and raises one alert of
// that kind with the catalogue's words at the sink, and the operations view
// lists it for the business that operates the installation and for no other.

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plainAlert } from '../../apps/api/alerts/catalogue.ts';
import { createOutboxAlerts } from '../../apps/api/alerts/outbox.ts';
import { connectOutbox } from '../../packages/core-records/src/index.ts';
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
import { forwarderOn, ROOT, sink, type AlertView } from './c55-security-alerts-world.ts';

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
  world = await createWorld('replayalert');
  bravoOperator = await enrolCaller(world.db, world.bravo, 'bravo', 'bravo-ops', {
    membership: true,
    actions: ['read'],
    collections: ['operations'],
  });
}, 120_000);

afterAll(async () => {
  if (serverUrl === undefined) return;
  await world?.close();
});

describe.skipIf(serverUrl === undefined)('the renewal-cookie-replayed alert', () => {
  it('one renewal-cookie-replayed signal raises one alert of that kind, with the catalogue words, delivered to the sink and read by the operating business security alerts and by no other business', async () => {
    const outbox = connectOutbox(world.db.appUrl, { source: 'runtime' });
    try {
      const alerts = createOutboxAlerts({
        outbox,
        key: randomBytes(32),
        where: 'staging',
        root: ROOT,
      });
      alerts.observe({ kind: 'renewal-cookie-replayed' });
      await alerts.settled();
    } finally {
      await outbox.close();
    }
    const to = sink();
    await forwarderOn(world.db.admin, to).once();
    expect(to.events.map((event) => event.tags['alert'])).toStrictEqual([
      'renewal-cookie-replayed',
    ]);
    expect(to.events[0]?.message?.formatted).toBe(
      plainAlert('renewal-cookie-replayed', 'staging').text,
    );
    const shown = await alertsOf(world.ada.token, 'alpha');
    expect(shown.map((alert) => alert.kind)).toStrictEqual(['renewal-cookie-replayed']);
    expect(shown[0]?.concerns).toMatch(/^An old copy of a sign-in cookie was used and refused/u);
    expect(await alertsOf(bravoOperator.token, 'bravo')).toStrictEqual([]);
  });
});
