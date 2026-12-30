// SPDX-License-Identifier: AGPL-3.0-only
//
// The enquiry route through the hosted function itself (#3342), as the live app starts: without
// the settings there is no route; with them a signed message is recorded, on the environment's
// host alone. The local server mounts its hooks elsewhere, so only this shows the live one.

import { createHmac, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFunctionHandler } from '../../apps/api/function.ts';
import { Client, loginIn } from '../db/backup-identity.fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { BUSINESS_KEY, createApiFixture, ISSUER, type ApiFixture } from './fixture.ts';

const HOST = 'ops.example.test';
const KEY_ID = 'test/enquiry-function@1';
const key = randomBytes(24);
const HOOK = {
  ENQUIRY_HOOK_SECRET: `whsec_${key.toString('base64')}`,
  ENQUIRY_HOOK_BUSINESS: BUSINESS_KEY,
  ENQUIRY_HOOK_FORM: 'made-up-contact',
};

let fixture: ApiFixture | undefined;
let lookup: Awaited<ReturnType<typeof loginIn>> | undefined;

const handler = (more: Record<string, string> = {}) =>
  createFunctionHandler({
    ...fixture?.environment,
    DELEGATION_CREDENTIAL_KEY_ID: KEY_ID,
    DELEGATION_CREDENTIAL_KEYS: `${KEY_ID}:${randomBytes(32).toString('base64url')}`,
    DATABASE_URL: fixture?.db.appUrl,
    DATABASE_LOOKUP_URL: lookup?.url,
    GOTRUE_URL: ISSUER,
    SERVED_HOST: HOST,
    ...more,
  });

const blank = Object.fromEntries(
  ['landingPage', 'referrer', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'].map(
    (name) => [name, ''],
  ),
);

function message(host: string): Request {
  const raw = JSON.stringify({
    type: 'enquiry.received',
    data: {
      form: 'made-up-contact',
      enquiryId: 'enq_function_abc123',
      receivedAt: new Date().toISOString(),
      channel: 'form',
      name: 'Fay Function',
      email: 'fay@example.invalid',
      phone: '',
      business: 'Function Made Up',
      interest: '',
      howHeard: 'Other',
      message: 'Hello.',
      page: '/contact',
      source: 'direct',
      attribution: { ...blank, gclid: '', fbclid: '', landedAt: '' },
      answers: [],
    },
  });
  const id = 'enq_function_abc123_0123456789abcdef';
  const at = String(Math.floor(Date.now() / 1000));
  const mac = createHmac('sha256', key).update(`${id}.${at}.${raw}`).digest('base64');
  return new Request(`https://${host}/api/hooks/enquiries/${BUSINESS_KEY}`, {
    method: 'POST',
    headers: {
      host,
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': at,
      'webhook-signature': `v1,${mac}`,
    },
    body: raw,
  });
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the hosted function takes enquiries',
  () => {
    beforeAll(async () => {
      fixture = await createApiFixture('fnenquiry');
      lookup = await loginIn(fixture.db, 'ops_astro_lookup', 'enq');
      await fixture.db.admin.execute(
        `insert into public.actors (business_id, id, kind, active)
         select b.id, gen_random_uuid(), 'worker', true from public.businesses b
          where b.key = $1 and not exists
            (select 1 from public.actors a where a.business_id = b.id and a.kind = 'worker' and a.active)`,
        [BUSINESS_KEY],
      );
    }, 60_000);
    afterAll(async () => {
      await fixture?.drop();
      if (lookup === undefined) return;
      const cleanup = new Client(databaseUrlFromEnvironment() ?? '');
      await cleanup.query(`drop role if exists "${lookup.name}"`).finally(() => cleanup.end());
    });

    it('no settings, no route', async () => {
      expect((await handler()(message(HOST))).status).toBe(404);
    });

    it('with them, a signed message is recorded, and twice is once', async () => {
      const handle = handler(HOOK);
      const first = await handle(message(HOST));
      expect([first.status, await first.text()]).toEqual([200, '{"code":"RECORDED"}']);
      const again = await handle(message(HOST));
      expect([again.status, await again.text()]).toEqual([200, '{"code":"ALREADY_RECORDED"}']);
      expect((await handle(message('ops-a1b2c3d4e.vercel.app'))).status).toBe(421);
    });

    it('a bad setting stops the start, naming it', () => {
      expect(() => handler({ ...HOOK, ENQUIRY_HOOK_SECRET: 'whsec_short' })).toThrow(
        'ENQUIRY_HOOK_SECRET',
      );
    });
  },
);
