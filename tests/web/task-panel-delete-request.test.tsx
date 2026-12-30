// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3781: the dock task panel answers a request to delete the task as the split
// page does, only for a person whose `session.capabilities` hold task:decide.
// #3804: open beside the task page, the dock shares no field id with it.

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { TaskPanel } from '../../apps/web/src/screens/task/Panel.tsx';
import { REQUEST } from './delete-request-support.tsx';
import { mount, unmountAll } from './perspective-support.tsx';
import { task, tick } from './task-page-stub.tsx';
import { bodyOf, serving } from './task-split-support.tsx';

afterEach(async () => {
  await unmountAll();
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});

async function dock(grants: readonly string[]) {
  const server = serving({ deleteRequest: REQUEST }, { grants });
  const changed = vi.fn();
  const closed = vi.fn();
  const view = await mount(
    <TaskPanel
      client={server.client}
      grantKey="alpha:member"
      opening={{ taskKey: task().key, door: 'open', tab: null }}
      onChanged={changed}
      onClose={closed}
      docked
    />,
  );
  await tick();
  return { view, changed, closed, ...server };
}

describe('a request to delete the task, in the dock', () => {
  it('a person who may decide confirms it, and the panel closes', async () => {
    const { view, sent, changed, closed } = await dock(['task:decide']);
    await view.click('[data-task-panel] [data-act="confirm-delete"] button');
    await tick();
    expect(bodyOf(sent, 'task/confirm_delete')).toMatchObject([{ requestId: REQUEST.id }]);
    expect(changed).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('a person who may decide keeps the task, and the panel stays', async () => {
    const { view, sent, changed, closed } = await dock(['task:decide']);
    await view.click('[data-task-panel] [data-act="keep"] button');
    await tick();
    expect(bodyOf(sent, 'task/decline_delete')).toMatchObject([{ requestId: REQUEST.id }]);
    expect(changed).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();
  });

  it('a person who may not decide is offered no answer', async () => {
    const { view } = await dock(['task:write']);
    expect(view.find('[data-task-panel] [data-delete-request-waits]')).not.toBeNull();
    expect(view.find('[data-act="confirm-delete"]')).toBeNull();
    expect(view.find('[data-act="keep"]')).toBeNull();
  });
});

const ignore = (): void => {
  /* The case reads nothing from this call. */
};
const clients = ['first', 'second'].map((name) => ({ name, clientId: name }));
const steps = [
  {
    id: 'step',
    key: 'step',
    title: 'Prepare',
    state: null,
    done: false,
    archived: null,
    awaitingApproval: false,
    assignee: null,
    revision: 1,
  },
];

async function pageAndDock() {
  vi.stubEnv('VITE_OPS_TASK_SPLIT', 'true');
  const { client } = serving(
    { client: 'first', clientSet: true, hasContent: true, steps },
    { clients },
  );
  const view = await mount(
    <>
      <main>
        <TaskDetailScreen client={client} grantKey="alpha:member" taskKey={task().key} />
      </main>
      <TaskPanel
        client={client}
        grantKey="alpha:member"
        opening={{ taskKey: task().key, door: 'open', tab: null }}
        onChanged={ignore}
        onClose={ignore}
      />
    </>,
  );
  await tick();
  const all = (selector: string) => [...view.host.querySelectorAll<HTMLElement>(selector)];
  const press = async (selector: string, times: number): Promise<void> => {
    const found = all(selector);
    expect(found, selector).toHaveLength(times);
    await act(() => {
      for (const one of found) one.click();
    });
    await tick();
  };
  return { all, press };
}

it('a task page and a task in the dock use no id twice, and each label names its own control', async () => {
  const { all, press } = await pageAndDock();
  await press('[data-panel-field="name"]', 2);
  await press('[data-panel-field="duplicate"]', 2);
  await press('[aria-label="More actions"]', 1);
  await press('[data-task-action="duplicate"]', 1);
  expect(all('form[aria-label="Duplicate without contents"]')).toHaveLength(3);
  expect(all('textarea[data-writing="brief"]')).toHaveLength(2);

  const ids = all('[id]')
    .filter((one) => one.closest('svg') === null)
    .map((one) => one.id);
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);

  const strays = all('label[for]').filter((label) => {
    const named = all('[id]').find((one) => one.id === label.getAttribute('for'));
    return named !== undefined && named.closest('main') !== label.closest('main');
  });
  expect(strays.map((label) => label.textContent)).toEqual([]);
});
