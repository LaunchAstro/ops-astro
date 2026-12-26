// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #3999 with everything real: the reads the API serves over the clients'
// world, the outbox they append to under a key, and the forwarder on its own
// login. The number before a case is the one it has in
// `tests/api/one-caller-reading-several-clients-raises-one-alert.test.ts`,
// where all of them run on a hand clock. Asked here as well: that each kind's
// records are found in the answers as they are served, and how an operator
// tells whether a known login was the caller. Every name is made up.

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { raisedScope } from '../../apps/api/alerts/outbox.ts';
import { createApi } from '../../apps/api/app.ts';
import { createSupabaseVerifier } from '../../apps/api/auth/supabase.ts';
import {
  executeAgentCommand,
  executeCommand,
  executeRead,
} from '../../packages/core-commands/src/index.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/index.ts';
import { ACCEPTANCE_ISSUER, agentPath, bearer, call, personPath } from '../acceptance/world.ts';
import { as, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  assessProvider,
  bindProvider,
  permitClient,
} from '../records/agent-client-provider-world.ts';
import { clientPerson, grantWide, voiceDelegation } from '../records/brand-voice-world.ts';
import { freshClient } from '../records/client-record-world.ts';
import { testSignIn } from '../support/sign-in.ts';
import { ALERT, KEY, noDatabase, useVolume, type Read } from './read-volume-world.ts';

useClientsWorld();
const { admin, appending, pass, rows } = useVolume(() => harness.world.db);

type Body = Readonly<Record<string, unknown>>;
type Asked = readonly [path: string, body: Body];

let clients: readonly string[] = [];
beforeAll(async () => {
  if (noDatabase) return;
  const five: string[] = [];
  for (const name of ['Kestrel', 'Lorikeet', 'Magpie', 'Noddy', 'Osprey']) {
    // oxlint-disable-next-line no-await-in-loop -- one client after another
    five.push((await freshClient(`Volume ${name}`)).id);
  }
  clients = five;
}, 180_000);

/** An API over the world whose signals go to the real outbox; the reads it told of. */
async function reading(run: (api: ReturnType<typeof createApi>) => Promise<void>) {
  const { world } = harness;
  const told: Read[] = [];
  await appending(async (alerts) => {
    await run(
      createApi({
        database: world.db.app,
        verify: createSupabaseVerifier(testSignIn(ACCEPTANCE_ISSUER)),
        resolveBusiness: (key) => Promise.resolve(key === 'alpha' ? world.alpha : undefined),
        executeCommand,
        executeRead,
        executeAgentCommand,
        observe: (signal) => {
          if (signal.kind === 'export') told.push(signal);
          alerts.observe(signal);
        },
      }),
    );
  });
  return told;
}

/** What whoever holds `token` is told of, one read after another; each answers `status`. */
const reads = async (token: string, asked: readonly Asked[], status?: number) =>
  await reading(async (api) => {
    for (const [path, body] of asked) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another, as one reader takes them
      const answer = await call(api, personPath('alpha', path), body, bearer(token));
      if (status !== undefined) expect(answer.status, `${path} ${answer.text}`).toBe(status);
    }
  });
const answersOf = (ids: readonly string[]) =>
  ids.map((clientId): Asked => ['/questionnaire/get', { clientId }]);
const recordsOf = (ids: readonly string[]) =>
  ids.map((recordId): Asked => ['/record/get', { recordId }]);

/** What one read of Ada's hands out; every record in it has an id. */
async function listed(path: string, body: Body = {}): Promise<Read | undefined> {
  const told = await reads(harness.world.ada.token, [[path, body]], 200);
  expect(told, `${path} ${JSON.stringify(body)}`).toHaveLength(1);
  const [one] = told;
  expect(one?.records.length, `${path}: every record has an id`).toBe(one?.items);
  return one;
}

/** What a command of Ada's made. */
async function made(path: string, body: Body): Promise<Readonly<Record<string, string>>> {
  const answer = await as(path, { operationId: randomUUID(), ...body });
  expect(answer.code, `${path} ${answer.text}`).toBe('ok');
  return answer.body['detail'] as Record<string, string>;
}

