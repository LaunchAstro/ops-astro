// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// One answer to who may stop a timer (#3802): once a Stop has been refused for
// want of permission, the row offers none, as the strip and the task page do
// not. The row still shows that the timer runs.

import { act, type ReactElement } from 'react';
import { expect, it } from 'vitest';
import type { ProjectRow } from '../../packages/ui/src/index.ts';
import { ProjectName } from '../../packages/ui/src/surfaces/ProjectName.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { rowActions } from '../../apps/web/src/screens/projects-row.ts';
import {
  TaskTimerProvider,
  TaskTimerStrip,
  useMayStopTimer,
  useTimerState,
} from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { mount } from '../surfaces/mount.tsx';
import { json } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

const A = '11111111-1111-4111-8111-111111111111';
const ROW = { id: A, key: 'T-1', name: 'One', completed: false } as unknown as ProjectRow;

function Row(props: { readonly client: OperationsClient }): ReactElement {
  const { timer, state } = useTimerState();
  const actions = rowActions({
    client: props.client,
    people: null,
    timer,
    mayStopTimer: useMayStopTimer(state),
    href: (key) => `/tasks/${key}`,
    reload: () => {},
    onSettled: () => {},
  });
  return (
    <div data-row={A}>
      <ProjectName row={ROW} href="/tasks/T-1" actions={actions} />
    </div>
  );
}

const fetch: typeof globalThis.fetch = async (url) =>
  await Promise.resolve(
    String(url).endsWith('/time/stop')
      ? json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403)
      : json({
          recordId: null,
          revision: null,
          detail: { entryId: 'entry-a', startedAt: '2026-12-07T01:00:00.000Z' },
        }),
  );

const settle = async () => await act(async () => await tick());

it('a refused Stop takes Stop off the row and the strip alike', async () => {
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(
    <TaskTimerProvider client={client} grantKey="owner-a">
      <TaskTimerStrip onSelect={() => {}} />
      <Row client={client} />
    </TaskTimerProvider>,
  );
  await view.click('[data-route="timer"]');
  await settle();
  expect(view.find('[data-timer-stop]')).not.toBeNull();
  await view.click('[data-timer-stop]');
  await settle();
  const dismiss = view
    .all('[data-task-timer-notice] button')
    .find((button) => button.textContent === 'Dismiss refusal');
  await act(() => (dismiss as HTMLButtonElement).click());
  expect(view.text()).toContain('You no longer have permission to stop this timer.');
  expect(view.find('[data-timing]')).not.toBeNull();
  expect(view.find('[data-timer-stop]')).toBeNull();
  await view.unmount();
});
