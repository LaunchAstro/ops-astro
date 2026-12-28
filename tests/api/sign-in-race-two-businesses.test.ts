// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a login's businesses changing under a sign-in (#2717): a login made in a second business mid-sign-in gets no key, one removed is ended and reported once, and an abandon mid-call ends only its own session while the two-business error is still reported once
//
// #2717 race attack 4: a login's businesses changing under a sign-in, and an
// abandon against a business call (attack 2 is sign-in-race-concurrent). The API runs over pools of its own (four
// connections each), so two requests really are in the database together:
// where a case needs them to meet, each waits at the ending's lock until all
// have arrived, inside their own open transactions. Every interleaving is
// forced by a stop in the real path; nothing is timed by a sleep.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  ended,
  memberIn,
  OWN_PAGES,
  post,
  tokenFor,
  useSignInWorld,
  world,
  type Posted,
} from './sign-in-world.ts';
import {
  logouts,
  plain,
  refusalText,
  twoSignals,
  useRacePools,
  via,
} from './sign-in-race-pools.ts';

useSignInWorld('signinrace4');
useRacePools();

describe.skipIf(serverUrl === undefined)(
  'sign-in race: a login’s businesses change under a sign-in',
  () => {
    it('4. a second login row added in bravo after the lookup, before the business transaction: the sign-in commits after it, so no alpha key', async () => {
      const subject = `grows-${randomUUID()}`;
      await memberIn('alpha', subject);
      const session = randomUUID();
      let added = false;
      const answer = await post(
        'business',
        await tokenFor(subject, session),
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            if (added) return;
            added = true;
            await memberIn('bravo', subject);
          },
        }),
      );
      expect(added).toBe(true);
      expect(answer.status).toBeLessThan(500);
      expect(
        answer.body['key'],
        'a login committed into two businesses before the sign-in committed was answered a key',
      ).toBeUndefined();
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  'sign-in race: a login’s businesses change under a sign-in',
  () => {
    it('4. the bravo login row removed after the lookup saw two: the one refusal, ended once, alerted once, no 5xx; the next sign-in lands in alpha', async () => {
      const subject = `shrinks-${randomUUID()}`;
      await memberIn('alpha', subject);
      const bravo = await memberIn('bravo', subject);
      const session = randomUUID();
      let removed = false;
      const answer = await post(
        'business',
        await tokenFor(subject, session),
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            if (removed) return;
            removed = true;
            await world.db.admin.transaction(async (execute) => {
              await execute(
                'delete from public.person_logins where business_id = $1 and login_id = $2',
                [world.bravo, bravo.loginId],
              );
              await execute('delete from public.logins where business_id = $1 and id = $2', [
                world.bravo,
                bravo.loginId,
              ]);
            });
          },
        }),
      );
      expect(removed).toBe(true);
      expect(answer.status).toBe(401);
      expect(answer.text).toBe(await refusalText());
      expect(await ended(session)).toBe(true);
      expect(logouts()).toBe(1);
      expect(twoSignals()).toBe(1);
      const next = await post('business', await tokenFor(subject), {}, OWN_PAGES, '', plain());
      expect(next.body).toEqual({ answer: 'business', key: 'alpha' });
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  'sign-in race: a login’s businesses change under a sign-in',
  () => {
    it('4. an abandon committed between the lookup and the ending of a business call on one session of a login in two businesses: the data error is still alerted once', async () => {
      const subject = `twice-abandon-${randomUUID()}`;
      await memberIn('alpha', subject);
      await memberIn('bravo', subject);
      const session = randomUUID();
      const token = await tokenFor(subject, session);
      let abandoned: Posted | undefined;
      const answer = await post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            abandoned ??= await post('abandon', token, {}, OWN_PAGES, '', plain());
          },
        }),
      );
      expect(abandoned?.body).toEqual({ ok: true });
      expect(answer.status).toBe(401);
      expect(await ended(session)).toBe(true);
      expect(logouts(), 'the provider is asked once').toBe(1);
      expect(twoSignals(), 'the login in two businesses was never reported').toBe(1);
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  'sign-in race: a login’s businesses change under a sign-in',
  () => {
    it('4. an abandon committed between the lookup and the business transaction of a member’s call on the same session: no key', async () => {
      const subject = `abandon-member-${randomUUID()}`;
      await memberIn('alpha', subject);
      const session = randomUUID();
      const token = await tokenFor(subject, session);
      let abandoned: Posted | undefined;
      const answer = await post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            abandoned ??= await post('abandon', token, {}, OWN_PAGES, '', plain());
          },
        }),
      );
      expect(abandoned?.body).toEqual({ ok: true });
      expect([answer.status, answer.body['key']]).toEqual([401, undefined]);
      expect(answer.text).toBe(await refusalText());
      expect(logouts()).toBe(1);
    });

    it('4. an abandon of another session of the same login, mid-call: the call’s own session answers its key and is not ended', async () => {
      const subject = `abandon-other-${randomUUID()}`;
      await memberIn('alpha', subject);
      const [mine, other] = [randomUUID(), randomUUID()];
      const otherToken = await tokenFor(subject, other);
      let abandoned: Posted | undefined;
      const answer = await post(
        'business',
        await tokenFor(subject, mine),
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            abandoned ??= await post('abandon', otherToken, {}, OWN_PAGES, '', plain());
          },
        }),
      );
      expect(abandoned?.body).toEqual({ ok: true });
      expect(answer.body).toEqual({ answer: 'business', key: 'alpha' });
      expect([await ended(mine), await ended(other)]).toEqual([false, true]);
    });
  },
);
