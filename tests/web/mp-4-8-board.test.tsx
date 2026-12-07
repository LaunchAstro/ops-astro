// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #2585: the task panel has no Project field. It draws no project choice and
// reads no project list, whatever board the server says the task is on.

import { afterEach, expect, it } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { panel, serving } from './panel-fields-support.tsx';

afterEach(unmountAll);

const WEBSITES = '44444444-4444-4444-8444-444444444444';

it.each([
  { board: { readable: true, id: WEBSITES, title: 'Website Projects' } },
  { board: null },
  { board: { readable: false } },
])('the panel offers no project choice and reads no project list ($board)', async (task) => {
  const served = serving(task, [], [{ id: WEBSITES, title: 'Website Projects' }]);
  const view = await panel(served.client);
  expect(view.find('#panel-field-board')).toBeNull();
  expect(view.host.textContent).not.toContain('Website Projects');
  expect(view.host.textContent).not.toContain('board you cannot open');
  expect(served.sent.map((one) => one.to)).not.toContain('/task/board');
  await view.unmount();
});
