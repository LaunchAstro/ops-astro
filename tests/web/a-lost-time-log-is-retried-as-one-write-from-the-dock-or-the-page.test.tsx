// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1443: 30 minutes logged by hand, its answer lost. The retry from the dock, from a
// reopened dock or from the task page is the same write, so the server keeps one entry.
// Another duration, task or person, and a log typed once the lost entry is on screen, are
// writes of their own.

import { afterEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { TimeEntryView } from '../../packages/core-wire/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { TaskPanel } from '../../apps/web/src/screens/task/Panel.tsx';
import { TaskTimerProvider } from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { json, mount, press, unmountAll } from './perspective-support.tsx';
import { task, tick } from './task-page-stub.tsx';

afterEach(unmountAll);

const BOX = 'input[data-time-log]';
const KEY = 'Proj-Verity-Pacing';
const OTHER_KEY = 'Proj-Other';
const START = '2026-12-24T01:00:00.000Z';
type Answer = 'ok' | 'lost' | 'refused' | 'busy';

const entry = (id: string): TimeEntryView => ({
  id,
  startedAt: START,
  endedAt: START,
  minutes: 30,
  note: '',
  adHoc: false,
  source: 'log',
});

/** Stores each log once per operation id, as the register does, and answers as told. */
function world(answers: Answer[]) {
  const sent: { readonly operationId: string; readonly duration: string }[] = [];
  const stored = new Map<string, TimeEntryView>();
  const reads = { shown: true };
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const at = String(url);
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
      string,
      string
    >;
    if (at.endsWith('/task/read')) {
      const other = body['recordId'] === OTHER_KEY;
      const entries = other || !reads.shown ? [] : [...stored.values()];
      const time = { entries, totalMinutes: 0, running: null };
      const id = '44444444-4444-4444-8444-444444444444';
      return Promise.resolve(
        json({ ok: true, task: task({ time, ...(other ? { id, key: OTHER_KEY } : {}) }) }),
      );
    }
    if (at.endsWith('/time/log')) {
      const operationId = String(body['operationId']);
      sent.push({ operationId, duration: String(body['duration']) });
      const answer = answers.shift() ?? 'ok';
      if (answer === 'refused')
        return Promise.resolve(
          json({ refused: true, code: 'FIELD_VALUE_INVALID', names: ['duration'], fixes: [] }, 422),
        );
      if (answer === 'busy')
        return Promise.resolve(
          json({ refused: true, code: 'QUOTA_EXCEEDED', names: ['requests'], fixes: [] }, 429),
        );
      stored.set(operationId, stored.get(operationId) ?? entry(`e-${String(stored.size)}`));
      if (answer === 'lost') return Promise.reject(new TypeError('Response lost'));
      return Promise.resolve(json({ recordId: null, revision: null, detail: {} }));
    }
    return Promise.resolve(json({ ok: true, persons: [], preferences: {}, items: [] }));
  }) as unknown as typeof globalThis.fetch;
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { client, sent, stored, reads };
}

type Place = 'dock' | 'closed' | 'page' | 'other task';

/** One tab: its timer owner stays while the dock opens and closes and the page comes and goes. */
async function tab(client: OperationsClient) {
  const draw = (place: Place, person: string): ReactElement => {
    const grantKey = `alpha:${person}`;
    const taskKey = place === 'other task' ? OTHER_KEY : KEY;
    return (
      <TaskTimerProvider client={client} grantKey={grantKey}>
        {place === 'closed' ? null : place === 'page' ? (
          <TaskDetailScreen client={client} grantKey={grantKey} taskKey={KEY} />
        ) : (
          <TaskPanel
            key={taskKey}
            client={client}
            grantKey={grantKey}
            opening={{ taskKey, door: 'open', tab: null }}
            onChanged={() => {}}
            onClose={() => {}}
          />
        )}
      </TaskTimerProvider>
    );
  };
  const view = await mount(draw('dock', 'ada'));
  await tick();
  return {
    view,
    async go(place: Place, person = 'ada') {
      await view.render(draw(place, person));
      await tick();
    },
    async log(duration: string | null) {
      await vi.waitFor(() => expect(view.host.querySelector(BOX)).not.toBeNull());
      if (duration !== null) await view.type(BOX, duration);
      await press(view, BOX, 'Enter');
      await tick();
    },
  };
}

