// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// New task opens the same panel as an open task, just empty: the name at the
// top, the two-column field grid in the open panel's order (Assignee, Client,
// Due date, Estimate, Category, Stage, Status, Page link), the description and
// the subtasks. No explanation text, no tags, time or note. Only the assignee
// (the person creating it) and the status (Active) are filled in; the page it
// was filed from fills nothing else, not even its client.

import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { DraftScope } from '../../apps/web/src/screens/task/DraftPanel.tsx';
import { prefillOf } from '../../apps/web/src/screens/task/task-prefill.ts';
import { ADA, create, draft, store, valueOf, type Sent } from './draft-support.tsx';
import { json, press, typeInto } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CLIENT = '33333333-3333-4333-8333-333333333333';

/** The team as `team.list` names it to `you`, or refused when `you` is null. */
const team = (you: string | null): Response =>
  you === null
    ? json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404)
    : json({
        ok: true,
        you,
        people: [
          { personId: OTHER, name: 'Ben Bravo', availability: null },
          { personId: ME, name: 'Ada Alpha', availability: null },
        ],
      });

/** A client whose server names the reader in `team.list` and records every other call. */
function clientOf(you: string | null = ME, late?: Promise<Response>) {
  const writes: Sent[] = [];
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const to = String(url).replace(/^.*?(\/[a-z]+\/[a-z_]+)$/u, '$1');
    if (to === '/team/list') return late ?? Promise.resolve(team(you));
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'];
    writes.push({ to, body });
    if (to === '/task/create' && body['parentId'] !== undefined)
      return Promise.resolve(
        json({
          recordId: '66666666-6666-4666-8666-666666666666',
          revision: 1,
          detail: { key: 'Proj-Child' },
        }),
      );
    if (to === '/task/create')
      return Promise.resolve(
        json({
          recordId: '7c1e5a52-0b43-4c1f-9d1a-1b2c3d4e5f60',
          revision: 1,
          detail: { key: 'Proj-New' },
        }),
      );
    return Promise.resolve(
      json({
        recordId: '7c1e5a52-0b43-4c1f-9d1a-1b2c3d4e5f60',
        revision: Number(body['expectedRevision'] ?? 1) + 1,
        detail: {},
      }),
    );
  }) as unknown as typeof globalThis.fetch;
  return {
    client: new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }),
    writes,
  };
}

const FROM_A_CLIENT_PAGE: DraftScope = {
  clientId: CLIENT,
  from: 'Harbour Physio',
  prefill: prefillOf(
    {
      from: 'Harbour Physio',
      subject: 'Pacing',
      channel: 'ads',
      clientId: CLIENT,
      clientName: 'Harbour Physio',
      urgent: true,
      priority: 2,
      stage: 'build',
    },
    new Date(2026, 11, 7, 10, 0),
  ),
};

let opened: Awaited<ReturnType<typeof draft>> | undefined;
afterEach(async () => {
  await opened?.view.unmount();
  opened = undefined;
});

const open = async (
  over: Parameters<typeof draft>[0] = {},
): Promise<Awaited<ReturnType<typeof draft>>> => {
  opened = await draft({ client: clientOf().client, ...over });
  await tick();
  await tick();
  return opened;
};

const labels = (host: HTMLElement): readonly string[] =>
  [...host.querySelectorAll('.dtp__fields > .tf__row > .tf__k')].map((each) =>
    (each.textContent ?? '').trim(),
  );

