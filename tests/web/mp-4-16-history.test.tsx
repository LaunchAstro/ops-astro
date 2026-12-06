// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-4-16 on the task page (DT-22, TT-05): the History head reads the latest
// change (how long ago, who, what), and the page shows the whole trail open.
// Transitions only: a comment is conversation, not a change to the task. An
// explicit empty line when nothing has changed. The panel's folded trail and
// its saved preference are MP-4-8's (the dock task panel).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { found, task, tick } from './task-page-stub.tsx';
import { json, mount, page, unmountAll } from './perspective-support.tsx';
import type { Mounted } from '../surfaces/mount.tsx';
import { unheld } from './task-look.ts';
import { History } from '../../apps/web/src/screens/task/History.tsx';

const NOW = new Date('2026-09-29T12:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
});

const at = (minutesAgo: number): string =>
  new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();

const HISTORY = [
  {
    at: at(3 * 24 * 60),
    actorId: 'actor-ada',
    personId: 'person-ada',
    actorName: 'Ada',
    actorKind: 'person',
    operation: 'task.create',
  },
  {
    at: at(120),
    actorId: 'actor-ada',
    personId: 'person-ada',
    actorName: 'Ada',
    actorKind: 'person',
    operation: 'task.comment',
  },
  {
    at: at(90),
    actorId: 'actor-ben',
    personId: 'person-ben',
    actorName: 'Ben',
    actorKind: 'person',
    operation: 'task.update',
  },
  {
    at: at(5),
    actorId: 'actor-ben',
    personId: 'person-ben',
    actorName: 'Ben',
    actorKind: 'person',
    operation: 'task.comment',
  },
];

const head = (view: Mounted): string | null =>
  view.find('[data-history="latest"]')?.textContent ?? null;

const rows = (view: Mounted): string[] =>
  view.all('[data-history="trail"] .sbact__row').map((row) => row.textContent ?? '');

describe('MP-4-16 latest change head', () => {
  it('the head reads how long ago, who and what of the latest change', async () => {
    const view = await page('Proj-Verity-Pacing', found({ history: HISTORY }));
    expect(head(view)).toBe('1 hour ago · Ben · Details changed');
  });
});

describe('MP-4-16 transitions only', () => {
  it('a comment is neither the latest change nor a row of the trail', async () => {
    const view = await page('Proj-Verity-Pacing', found({ history: HISTORY }));
    expect(rows(view)).toStrictEqual([
      '3 days ago · AdaCreated',
      '1 hour ago · BenDetails changed',
    ]);
  });
});

describe('MP-4-16 the page shows it open', () => {
  it('every change is listed, with nothing to fold it away', async () => {
    const view = await page('Proj-Verity-Pacing', found({ history: HISTORY }));
    expect(rows(view)).toHaveLength(2);
    expect(view.find('[data-history] button')).toBeNull();
  });
});

describe('MP-4-16 empty line on the page', () => {
  it('with nothing changed the page says so and the head has no latest change', async () => {
    const view = await page(
      'Proj-Verity-Pacing',
      found({
        history: [
          {
            at: at(1),
            actorId: 'actor-ada',
            personId: 'person-ada',
            actorName: 'Ada',
            actorKind: 'person',
            operation: 'task.comment',
          },
        ],
      }),
    );
    expect(head(view)).toBeNull();
    expect(view.find('[data-history="empty"]')?.textContent).toBe(
      'Nothing has changed on this one yet.',
    );
  });
});

describe('MP-4-16 a change on the page appears at once', () => {
  it('a lifecycle press rereads the task and its change heads the history', async () => {
    let history: unknown[] = HISTORY;
    const fetch = ((url: string | URL) => {
      const where = String(url);
      if (where.endsWith('/person/list') || where.endsWith('/task/mentionable'))
        return Promise.resolve(json({ ok: true, persons: [] }));
      if (where.endsWith('/task/read')) {
        return Promise.resolve(json({ ok: true, task: task({ history }) }));
      }
      if (where.endsWith('/task/complete')) {
        history = [
          ...HISTORY,
          {
            at: at(0),
            actorId: 'actor-cai',
            actorName: 'Cai',
            actorKind: 'person',
            operation: 'task.complete',
          },
        ];
        return Promise.resolve(json({ recordId: 'x', revision: 5 }));
      }
      throw new Error(`unrouted ${where}`);
    }) as unknown as typeof globalThis.fetch;
    const client = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch,
    });
    const view = await mount(
      <TaskDetailScreen client={client} grantKey="alpha:member" taskKey="Proj-Verity-Pacing" />,
    );
    await tick();
    await view.click('[data-lifecycle="complete"]');
    await tick();
    expect(head(view)).toBe('just now · Cai · Completed');
  });
});