describe.skipIf(noDatabase)('who is told of', () => {
  it('3: the answers of three clients, read one by one, raise one alert', async () => {
    const { ada } = harness.world;
    await reads(ada.token, answersOf(clients.slice(0, 2)), 200);
    expect(await pass()).toEqual([]);
    await reads(ada.token, answersOf(clients.slice(2, 3)), 200);
    expect(await pass()).toEqual([ALERT]);
    expect(await pass(), 'sent once').toEqual([]);
  });

  it('6: five client records raise one alert, and four of them again and again none', async () => {
    const { ada } = harness.world;
    const four = recordsOf(clients.slice(0, 4));
    await reads(ada.token, [...four, ...four, ...four, ...four, ...four], 200);
    expect(await pass()).toEqual([]);
    await reads(ada.token, recordsOf(clients.slice(4)), 200);
    expect(await pass()).toEqual([ALERT]);
  });

  it('12 and 13: a client’s own login reads its own answers alone, and another’s are no read at all', async () => {
    const [mine = '', ...others] = clients;
    const person = await clientPerson(mine, ['read']);
    await reads(person.token, answersOf([mine, mine, mine]), 200);
    await reads(person.token, answersOf(others), 404);
    expect(await rows('ops.api_events')).toBe(3);
    expect(await pass()).toEqual([]);
  });

  it('an agent under a delegation for each client is one caller: three raise the alert', async () => {
    await bindProvider('claude');
    await assessProvider('claude');
    const three = clients.slice(0, 3);
    const told = await reading(async (api) => {
      for (const [index, clientId] of three.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- one read after another, as one agent takes them
        await permitClient(clientId);
        // oxlint-disable-next-line no-await-in-loop
        const delegation = await voiceDelegation(clientId, `volume_${index}`);
        const body = { operationId: randomUUID(), clientId };
        const headers = {
          ...bearer(harness.world.agent.token),
          [DELEGATION_HEADER]: delegation,
        };
        // oxlint-disable-next-line no-await-in-loop
        const answer = await call(api, agentPath('alpha', '/questionnaire/get'), body, headers);
        expect(answer.code).toBe('ok');
      }
    });
    expect(told.map((one) => one.records)).toEqual(three.map((id) => [id]));
    expect(new Set(told.map((one) => one.who)).size).toBe(1);
    expect(await pass()).toEqual([ALERT]);
  });

  it('three client record pages count the answers they show: one alert for a reader of answers, none for another', async () => {
    // What the page asks for each client; `three-client-record-pages-…` draws the real one.
    const pages = clients.slice(0, 3).flatMap((id): readonly Asked[] => [
      ['/record/get', { recordId: id }],
      ['/questionnaire/get', { clientId: id, history: true }],
    ]);
    const { ada, mia } = harness.world;
    const record = 'client-record';
    const shown = async (token: string) => (await reads(token, pages)).map((one) => one.what);
    // Refused the answers, so she was shown none and none count.
    expect(await shown(mia.token)).toEqual([record, record, record]);
    expect(await pass()).toEqual([]);
    const both = [record, 'questionnaire-answers'];
    expect(await shown(ada.token)).toEqual([...both, ...both, ...both]);
    expect(await pass()).toEqual([ALERT]);
  });
});

