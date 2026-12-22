// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The board's Stage column is gone (tags group the work now): tasks that hold
// a stage draw no Stage heading or cell, and the board sends no stage.

import { afterEach, describe, expect, it } from 'vitest';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './json-response.ts';
import { mount, settle, type Mounted } from './mount.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const JOURNEY = '11111111-1111-4111-8111-111111111111';
const OUTSIDE = '22222222-2222-4222-8222-222222222222';

const task = (id: string, key: string, stage: string | null) => ({
  id,
  key,
  title: `Task ${key}`,
  state: { id: 's-1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee: null,
  due: null,
  priority: null,
  completedAt: null,
  revision: 5,
  rank: { number: null, score: null, calc: 'not ranked: missing ease' },
  stage,
  clientSet: false,
  actualMinutes: 0,
  estimateMinutes: null,
  pageLink: null,
  statePosition: 1,
  waitReason: null,
  awaitingDecision: false,
});

const TASKS = [task(JOURNEY, 'TSK-1', 'enquiries'), task(OUTSIDE, 'TSK-2', 'Drafting')];

type Sent = { readonly url: string; readonly body: Readonly<Record<string, unknown>> }[];

const screen = async (sent: Sent): Promise<Mounted> => {
  const fetch = ((url: string, init?: { body?: string }) => {
    sent.push({
      url: String(url),
      body: JSON.parse(init?.body ?? '{}') as Record<string, unknown>,
    });
    if (String(url).includes('board')) {
      return Promise.resolve(
        json({ ok: true, tasks: TASKS, changedAt: null, viewer: null, withheld: 0 }),
      );
    }
    if (String(url).endsWith('person/list'))
      return Promise.resolve(json({ ok: true, persons: [] }));
    return Promise.resolve(json({ ok: true, recordId: JOURNEY, revision: 6, detail: {} }));
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch,
    newOperationId: () => 'operation-1',
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1480 });
  mounted = await mount(<Projects navigate={() => {}} client={client} grantKey="alpha:ada" />);
  await settle();
  return mounted;
};

describe('the Projects board has no Stage column', () => {
  it('draws no Stage heading or cell, though the tasks hold a stage, and sends no stage', async () => {
    const sent: Sent = [];
    const board = await screen(sent);
    expect(board.all('tbody tr[data-row]')).toHaveLength(2);
    expect(board.host.querySelector('[data-key="stage"]')).toBeNull();
    expect(sent.filter((each) => each.url.endsWith('task/set_stage'))).toStrictEqual([]);
  });
});
