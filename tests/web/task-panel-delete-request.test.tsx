// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3781: the dock task panel answers a request to delete the task as the split
// page does, only for a person whose `session.capabilities` hold task:decide.

import { afterEach, describe, expect, it, vi } from 'vitest';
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