describe.skipIf(noDatabase)('which records are found in a served answer', () => {
  it('a client’s answers, record and lists name their clients', async () => {
    const [client = ''] = clients;
    const answers = { what: 'questionnaire-answers', records: [client] };
    expect(await listed('/questionnaire/get', { clientId: client })).toMatchObject(answers);
    const website = { clientId: client, form: 'website_onboarding' };
    expect(await listed('/questionnaire/get', website)).toMatchObject(answers);
    expect(await listed('/record/get', { recordId: client })).toMatchObject({
      what: 'client-record',
      records: [client],
    });
    for (const path of ['/client/list', '/client/board']) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      const book = await listed(path);
      expect(book?.what).toBe('client-list');
      expect(book?.records).toEqual(expect.arrayContaining([...clients]));
    }
  });

  it('tasks and lists of tasks name theirs, ready for the next step’s lines', async () => {
    const { subject } = await harness.approvedReservation();
    const task = await harness.freshTask('Volumetric survey of made-up work');
    const assigned = await harness.asPerson('task.assign', {
      recordId: task.id,
      expectedRevision: task.revision,
      fields: { assignee: harness.world.ada.personId },
    });
    expect(assigned.code).toBe('ok');
    for (const level of [{}, { detail: 'brief' }, { detail: 'full' }]) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      const one = await listed('/task/read', { recordId: task.id, ...level });
      expect(one).toMatchObject({ what: 'task', records: [task.id] });
    }
    for (const [path, body, held] of [
      ['/task/board', { mode: 'aggregate' }, [task.id]],
      ['/task/board', { mode: 'aggregate', limit: 1 }, []],
      ['/task/todos', {}, [task.id]],
      ['/task/search', { query: 'volumetric' }, [task.id]],
      ['/task/queue', {}, [subject.id]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      const list = await listed(path, body);
      expect(list?.what, path).toBe('task-list');
      expect(list?.records, path).toEqual(expect.arrayContaining([...held]));
    }
  });

  it('a Docs page names itself, ready for the next step’s line', async () => {
    const { ada } = harness.world;
    await grantWide(ada, 'docs', 'write');
    await grantWide(ada, 'docs', 'read');
    const { folderId } = await made('/docs/create_folder', { name: 'Volume' });
    const page = await made('/docs/create_page', { folderId, title: 'Volume', body: 'Made up.' });
    const { pageId } = page;
    expect(await listed('/docs/page', { pageId })).toMatchObject({
      what: 'docs-page',
      records: [pageId],
    });
  });
});

describe.skipIf(noDatabase)('whose alert it was', () => {
  it('whoever holds the key tells whether a known login was the caller, and for which kind', async () => {
    const { ada, mia } = harness.world;
    const three = clients.slice(0, 3);
    await reads(ada.token, answersOf(three), 200);
    expect(await pass()).toEqual([ALERT]);
    const [row] = await admin<{ scope: string }>('select scope from ops.security_alert_log');
    const { provider, subject } = ada.presented;
    // The audit says who read them; the log, whether this alert was raised for that login.
    const audited = await admin<{ actor: string; clients: number }>(
      `select actor_id::text as actor, count(distinct subject_record_id)::int as clients
         from public.audit_events
        where command = 'questionnaire.get' and outcome = 'applied'
          and subject_record_id = any($1::uuid[]) and occurred_at > now() - interval '1 hour'
        group by actor_id having count(distinct subject_record_id) >= 3`,
      [three],
    );
    expect(audited).toContainEqual({ actor: String(ada.actorId), clients: 3 });
    // Worked out by hand, as `docs/local/DATA.md` describes it.
    const caller = createHmac('sha256', KEY)
      .update(JSON.stringify(['alpha', `${provider}\u0000${subject}`]))
      .digest('hex');
    const scope = createHash('sha256')
      .update(JSON.stringify(['questionnaire-answers', caller, '']))
      .digest('hex');
    expect(row?.scope).toBe(scope);
    expect(caller, 'the caller as the event rows hold it').not.toBe(scope);
    // And by the function it names. Another kind, login, business or key gives another value.
    const known = { business: 'alpha', provider, subject };
    expect(raisedScope(KEY, known, 'questionnaire-answers')).toBe(scope);
    const other = { ...known, subject: mia.presented.subject };
    for (const value of [
      raisedScope(KEY, known, 'client-record'),
      raisedScope(KEY, { ...known, business: 'bravo' }, 'questionnaire-answers'),
      raisedScope(KEY, other, 'questionnaire-answers'),
      raisedScope(randomBytes(32), known, 'questionnaire-answers'),
    ]) {
      expect(value).not.toBe(scope);
    }
  });
});