it.each(['dock', 'page'] as const)(
  'a lost 30m log retried after the dock closed, from the %s, is the same write',
  async (place) => {
    const { client, sent, stored, reads } = world(['lost', 'ok']);
    reads.shown = false;
    const { go, log } = await tab(client);
    await log('30m');
    await go('closed');
    await go(place);
    await log('30m');
    expect(sent).toHaveLength(2);
    expect(sent[1]?.operationId).toBe(sent[0]?.operationId);
    expect(stored.size).toBe(1);
  },
);

it('a lost log retried from the words still in the box is the same write, though its entry now shows', async () => {
  const { client, sent, stored } = world(['lost', 'ok']);
  const { log } = await tab(client);
  await log('30m');
  await log(null);
  expect(sent[1]?.operationId).toBe(sent[0]?.operationId);
  expect(stored.size).toBe(1);
});

it('a lost log told too many requests, then sent again, is the same write (#4099)', async () => {
  const { client, sent, stored } = world(['lost', 'busy', 'ok', 'ok']);
  const { log } = await tab(client);
  await log('30m');
  await log(null);
  await log(null);
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((each) => each.operationId)).size).toBe(1);
  expect(stored.size).toBe(1);
  // Stored and answered, so the same length typed next is a new entry.
  await log('30m');
  expect(stored.size).toBe(2);
});

it('a log told too many requests was never stored, so it hides no lost entry on screen', async () => {
  const { client, sent, stored } = world(['lost', 'busy', 'ok']);
  const { go, log } = await tab(client);
  await log('30m');
  await log('45m');
  await go('closed');
  await go('dock');
  // The lost 30m shows now, so this is a second half hour.
  await log('30m');
  expect(sent[2]?.operationId).not.toBe(sent[0]?.operationId);
  expect(stored.size).toBe(2);
});

it('a first log told too many requests keeps its words in the box through a reread', async () => {
  const { client, sent } = world(['busy']);
  const screen = (changes: number) => (
    <TaskDetailScreen client={client} grantKey="alpha:ada" taskKey={KEY} changes={changes} />
  );
  const view = await mount(screen(0));
  await tick();
  await vi.waitFor(() => expect(view.host.querySelector(BOX)).not.toBeNull());
  await view.type(BOX, '30m');
  await press(view, BOX, 'Enter');
  await tick();
  expect(sent).toHaveLength(1);
  await view.render(screen(1));
  await tick();
  expect((view.host.querySelector(BOX) as HTMLInputElement | null)?.value).toBe('30m');
});

it('30m typed again once the lost entry is on screen is a new entry', async () => {
  const { client, sent, stored } = world(['lost', 'ok']);
  const { go, log } = await tab(client);
  await log('30m');
  await go('closed');
  await go('dock');
  await log('30m');
  expect(sent[1]?.operationId).not.toBe(sent[0]?.operationId);
  expect(stored.size).toBe(2);
});

it('a refused log is not held: the same words are asked afresh', async () => {
  const { client, sent } = world(['refused', 'ok']);
  const { go, log } = await tab(client);
  await log('30m');
  await go('closed');
  await go('dock');
  await log('30m');
  expect(sent[1]?.operationId).not.toBe(sent[0]?.operationId);
});

it('a lost log is never retried under its id for another task or by another person', async () => {
  const { client, sent, reads } = world(['lost', 'lost', 'ok']);
  reads.shown = false;
  const { go, log } = await tab(client);
  await log('30m');
  await go('other task');
  await log('30m');
  await go('dock', 'noah');
  await log('30m');
  expect(new Set(sent.map((one) => one.operationId)).size).toBe(3);
});
