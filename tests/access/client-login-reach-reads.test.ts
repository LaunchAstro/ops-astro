// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: An enrolled client login reaches its own onboarding reads and session rows only, refuses unrelated writes and receives no live token (#2742)
/* eslint-disable max-lines-per-function -- each walk keeps its steps in one place */
//
// #2742: an enrolled client login reads what its four onboarding pages need
// (its brand voice questionnaire, References, website form and Scaling Roadmap
// results) at its own client, and its own session's rows, and nothing else.
// Every other read on the surface is refused it, with a body that names its
// own client, so the refusal is authority's and not an empty body's. The live
// Realtime mint gives it no token for any topic: a client login never holds a
// project-wide authenticated token. Made-up data, a disposable database.

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mintLiveToken } from '../../apps/api/live-realtime.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/index.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/index.ts';
import { grantTo } from '../commands/fixture.ts';
import type { CommandName } from '../../packages/core-wire/src/surface.ts';
import {
  asIn,
  asLogin,
  codeOf,
  enrol,
  invitedLogin,
  noDatabase,
  ownerOf,
  placed,
  readAs,
  signedIn,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';

useClientLoginWorld();

/** The reads the four onboarding pages make, each answered at the login's own client only. */
const PAGE_READS: ReadonlySet<CommandName> = new Set<CommandName>([
  'questionnaire.get',
  'reference.list',
  'reference.sign_read',
  'client.ai_permission',
]);

/**
 * The client book, which by design answers an outside party the names of the clients its grants
 * reach (`client-reads.ts`): for a client login, its own client alone, pinned below.
 */
const OWN_BOOK: CommandName = 'client.list';

/** The login's own session: what it may do here, and the rows that are its own person's. */
const SESSION_READS: ReadonlySet<CommandName> = new Set(
  COMMAND_SURFACE.filter(
    (row) =>
      row.kind === 'read' && (row.authorisedOn === 'self' || row.name === 'session.capabilities'),
  ).map((row) => row.name),
);

/** A seated client login of a fresh client in business alpha. */
async function seated(): Promise<{
  readonly at: Awaited<ReturnType<typeof placed>>;
  readonly login: Awaited<ReturnType<typeof signedIn>>;
}> {
  const at = await placed();
  const { invitationId, token } = await invitedLogin(at);
  expect((await enrol(token)).status).toBe(200);
  return { at, login: await signedIn(invitationId, at.business) };
}

/** A task the business's owner makes, so a read naming it is refused for authority, not absence. */
async function aTask(business: string): Promise<string> {
  const owner = ownerOf(business);
  await w.db.app.withBusiness(business, async (tx) => await grantTo(tx, owner, 'write'));
  const made = await asIn(owner, business, 'task.create', {
    fields: { title: 'A made-up task' },
  });
  if (isCommandRefusal(made)) throw new Error(`task.create refused ${made.code}`);
  return made.recordId ?? '';
}

/** Every field a read might name a record by, each naming the login's own client or a task of its business. */
const namedBody = (clientId: string, taskId: string): Readonly<Record<string, unknown>> => ({
  clientId,
  recordId: clientId,
  id: clientId,
  taskId,
  referenceId: randomUUID(),
});

describe.skipIf(noDatabase)('an enrolled client login, outside its onboarding pages', () => {
  it('is refused every read but its pages’ own and its session’s, empty or naming its client', async () => {
    const { at, login } = await seated();
    const task = await aTask(at.business);
    const reads = COMMAND_SURFACE.filter(
      (row) =>
        row.kind === 'read' &&
        row.name !== OWN_BOOK &&
        !PAGE_READS.has(row.name) &&
        !SESSION_READS.has(row.name),
    );
    expect(reads.length).toBeGreaterThan(40);
    const applied: string[] = [];
    for (const row of reads) {
      for (const body of [{}, namedBody(at.clientId, task)]) {
        // eslint-disable-next-line no-await-in-loop -- one attempt at a time
        const answer = await readAs(login, at.business, row.name, body);
        if (!isCommandRefusal(answer)) applied.push(`${row.name} ${JSON.stringify(body)}`);
      }
    }
    expect(applied).toStrictEqual([]);
  });

  it('reads in the client book its own client alone, by the name it already holds', async () => {
    const { at, login } = await seated();
    await placed();
    await placed(w.bravo);
    const book = await readAs(login, at.business, OWN_BOOK, {});
    expect(book).toStrictEqual({
      ok: true,
      clients: [{ clientId: at.clientId, name: expect.any(String) }],
    });
  });

  it("is answered its pages' reads at its own client, and refused them at a neighbour's", async () => {
    const { at, login } = await seated();
    const neighbour = await placed();
    for (const read of ['questionnaire.get', 'reference.list', 'client.ai_permission'] as const) {
      // eslint-disable-next-line no-await-in-loop -- one read at a time
      const own = await readAs(login, at.business, read, { clientId: at.clientId });
      // eslint-disable-next-line no-await-in-loop
      const other = await readAs(login, at.business, read, { clientId: neighbour.clientId });
      expect(codeOf(own), `${read} own`).toBe('applied');
      expect(codeOf(other), `${read} neighbour`).not.toBe('applied');
      expect(JSON.stringify(other)).not.toContain(neighbour.address);
    }
  });

  it('is refused a comment on a task of its business, for the team or the client, and nothing is written', async () => {
    const { at, login } = await seated();
    const task = await aTask(at.business);
    const comment = async (audience: string): Promise<Readonly<Record<string, unknown>>> => {
      const [row] = await w.db.admin.execute<{ revision: string }>(
        `select revision from public.records where id = $1`,
        [task],
      );
      return { recordId: task, expectedRevision: Number(row?.revision), body: 'A note', audience };
    };
    for (const audience of ['internal', 'external']) {
      // eslint-disable-next-line no-await-in-loop -- one attempt at a time
      const body = await comment(audience);
      // eslint-disable-next-line no-await-in-loop
      const commented = await asLogin(login, at.business, 'task.comment', body);
      // Refused for authority: an external party not standing on the task, not for its body.
      expect(['SCOPE_NOT_GRANTED', 'NOT_FOUND'], audience).toContain(codeOf(commented));
    }
    // The same body from the business's owner, granted comment, applies: only authority stood between.
    const owner = ownerOf(at.business);
    await w.db.app.withBusiness(at.business, async (tx) => await grantTo(tx, owner, 'comment'));
    const owned = await asIn(owner, at.business, 'task.comment', {
      ...(await comment('internal')),
    });
    expect(codeOf(owned)).toBe('applied');
    const moved = await w.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from audit_events where actor_id = $1 and outcome = 'applied'`,
      [login.actorId],
    );
    expect(moved[0]?.n).toBe(0);
  });

  it('is minted no live Realtime token, for the board, a task or a conversation of its business', async () => {
    const { at, login } = await seated();
    const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
      format: 'jwk',
    });
    const live = {
      minting: {
        key: { ...jwk, kid: `ops-live-test-${randomUUID().slice(0, 8)}`, alg: 'ES256' as const },
        url: 'wss://realtime.example.test/realtime/v1',
        apiKey: 'sb_publishable_example',
      },
    };
    const task = await aTask(at.business);
    const asks = [
      ['board'],
      [`task:${task}`],
      [`conversation:${randomUUID()}`],
      ['board', `task:${task}`],
    ];
    for (const topics of asks) {
      // eslint-disable-next-line no-await-in-loop -- one ask at a time
      const minted = await mintLiveToken(w.db.app, live, at.business as never, login.presented, {
        topics,
      });
      expect(isCommandRefusal(minted), topics.join(',')).toBe(true);
      expect(minted).not.toHaveProperty('token');
    }
  });
});