describe('MP-4-16 visual match', () => {
  it('the history head, its latest change and its fold are held to the mockup at 1480, 900 and 390, light and dark', () => {
    const fold = ['task.panel-history-key', 'task.panel-history-latest', 'task.panel-history-more'];
    expect(unheld(fold)).toEqual([]);
  });
});

describe('MP-4-16 who: the page names whoever made each change', () => {
  const NAMED = [
    {
      at: at(60),
      actorId: 'actor-ada',
      personId: 'person-ada',
      actorName: 'Ada Lovelace',
      actorKind: 'person',
      operation: 'task.create',
    },
    {
      at: at(30),
      actorId: 'actor-bot',
      actorName: null,
      actorKind: 'agent',
      operation: 'task.set_adhoc',
    },
    {
      at: at(10),
      actorId: 'actor-sys',
      actorName: null,
      actorKind: 'worker',
      operation: 'task.update',
    },
  ];

  it('a person by name, an agent and the system in words, and never an identifier', async () => {
    const view = await page('Proj-Verity-Pacing', found({ history: NAMED }));
    expect(head(view)).toBe('10 minutes ago · The system · Details changed');
    const trail = rows(view).join(' | ');
    expect(trail).toContain('Ada Lovelace');
    expect(trail).toContain('AI agent');
    expect(trail).not.toContain('Someone');
    expect(view.find('[data-history]')?.parentElement?.textContent).not.toMatch(/actor-/u);
  });
});

// eslint-disable-next-line max-lines-per-function -- the U116 cases on one fixture
describe('U116 the change names the fields it set', () => {
  const change = (minutesAgo: number, changed?: readonly string[]) => ({
    eventId: `e-${String(minutesAgo)}`,
    at: at(minutesAgo),
    actorId: 'actor-mia',
    personId: 'person-mia',
    actorName: 'Mia',
    actorKind: 'person',
    operation: 'task.update',
    ...(changed === undefined ? {} : { changed }),
  });

  it('Core 10b 4: a due date and priority change reads in words, with who made it', async () => {
    const view = await page(
      'Proj-Verity-Pacing',
      found({ history: [change(30, ['title']), change(20), change(10, ['due', 'priority'])] }),
    );
    expect(head(view)).toBe('10 minutes ago · Mia · Due date and priority changed');
    expect(rows(view)).toStrictEqual([
      '30 minutes ago · MiaTitle changed',
      // Recorded before the fields were: the change, without inventing which.
      '20 minutes ago · MiaDetails changed',
      '10 minutes ago · MiaDue date and priority changed',
    ]);
  });

  it('three fields are listed, and a field the page has no words for is left out', async () => {
    const view = await page(
      'Proj-Verity-Pacing',
      found({ history: [change(5, ['description', 'due', 'not_a_field', 'title'])] }),
    );
    expect(head(view)).toBe('5 minutes ago · Mia · Description, due date and title changed');
  });

  it('a cancel and a restart read as what they did, with who did it', async () => {
    const view = await page(
      'Proj-Verity-Pacing',
      found({
        history: [
          { ...change(6), operation: 'task.cancel' },
          { ...change(5), operation: 'task.restart' },
        ],
      }),
    );
    expect(rows(view)).toStrictEqual([
      '6 minutes ago · MiaCancelled',
      '5 minutes ago · MiaRestarted',
    ]);
  });

  it('an agent’s change always reads as an agent’s, never as someone’s', async () => {
    const view = await page(
      'Proj-Verity-Pacing',
      found({
        history: [
          {
            ...change(5, ['due']),
            actorId: 'actor-agent',
            personId: null,
            actorName: null,
            actorKind: 'agent',
          },
        ],
      }),
    );
    expect(head(view)).toBe('5 minutes ago · AI agent · Due date changed');
  });

  it('a change by someone who is not current staff names nobody', async () => {
    const view = await page(
      'Proj-Verity-Pacing',
      found({
        history: [{ ...change(5, ['due']), actorId: null, personId: null, actorName: null }],
      }),
    );
    expect(head(view)).toBe('5 minutes ago · Someone · Due date changed');
  });

  it('the panel draws no history until something has changed', async () => {
    const fold = [false, () => null] as const;
    const view = await mount(<History history={[]} fold={fold} />);
    expect(view.find('[data-history]')).toBeNull();
    const changed = await mount(
      <History history={[change(2, ['title']), change(1, ['due'])]} fold={fold} />,
    );
    expect(changed.find('[data-history-fold]')?.textContent).toBe('Show all 2 changes');
  });
});