describe('New task is laid out like an open task', () => {
  it('puts the name at the top, then the open panel’s two-column fields in its order', async () => {
    const { view } = await open();
    const name = view.host.querySelector('#panel-draft-name');
    expect(name?.classList.contains('sb__name')).toBe(true);
    expect(labels(view.host)).toStrictEqual([
      'Assignee',
      'Client',
      'Due date',
      'Estimate',
      'Category',
      'Stage',
      'Status',
      'Page link',
    ]);
    const fields = view.host.querySelector('.dtp__fields');
    // The name comes before the grid, the description and subtasks after it.
    expect(name?.compareDocumentPosition(fields as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const description = view.host.querySelector('#panel-draft-description');
    const steps = view.host.querySelector('[data-steps] #panel-draft-steps');
    expect(description?.closest('.dtp__fields')).toBeNull();
    expect(fields?.compareDocumentPosition(description as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(description?.compareDocumentPosition(steps as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('draws no explanation text and no tags, time, note, priority or agent brief', async () => {
    const { view } = await open();
    expect(view.host.querySelector('[data-draft-admission]')).toBeNull();
    expect(view.host.textContent).not.toMatch(/filed from|Nothing is stored|Guessed/iu);
    for (const gone of [
      '#panel-draft-tags',
      '#panel-draft-time',
      '#panel-draft-note',
      '#panel-draft-priority',
      '#panel-draft-brief',
      '[data-draft-timer]',
    ])
      expect(view.host.querySelector(gone), gone).toBeNull();
  });
});

describe('New task opens empty but for its assignee and status', () => {
  it('names the person creating it as the assignee, and the status Active', async () => {
    const { view } = await open();
    expect(valueOf(view, '#panel-draft-owner')).toBe(`person:${ME}`);
    expect(view.host.querySelector('#panel-draft-owner')?.textContent).toContain('Ada Alpha');
    expect(valueOf(view, '#panel-draft-status')).toBe('active');
    expect(view.host.querySelector('#panel-draft-status')?.textContent).toContain('Active');
  });

  it('leaves the rest blank, the client included, even from a client’s page', async () => {
    const { view } = await open({ scope: FROM_A_CLIENT_PAGE });
    expect(valueOf(view, '#panel-draft-name')).toBe('');
    expect(valueOf(view, '#panel-draft-client')).toBe('');
    expect(valueOf(view, '#panel-draft-due')).toBe('');
    expect(valueOf(view, '#panel-draft-estimate')).toBe('');
    expect(valueOf(view, '#panel-draft-category')).toBe('');
    expect(valueOf(view, '#panel-draft-stage')).toBe('');
    expect(valueOf(view, '#panel-draft-description')).toBe('');
    expect(view.host.querySelector('[data-page-link="value"]')?.textContent).toBe('nothing yet');
  });

  it('leaves the assignee unassigned when the reader’s own person cannot be read', async () => {
    const { view } = await open({ client: clientOf(null).client });
    expect(valueOf(view, '#panel-draft-owner')).toBe('');
  });

  it('brings a kept draft back as left, its assignee not guessed again', async () => {
    const storage = store();
    const first = await open({ storage });
    await first.view.choose('#panel-draft-owner', '');
    await first.view.unmount();
    opened = undefined;
    // Reopened, the kept draft comes back as left: no second guess.
    const again = await open({ storage });
    expect(valueOf(again.view, '#panel-draft-owner')).toBe('');
  });
});

describe('Create writes what was filled in', () => {
  it('creates the task with the creator assigned, the link and the subtasks', async () => {
    const { client, writes } = clientOf();
    const { view, outcome } = await open({ client, person: ADA });
    await typeInto(view, '#panel-draft-name', 'Fix the menu');
    await view.click('[data-page-link="set"]');
    await typeInto(view, '#panel-draft-steps', 'Check mobile');
    await press(view, '#panel-draft-steps', 'Enter');
    await create(view);
    expect(outcome.created).toBe('Proj-New');
    const to = writes.map((each) => each.to);
    expect(to).toContain('/task/assign');
    expect(writes.find((each) => each.to === '/task/assign')?.body['fields']).toStrictEqual({
      assignee: ME,
    });
    const update = writes.find((each) => each.to === '/task/update');
    expect(update?.body['fields']).toStrictEqual({
      page_link: `${window.location.pathname}${window.location.hash}`,
    });
    expect(writes.filter((each) => each.to === '/task/create')).toHaveLength(2);
    expect(to).not.toContain('/task/set_party');
  });
});

/** The late creator answers' resolvers, for the test that answers after Create. */
const answered: ((response: Response) => void)[] = [];

/** The person's kept draft as stored, or null. */
const kept = (storage: Storage): string | null => storage.getItem(`ops-astro.task-draft.${ADA}`);

describe('the creator guess is shown, not kept', () => {
  it('keeps no draft for a New task opened and left untouched', async () => {
    const storage = store();
    const { view } = await open({ storage });
    expect(valueOf(view, '#panel-draft-owner')).toBe(`person:${ME}`);
    expect(kept(storage)).toBeNull();
  });

  it('keeps the creator with the person’s first edit', async () => {
    const storage = store();
    const { view } = await open({ storage });
    await typeInto(view, '#panel-draft-name', 'Fix the menu');
    expect(JSON.parse(kept(storage) ?? '{}')).toMatchObject({
      title: 'Fix the menu',
      owner: { id: ME, name: 'Ada Alpha' },
    });
  });

  it('a creator answer arriving after Create was sent changes nothing and keeps nothing', async () => {
    const late = new Promise<Response>((resolve) => {
      answered.push(resolve);
    });
    const storage = store();
    const { client, writes } = clientOf(ME, late);
    const { view, outcome } = await open({ client, storage });
    await typeInto(view, '#panel-draft-name', 'Fix the menu');
    await create(view);
    expect(outcome.created).toBe('Proj-New');
    for (const answer of answered) answer(team(ME));
    await tick();
    await tick();
    expect(kept(storage)).toBeNull();
    expect(writes.map((each) => each.to)).not.toContain('/task/assign');
  });
});
