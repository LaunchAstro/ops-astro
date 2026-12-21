// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-4-8's Category select is gone from the dock panel, and the Category
// field from the task page's facts band: tags group the work now. The stored
// category is left as it is: the panel never sends `task.set_category`. The
// server side (refusals, audit, crossings, agent scope) is task-set-category's
// suites.

import { afterEach, describe, expect, it } from 'vitest';
import { found, page } from './task-page-stub.tsx';
import { unmountAll } from './perspective-support.tsx';
import { panel, serving } from './panel-fields-support.tsx';

afterEach(unmountAll);

describe('MP-4-8 no Category control', () => {
  it('the panel draws no Category select for a task that holds a category, and sends nothing', async () => {
    const { client, sent } = serving({ category: 'seo' });
    const view = await panel(client);
    expect(view.find('#panel-field-category')).toBeNull();
    expect(view.find('#panel-field-status')).not.toBeNull();
    expect(sent.filter((one) => one.to === '/task/set_category')).toStrictEqual([]);
    await view.unmount();
  });

  it('the task page facts band draws no Category field', async () => {
    const view = await page('Proj-Verity-Pacing', found({ category: 'seo' }));
    expect(view.find('[data-field="category"]')).toBeNull();
    await view.unmount();
  });
});
