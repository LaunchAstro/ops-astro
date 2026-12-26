// SPDX-License-Identifier: AGPL-3.0-only
//
// What the two-factor bar rests on (Q165): `preference.read` tells a team
// member whether the login they signed in with has a verified second factor,
// and `twoFactor.putAwayOn` keeps the day they put the bar away. That a client
// is told nothing is preference-write-client-user.test.ts's.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  recordFactorEnrolled,
  recordFactorRemoved,
  recordFactorVerified,
} from '../../packages/core-records/src/index.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { insertLogin, insertMapping } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { tokenFor } from './fixture.ts';
import {
  adaToken,
  benToken,
  call,
  fixture,
  read,
  save,
  usePreferencesWorld,
} from './preferences-world.ts';

const told = async (token: string): Promise<Readonly<Record<string, unknown>>> => {
  const { status, body } = await call('preference.read', {}, token);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the two-factor bar, on the server',
  () => {
    usePreferencesWorld('twofactorbar');

    it('tells a team member whether the login they signed in with has a second factor, and nobody else', async () => {
      const eve = await enrol(fixture.db.app, fixture.business, 'Eve Factor');
      const other = `eve-other-${randomUUID()}`;
      const factor = { provider: 'supabase', providerFactorId: `factor-${randomUUID()}` };
      const { subject } = eve.presented;
      const issued = await fixture.db.app.withBusiness(fixture.business, async (tx) => {
        await grantTo(tx, eve, 'read');
        // A second login of the same person: it holds none of the first one's factor (#2422).
        await insertMapping(tx, await insertLogin(tx, other), eve.personId, eve.actorId);
        return await recordFactorEnrolled(tx, { personId: eve.personId, subject, ...factor });
      });
      const first = await tokenFor(subject);
      const second = await tokenFor(other);
      expect((await told(first))['secondFactor'], 'enrolled, not verified').toBe(false);

      const held = { personId: eve.personId, factorId: issued.id, subject };
      await fixture.db.app.withBusiness(
        fixture.business,
        async (tx) => await recordFactorVerified(tx, held),
      );
      const verified = await told(await tokenFor(subject, { secondFactor: true }));
      expect(Object.keys(verified).toSorted()).toStrictEqual(['ok', 'preferences', 'secondFactor']);
      expect(verified['secondFactor']).toBe(true);
      expect(JSON.stringify(verified)).not.toContain(factor.providerFactorId);
      expect((await told(second))['secondFactor'], 'the other login').toBe(false);
      expect((await told(adaToken))['secondFactor'], 'another person').toBe(false);

      await fixture.db.app.withBusiness(
        fixture.business,
        async (tx) => await recordFactorRemoved(tx, held),
      );
      expect((await told(first))['secondFactor'], 'removed').toBe(false);
    });

    it('keeps the day the two-factor bar was put away, and takes nothing but a day', async () => {
      expect((await save('twoFactor.putAwayOn', '2026-12-28', benToken)).status).toBe(200);
      expect((await read(benToken))['twoFactor.putAwayOn']).toBe('2026-12-28');
      for (const value of ['', 'for good', '2026-13-01', '9999', 20261228, true, null]) {
        // oxlint-disable-next-line no-await-in-loop -- one refused save after another
        const refused = await save('twoFactor.putAwayOn', value, benToken);
        expect(refused.status, JSON.stringify(value)).not.toBe(200);
      }
      expect((await read(benToken))['twoFactor.putAwayOn']).toBe('2026-12-28');
    });
  },
);
