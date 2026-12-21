// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-4-8's Stage select is gone from the dock panel, and the Stage field from
// the task page's facts band: tags group the work now. The stored stage is left
// as it is: the panel never sends `task.set_stage`, and a change to another
// field names that field alone, so a stored stage is never cleared by a save.

import { afterEach, describe, expect, it } from 'vitest';
import { TASK_ID, found, page, tick } from './task-page-stub.tsx';
import { unmountAll } from './perspective-support.tsx';
import { panel, serving } from './panel-fields-support.tsx';

afterEach(unmountAll);

describe('MP-4-8 no Stage control', () => {
  it('the panel draws no Stage select for a task that holds a stage', async () => {
    const view = await panel(serving({ stage: 'trust' }).client);
    expect(view.find('#panel-field-stage')).toBeNull();
    expect(view.find('#panel-field-estimate')).not.toBeNull();
    await view.unmount();
  });

  it('a change to another field sends that field alone, leaving the stored stage and category', async () => {
    const { client, sent } = serving({ stage: 'trust', category: 'seo' });
    const view = await panel(client);
    await view.choose('#panel-field-estimate', '120');
    await tick();
    expect(sent.map((one) => [one.to, one.body['recordId'], one.body['fields']])).toStrictEqual([
      ['/task/update', TASK_ID, { estimated_minutes: 120 }],
    ]);
    await view.unmount();
  });

  it('the task page facts band draws no Stage field', async () => {
    const view = await page('Proj-Verity-Pacing', found({ stage: 'enquiries' }));
    expect(view.find('[data-field="stage"]')).toBeNull();
    expect(view.find('[data-field="status"]')).not.toBeNull();
    await view.unmount();
  });
});
