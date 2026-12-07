// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-4-13 (DN-02, CS-4.37): a draft filed from a door opens empty but for the
// name typed there. The page's guesses (category, estimate, due, owner) and
// its client are not put on it, so Create writes only what the person chose,
// each by its own command. The guesses themselves are
// mp-4-13-prefill-from-the-page.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import type { DraftScope } from '../../apps/web/src/screens/task/DraftPanel.tsx';
import { prefillOf } from '../../apps/web/src/screens/task/task-prefill.ts';
import { typeInto, unmountAll } from './perspective-support.tsx';
import { NEW_ID, create, draft, server, store, valueOf } from './draft-support.tsx';

afterEach(unmountAll);

const OWNER_ID = 'b1111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-06T22:00:00Z');
const prefill = prefillOf(
  {
    from: 'Site health',
    subject: 'Checkout down',
    category: 'seo',
    clientId: 'a1111111-1111-4111-8111-111111111111',
    owner: { id: OWNER_ID, name: 'Len' },
  },
  NOW,
);
const DOOR: DraftScope = { clientId: prefill.clientId, from: 'Site health', prefill };

async function doorDraft() {
  const { client, sent } = server();
  const { view } = await draft({ client, scope: DOOR });
  await typeInto(view, '#panel-draft-name', 'Fix checkout');
  return { view, sent };
}

describe('MP-4-13 a draft filed from a door opens empty but for its name', () => {
  it('the page’s category, estimate, due, owner and client are not put on the draft', async () => {
    const { view } = await draft({ scope: { ...DOOR, prefill: { ...prefill, title: 'Typed' } } });
    expect(valueOf(view, '#panel-draft-name')).toBe('Typed');
    expect(valueOf(view, '#panel-draft-category')).toBe('');
    expect(valueOf(view, '#panel-draft-estimate')).toBe('');
    expect(valueOf(view, '#panel-draft-due')).toBe('');
    expect(valueOf(view, '#panel-draft-owner')).toBe('');
    expect(valueOf(view, '#panel-draft-client')).toBe('');
    expect(view.host.querySelector('[data-draft-admission]')).toBeNull();
  });
});

describe('MP-4-13 CS-4.37 Create writes only what was chosen on the draft', () => {
  it('a door’s guesses are not written: Create makes the task with its name alone', async () => {
    const { view, sent } = await doorDraft();
    await create(view);
    expect(sent.map((one) => one.to)).toStrictEqual(['/task/create']);
    expect(sent[0]?.body).toMatchObject({ fields: { title: 'Fix checkout' } });
  });

  it('a category chosen on the draft is what Create writes, by its own command', async () => {
    const { view, sent } = await doorDraft();
    await view.choose('#panel-draft-category', 'content');
    await create(view);
    expect(sent.map((one) => one.to)).toStrictEqual(['/task/create', '/task/set_category']);
    expect(sent[1]?.body).toMatchObject({ recordId: NEW_ID, fields: { category: 'content' } });
  });

  it('a kept draft comes back as left, whatever door reopens it (DN-04)', async () => {
    const storage = store();
    const first = await draft({ storage, scope: DOOR });
    await typeInto(first.view, '#panel-draft-name', 'Kept name');
    await first.view.choose('#panel-draft-category', 'seo');
    await first.view.unmount();
    const other = prefillOf({ from: 'Inbox', category: 'branding' }, NOW);
    const { view } = await draft({
      storage,
      scope: { clientId: null, from: 'Inbox', prefill: other },
    });
    expect(valueOf(view, '#panel-draft-name')).toBe('Kept name');
    expect(valueOf(view, '#panel-draft-category')).toBe('seo');
  });
});
