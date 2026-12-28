// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: signed-out live admission covers only an existing published public legal document and cannot receive private, unpublished, sibling or pinned evidence activity
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { PUBLIC_PREFIX, INSTALLATION_LEGAL_PREFIX } from '../../packages/core-wire/src/index.ts';
import { LIVE_AUDIENCE, LIVE_ISSUER } from '../../apps/api/live-realtime.ts';
import { createTokenWorld, handlerOf, HOST, type TokenWorld } from './live-token-world.ts';

let world: TokenWorld;
let handle: ReturnType<typeof handlerOf>;
const post = async (path: string) =>
  await handle(
    new Request(`https://${HOST}${path}`, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ topics: ['board', 'docs'] }),
    }),
  );
const route = `${PUBLIC_PREFIX}alpha/legal/privacy-policy/live/realtime`;

async function publication(document: string, published: boolean): Promise<void> {
  const body = 'Example published legal words';
  const digest = createHash('sha256').update(body).digest('hex');
  // Only the privacy policy carries its register and data classes.
  const policy = document === 'privacy-policy' ? ['[]', 'made-up'] : [null, null];
  await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
    await tx.query(
      `insert into public.legal_document_versions
      (business_id,id,document,version,body,body_digest,drafted_by_actor,
       approved_at,approved_by_actor,approved_digest,published_at,published_by_actor,
       register,register_digest,data_classes,data_classes_digest)
      values ($1,$2,$3,'1.0',$4,$5,$6,
        case when $7 then now() end,case when $7 then $6::uuid end,case when $7 then $5 end,
        case when $7 then now() end,case when $7 then $6::uuid end,
        $8::jsonb,$9,$8::jsonb,$9)`,
      [
        world.alpha,
        randomUUID(),
        document,
        body,
        digest,
        world.member.actorId,
        published,
        ...policy,
      ],
    );
  });
}

// eslint-disable-next-line max-lines-per-function -- public route and receive boundary in one disposable world.
describe.skipIf(databaseUrlFromEnvironment() === undefined)('public legal live admission', () => {
  beforeAll(async () => {
    world = await createTokenWorld('live_public_legal');
    await publication('privacy-policy', true);
    await publication('client-terms', false);
    await publication('breach-runbook', true);
    handle = handlerOf(world.settings());
  }, 240_000);
  afterAll(async () => {
    await world?.drop();
  });

  // Off until #3183's receiver role is on main: a token signed with the live key is one
  // the project key set holds, so a public token would be an `authenticated` API session.
  it('signed out gets no live token for a published document: the one refusal, no role', async () => {
    const response = await post(route);
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ code: 'NOT_FOUND' });
    expect(text).not.toContain('token');
  });

  it('draft, absent, private runbook, foreign business and pinned evidence are the same refusal', async () => {
    for (const path of [
      route.replace('privacy-policy', 'client-terms'),
      route.replace('privacy-policy', 'data-handling'),
      route.replace('privacy-policy', 'breach-runbook'),
      route.replace('alpha', 'missing'),
      `${route}?version=1.0`,
      `${route}?version=1.0&digest=ignored`,
    ]) {
      // eslint-disable-next-line no-await-in-loop -- each public refusal is checked independently.
      const response = await post(path);
      expect(response.status).toBe(404);
      // eslint-disable-next-line no-await-in-loop -- finish each response before the next request.
      expect(await response.json()).toEqual({ code: 'NOT_FOUND' });
    }
  });

  it('the installation address mints no live token either, even with its operator pointer set', async () => {
    const installation = `${INSTALLATION_LEGAL_PREFIX}privacy-policy/live/realtime`;
    await world.fixture.db.admin.execute('update ops.installation set operator_business_id=$1', [
      world.alpha,
    ]);
    try {
      const response = await post(installation);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ code: 'NOT_FOUND' });
    } finally {
      await world.fixture.db.admin.execute('update ops.installation set operator_business_id=null');
    }
  });

  it('the receive function accepts only the listed public document, never an internal or sibling topic', async () => {
    // The claims a public token would carry once #3183 names its receiver role.
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: LIVE_ISSUER,
      aud: LIVE_AUDIENCE,
      role: 'authenticated',
      sub: randomUUID(),
      iat: now,
      exp: now + 300,
      ops_live: {
        b: world.alpha,
        t: [`public-legal:${world.alpha}:privacy-policy`],
        public: true,
      },
    };
    await world.fixture.db.admin.transaction(async (execute) => {
      await execute("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims)]);
      const publicTopic = `public-legal:${world.alpha}:privacy-policy`;
      for (const topic of [
        publicTopic,
        `public-legal:${world.bravo}:privacy-policy`,
        `public-legal:${world.alpha}:client-terms`,
        `live:${world.alpha}:board`,
      ]) {
        // eslint-disable-next-line no-await-in-loop -- test each receiver judgement with the same claims.
        const [row] = await execute<{ ok: boolean }>(
          'select public.ops_live_may_receive($1) as ok',
          [topic],
        );
        expect(row?.ok).toBe(topic === publicTopic);
      }
    });
  });
});
