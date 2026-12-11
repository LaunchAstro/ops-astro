// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { PUBLIC_PREFIX, INSTALLATION_LEGAL_PREFIX } from '../../packages/core-wire/src/index.ts';
import { createTokenWorld, handlerOf, opened, HOST, type TokenWorld } from './live-token-world.ts';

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
  await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
    await tx.query(
      `insert into public.legal_document_versions
      (business_id,id,document,version,body,body_digest,drafted_by_actor,
       approved_at,approved_by_actor,approved_digest,published_at,published_by_actor)
      values ($1,$2,$3,'1.0',$4,$5,$6,
        case when $7 then now() end,case when $7 then $6::uuid end,case when $7 then $5 end,
        case when $7 then now() end,case when $7 then $6::uuid end)`,
      [world.alpha, randomUUID(), document, body, digest, world.member.actorId, published],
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

  it('signed out receives only the already public document, ignoring requested private topics', async () => {
    const response = await post(route);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as { token: string; topics: unknown };
    const token = opened(body.token, world.key.publicJwk);
    expect(token.signed).toBe(true);
    expect(token.claims.role).toBe('ops_astro_live_receiver');
    expect(body.topics).toEqual({ legal: [`public-legal:${world.alpha}:privacy-policy`] });
    expect(token.claims.ops_live).toEqual({
      b: world.alpha,
      t: [`public-legal:${world.alpha}:privacy-policy`],
      public: true,
    });
    expect(token.claims.exp - token.claims.iat).toBe(300);
    expect(JSON.stringify(token.claims)).not.toContain(world.member.personId);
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

  it('the installation address follows only its operator pointer, with no fallback to another publication', async () => {
    const installation = `${INSTALLATION_LEGAL_PREFIX}privacy-policy/live/realtime`;
    const pointer = async (business: string | null) =>
      await world.fixture.db.admin.execute('update ops.installation set operator_business_id=$1', [
        business,
      ]);
    await pointer(null);
    expect((await post(installation)).status).toBe(404);
    await pointer(world.bravo);
    expect((await post(installation)).status).toBe(404);
    await pointer(world.alpha);
    try {
      const response = await post(installation);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { topics: unknown };
      expect(body.topics).toEqual({ legal: [`public-legal:${world.alpha}:privacy-policy`] });
      expect((await post(`${installation}?digest=ignored`)).status).toBe(404);
    } finally {
      await pointer(null);
    }
  });

  it('the receive function accepts only the listed public document, never an internal or sibling topic', async () => {
    const response = await post(route);
    const body = (await response.json()) as { token: string };
    const { claims } = opened(body.token, world.key.publicJwk);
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
