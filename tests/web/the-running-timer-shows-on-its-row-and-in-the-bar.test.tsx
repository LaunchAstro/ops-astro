// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The running timer is visible where the person works: the top bar names the
// timed task and opens it, the Tasks row it runs on carries a pulsing dot and
// its own Stop, and that Stop clears both. The bar's Stop looks clickable.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { ProjectRow } from '../../packages/ui/src/index.ts';
import { ProjectName } from '../../packages/ui/src/surfaces/ProjectName.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { rowActions } from '../../apps/web/src/screens/projects-row.ts';
import {
  TaskTimerProvider,
  TaskTimerStrip,
  useTimerState,
} from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { mount } from '../surfaces/mount.tsx';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const START = '2026-12-07T01:00:00.000Z';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const settle = async () => {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1)
      // eslint-disable-next-line no-await-in-loop -- let each chained answer settle in turn
      await new Promise<void>((done) => {
        setTimeout(done, 0);
      });
  });
};

const row = (id: string, key: string, name: string): ProjectRow =>
  ({ id, key, name, completed: false }) as unknown as ProjectRow;
const ROWS = [row(A, 'T-1', 'Write the April newsletter'), row(B, 'T-2', 'Book the venue')];

function Rows(props: { readonly client: OperationsClient }): ReactElement {
  const { timer } = useTimerState();
  const actions = rowActions({
    client: props.client,
    people: null,
    timer,
    href: (key) => `/tasks/${key}`,
    reload: () => {},
    onSettled: () => {},
  });
  return (
    <ul>
      {ROWS.map((each) => (
        <li key={each.id} data-row={each.id}>
          <ProjectName row={each} href={`/tasks/${each.key}`} actions={actions} />
        </li>
      ))}
    </ul>
  );
}

async function harness() {
  const sent: string[] = [];
  const opened: string[] = [];
  const fetch: typeof globalThis.fetch = (url) => {
    const path = new URL(String(url), 'http://local').pathname;
    sent.push(path);
    if (path.endsWith('/time/start'))
      return Promise.resolve(
        json({ recordId: null, revision: null, detail: { entryId: 'entry-a', startedAt: START } }),
      );
    return Promise.resolve(
      json({ recordId: null, revision: null, detail: { entryId: 'entry-a', minutes: 5 } }),
    );
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(
    <TaskTimerProvider client={client} grantKey="owner-a">
      <TaskTimerStrip
        onSelect={() => {}}
        open={{ href: (key) => `/tasks/${key}`, go: (path) => opened.push(path) }}
      />
      <Rows client={client} />
    </TaskTimerProvider>,
  );
  return { view, sent, opened };
}

describe('the running timer on its row and in the bar', () => {
  it('a started timer puts a pulsing dot and a Stop on its own row only, and names the task in the bar', async () => {
    const { view, opened } = await harness();
    expect(view.all('[data-timing]')).toHaveLength(0);
    await view.click(`[data-row="${A}"] [data-route="timer"]`);
    await settle();
    expect(view.all('[data-timing]')).toHaveLength(1);
    expect(view.find(`[data-row="${A}"] [data-timing]`)).not.toBeNull();
    expect(view.find(`[data-row="${B}"] [data-timing]`)).toBeNull();
    expect(view.find(`[data-row="${A}"] [data-timer-stop]`)?.textContent).toContain('Stop');
    expect(view.find(`[data-row="${B}"] [data-timer-stop]`)).toBeNull();
    const named = view.find('[data-task-timer-task]') as HTMLAnchorElement | null;
    expect(named?.textContent).toBe('Write the April newsletter');
    expect(named?.getAttribute('href')).toBe('/tasks/T-1');
    await view.click('[data-task-timer-task]');
    expect(opened).toStrictEqual(['/tasks/T-1']);
    await view.unmount();
  });

  it("Stop on the row stops the timer: the dot and the bar's timer both clear", async () => {
    const { view, sent } = await harness();
    await view.click(`[data-row="${A}"] [data-route="timer"]`);
    await settle();
    await view.click(`[data-row="${A}"] [data-timer-stop]`);
    await settle();
    expect(sent.filter((path) => path.endsWith('/time/stop'))).toHaveLength(1);
    expect(view.all('[data-timing]')).toHaveLength(0);
    expect(view.find('[data-task-timer-task]')).toBeNull();
    expect(view.find('.appbar__timer')?.textContent).toContain('Start timer');
    await view.unmount();
  });
});

describe("the bar's timer looks clickable", () => {
  it('shows a pointer cursor, and the not-allowed cursor only while it is disabled', () => {
    const css = readFileSync(resolve('packages/ui/src/styles/3-shell.css'), 'utf8');
    const rule = (selector: string): string =>
      new RegExp(`(?:^|\\n)${selector.replaceAll('.', '\\.')}\\s*\\{([^}]*)\\}`, 'u').exec(
        css,
      )?.[1] ?? '';
    expect(rule('.appbar__timer')).toMatch(/cursor:\s*pointer/u);
    expect(rule('.appbar__timer')).not.toMatch(/not-allowed|opacity/u);
    expect(rule('.appbar__timer:disabled')).toMatch(/cursor:\s*not-allowed/u);
  });

  it('keeps the timed task named on a narrow screen, cut short rather than hidden', () => {
    const css = readFileSync(resolve('packages/ui/src/styles/3-shell.css'), 'utf8');
    const narrow = css
      .split(/@media \(width <= 640px\)/u)
      .slice(1)
      .join('');
    const rule = /\.appbar__timertask\s*\{([^}]*)\}/u.exec(narrow)?.[1] ?? '';
    expect(narrow).not.toMatch(/\.appbar__timertask\s*\{[^}]*display:\s*none/u);
    expect(rule).toMatch(/max-width:/u);
  });
});
