// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #3999: a client's record page shows that client's questionnaire answers to a
// reader who may see them, so they count as read. Three such pages within an
// hour raise the read volume alert once, for the answers; the same three opened
// by a reader without that right raise none of that kind, as nothing was shown.
// The real page asks the API's own door; the answers behind it are a
// stand-in's, and every name is made up.

import { afterEach, describe, expect, it } from 'vitest';
import {
  createApi,
  type AgentExecutor,
  type CommandExecutor,
  type ReadExecutor,
} from '../../apps/api/app.ts';
import { createDetector, type SecuritySignal } from '../../apps/api/alerts/detect.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ClientRecord } from '../../apps/web/src/screens/clients/ClientRecord.tsx';
import { refuseCommand, refuseNotFound } from '../../packages/core-commands/src/index.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const CLIENTS = [1, 2, 3, 4, 5].map((n) => `7a3c1f0e-0000-4000-8000-00000000000${String(n)}`);

type Body = Readonly<Record<string, unknown>>;

const record = (recordId: unknown) => ({
  ok: true,
  record: {
    recordId,
    name: 'Harbour Physio',
    revision: 3,
    archived: false,
    externalIds: [],
    fields: [{ key: 'abn', label: 'ABN', format: 'abn', value: null }],
  },
  contacts: [],
  services: [],
  tags: [],
  brandVoiceRecordId: null,
});

const answers = (clientId: unknown) => ({
  ok: true,
  questionnaire: {
    clientId,
    version: VOICE_V5.version,
    archived: false,
    recordId: null,
    answers: {},
    shows: [],
    followups: [],
    progress: { sections: [], answered: 0, total: 0, required: 0, remaining: 0, ready: false },
    submissions: [],
    history: {},
    earlier: [],
    unmapped: [],
    consentHistory: [],
  },
});

/** A signed-in reader's page over the API's door, with or without the right to the answers. */
function reader(mayReadAnswers: boolean) {
  const raised: string[] = [];
  const told: Extract<SecuritySignal, { kind: 'export' }>[] = [];
  const detector = createDetector((kind) => raised.push(kind));
  const unused = (() => Promise.resolve(refuseNotFound())) as unknown;
  const api = createApi({
    database: {} as Database,
    verify: () => Promise.resolve({ provider: 'test', subject: 'reader' }),
    resolveBusiness: () => Promise.resolve('alpha-id'),
    executeRead: ((_db: unknown, _business: unknown, _presented: unknown, body: Body) => {
      if (body['read'] === 'record.get') return Promise.resolve(record(body['recordId']));
      if (body['read'] !== 'questionnaire.get') return Promise.resolve(refuseNotFound());
      return Promise.resolve(
        mayReadAnswers
          ? answers(body['clientId'])
          : refuseCommand('SCOPE_NOT_GRANTED', [], ['no live grant covers it']),
      );
    }) as unknown as ReadExecutor,
    executeCommand: unused as CommandExecutor,
    executeAgentCommand: unused as AgentExecutor,
    observe: (signal) => {
      if (signal.kind === 'export') told.push(signal);
      detector.observe(signal);
    },
  });
  const client = new OperationsClient({
    origin: 'http://api.test',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', 'Bearer reader');
      return await api.fetch(new Request(String(url), { ...init, headers }));
    },
  });
  return { client, raised, told };
}

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

/** The record page of each client, one after another. */
async function open(client: OperationsClient, clients: readonly string[]) {
  for (const recordId of clients) {
    // eslint-disable-next-line no-await-in-loop -- one page after another
    const page = await mount(
      <ClientRecord
        client={client}
        grantKey="alpha:reader"
        recordId={recordId}
        onBack={() => {}}
      />,
    );
    live.push(page);
    // eslint-disable-next-line no-await-in-loop -- the record, then what its page asks for
    await settle();
    // eslint-disable-next-line no-await-in-loop
    await settle();
    expect(page.text()).toContain('Harbour Physio');
  }
}

const read =
  (told: readonly { readonly what: string; readonly records: readonly string[] }[]) =>
  (what: string) =>
    new Set(told.filter((one) => one.what === what).flatMap((one) => one.records)).size;

describe('client record pages and the read volume alert', () => {
  it('three opened by a reader of the answers raise it once, for the answers', async () => {
    const { client, raised, told } = reader(true);
    await open(client, CLIENTS.slice(0, 2));
    expect(raised).toEqual([]);
    await open(client, CLIENTS.slice(2, 3));
    const different = read(told);
    expect(different('questionnaire-answers'), 'each page shows its client’s answers').toBe(3);
    expect(different('client-record')).toBe(3);
    expect(raised).toEqual(['export-volume']);
  });

  it('the same three opened by a reader without that right raise none, and five the records’ own', async () => {
    const { client, raised, told } = reader(false);
    await open(client, CLIENTS.slice(0, 3));
    const different = read(told);
    expect(different('questionnaire-answers')).toBe(0);
    expect(different('client-record')).toBe(3);
    expect(raised).toEqual([]);
    await open(client, CLIENTS.slice(3));
    expect(raised, 'the line of client records').toEqual(['export-volume']);
  });
});
