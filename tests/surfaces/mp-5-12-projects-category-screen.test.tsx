// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The board's category chips (P-13, M-04) are gone: tags group the work now.
// The Category filter group stays, carries no mock label, and the board sends
// reads only.

import { afterEach, describe, expect, it } from 'vitest';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { READ_NAMES } from '../../apps/web/src/operations/read-names.ts';
import { pathOf } from '../../packages/core-wire/src/index.ts';
import { json } from './json-response.ts';
import { mount, settle, type Mounted } from './mount.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const task = (id: string, key: string, category: string | null) => ({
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
  stage: null,
  category,
  clientSet: false,
  actualMinutes: 0,
  estimateMinutes: null,
  pageLink: null,
  statePosition: 1,
  waitReason: null,
  awaitingDecision: false,
});

const TASKS = [
  task('11111111-1111-4111-8111-111111111111', 'TSK-1', 'paid-ads'),
  task('22222222-2222-4222-8222-222222222222', 'TSK-2', 'Legacy work'),
  task('33333333-3333-4333-8333-333333333333', 'TSK-3', null),
];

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
    return Promise.resolve(json({ ok: true, recordId: 'r', revision: 6, detail: {} }));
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

const READ_PATHS = new Set<string>(READ_NAMES.map((name) => pathOf(name)));

describe('the task category list on the Projects board', () => {
  it('draws no category chips: tags group the work now', async () => {
    const board = await screen([]);
    expect(board.host.querySelectorAll('[data-preset^="cat-"]')).toHaveLength(0);
  });
});

describe('the task category list on the Projects board: real, not mock', () => {
  it('the Category filter group carries no mock label, and the board sends reads only', async () => {
    const sent: Sent = [];
    const board = await screen(sent);
    const category = [...board.host.querySelectorAll('.cbd__menu .cbd__menugrp')].find(
      (one) => one.querySelector('.cbd__menuk')?.textContent === 'Category',
    );
    expect(category, 'the filter menu has no Category group').toBeDefined();
    expect(category?.closest('[data-provenance="mock"]')).toBeNull();
    expect(board.host.querySelector('.mocktag')).toBeNull();
    // The tab's live stream listens; it sends nothing.
    const asked = sent
      .map((one) => one.url.replace(/^\/api\/b\/[^/]+/u, ''))
      .filter((path) => !/^\/live(\/|\?|$)/u.test(path));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((path) => !READ_PATHS.has(path))).toStrictEqual([]);
  });
});
