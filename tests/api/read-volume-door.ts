// SPDX-License-Identifier: AGPL-3.0-only
//
// The API's own door for the read volume cases (#3999): `createApi` over
// stand-in executors that answer each read in the shape its real answer has,
// with a detector on a hand clock behind it. Every name is made up.

import { expect } from 'vitest';
import {
  createApi,
  type AgentExecutor,
  type CommandExecutor,
  type ReadExecutor,
} from '../../apps/api/app.ts';
import { createDetector } from '../../apps/api/alerts/detect.ts';
import { refuseNotFound } from '../../packages/core-commands/src/index.ts';
import type { Database } from '../../packages/core-records/src/index.ts';
import { DELEGATION_HEADER, PREFIX, pathOf } from '../../packages/core-wire/src/index.ts';

const HALF_MINUTE = 30_000;

export type Body = Readonly<Record<string, unknown>>;

/** Who a token signs in as: two sessions of one login, and a person's second login. */
const LOGINS: Readonly<Record<string, string>> = {
  'x-monday': 'x',
  'x-tuesday': 'x',
  'x-other-login': 'x-second',
};

/** What each read hands out here. */
function answerTo(tasks: readonly string[], read: string, body: Body): object {
  const { clientId, recordId, pageId } = body;
  const rows = tasks.map((id) => ({ id, title: 'made up' }));
  const clients = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id) => ({ clientId: id, name: id }));
  const answers: Readonly<Record<string, object>> = {
    'questionnaire.get': { questionnaire: { clientId, answers: {} } },
    'questionnaire.handoff': { handoff: { clientId, form: 'brand_voice' } },
    'record.get': { record: { recordId, name: 'made up' }, contacts: [], services: [], tags: [] },
    'task.read': { task: { id: recordId }, states: [] },
    'task.board': { tasks: rows, changedAt: null },
    'task.todos': { todos: rows },
    'task.search': { hits: rows },
    'task.queue': { queue: tasks.map((taskId) => ({ taskId })), alerts: [], outages: [] },
    'client.list': { clients },
    'client.board': { clients },
    'docs.tree': { folders: [], pages: rows },
    'docs.page': { document: { id: pageId, title: 'made up', body: 'made up' } },
  };
  return { ok: true, ...answers[read] };
}

export interface Door {
  /** The alerts raised, in order. */
  readonly raised: readonly string[];
  /** The tasks every list of tasks shows; a new one is pushed. */
  readonly tasks: string[];
  /** The clients a caller's right reaches, for a caller held to some. */
  readonly reach: Map<string, readonly string[]>;
  readonly read: (who: string, name: string, body?: Body, business?: string) => Promise<number>;
  readonly asAgent: (agent: string, name: string, body: Body) => Promise<number>;
  /** The answers of each client named, one read after another. */
  readonly answersOf: (who: string, clients: readonly string[], business?: string) => Promise<void>;
  readonly recordsOf: (who: string, clients: readonly string[]) => Promise<void>;
  /** `each` every 30 seconds, for `long`. */
  readonly leftOpen: (long: number, each: (round: number) => Promise<unknown>) => Promise<void>;
  readonly wait: (ms: number) => void;
}

/** `one` for each name, one after another, each served. */
async function each(names: readonly string[], one: (name: string) => Promise<number>) {
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- one read after another, as one reader takes them
    expect(await one(name)).toBe(200);
  }
}

// eslint-disable-next-line max-lines-per-function -- one door, built in one place
export function door(): Door {
  let at = 0;
  const raised: string[] = [];
  const tasks = Array.from({ length: 80 }, (_, index) => `task-${index}`);
  const detector = createDetector((kind) => raised.push(kind), { now: () => at });
  const reach = new Map<string, readonly string[]>();
  type Presented = { readonly subject: string };
  const api = createApi({
    database: {} as Database,
    verify: (request) => {
      const token = (request.header('authorization') ?? '').replace('Bearer ', '');
      return Promise.resolve({ provider: 'test', subject: LOGINS[token] ?? token });
    },
    resolveBusiness: (key) => Promise.resolve(`id-of-${key}`),
    executeRead: ((_db: unknown, _business: unknown, { subject }: Presented, body: Body) => {
      const held = reach.get(subject);
      const named = String(body['clientId'] ?? body['recordId']);
      if (held !== undefined && !held.includes(named)) return Promise.resolve(refuseNotFound());
      return Promise.resolve(answerTo(tasks, String(body['read']), body));
    }) as unknown as ReadExecutor,
    executeCommand: (() => Promise.resolve({ code: 'ok' })) as unknown as CommandExecutor,
    executeAgentCommand: ((...[, , , , body]: readonly [...unknown[], Body]) => {
      const { command } = body as Body;
      const { ok: _, ...detail } = answerTo(tasks, String(command), body as Body) as { ok: true };
      return Promise.resolve({ command, recordId: null, revision: null, detail });
    }) as unknown as AgentExecutor,
    observe: detector.observe,
  });

  async function post(prefix: string, read: string, token: string, business: string, body: Body) {
    const response = await api.fetch(
      new Request(`http://api.test${prefix}${business}${pathOf(read as never)}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          [DELEGATION_HEADER]: 'a-delegation',
        },
        body: JSON.stringify(body),
      }),
    );
    return response.status;
  }
  const read: Door['read'] = async (who, name, body = {}, business = 'alpha') =>
    await post(PREFIX.person, name, who, business, body);
  return {
    raised,
    tasks,
    reach,
    read,
    asAgent: async (agent, name, body) =>
      await post(PREFIX.agent, name, agent, 'alpha', { operationId: 'one', ...body }),
    answersOf: async (who, clients, business) =>
      await each(clients, (clientId) => read(who, 'questionnaire.get', { clientId }, business)),
    recordsOf: async (who, clients) =>
      await each(clients, (recordId) => read(who, 'record.get', { recordId })),
    leftOpen: async (long, refresh) => {
      for (let round = 0; round * HALF_MINUTE < long; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one refresh after another
        await refresh(round);
        at += HALF_MINUTE;
      }
    },
    wait: (ms) => void (at += ms),
  };
}
