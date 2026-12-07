// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// review/305-pf-keep-2: the stored create identity is kept while Create's
// parts are still being written. A reload after the task and its subtask
// landed, but before Create finished, reopens the draft with the same
// identity; Create then replays the task and must not write again the
// subtask that already landed. The part left unanswered is a second subtask.

import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json, press, typeInto, unmountAll } from './perspective-support.tsx';
import { NEW_ID, NEW_KEY, create, draft, store, type Sent } from './draft-support.tsx';

afterEach(unmountAll);

/** The task and its first subtask land; the second subtask's first create never answers (the tab reloads). */
function server() {
  const sent: Sent[] = [];
  let lateSends = 0;
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const to = String(url).replace(/^.*?(\/[a-z]+\/[a-z_]+)$/u, '$1');
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Sent['body'];
    sent.push({ to, body });
    if (to === '/task/create' && body['parentId'] === undefined) {
      // The same identity replays the first answer.
      return Promise.resolve(json({ recordId: NEW_ID, revision: 1, detail: { key: NEW_KEY } }));
    }
    if ((body['fields'] as { title?: unknown } | undefined)?.title === 'Send the recap') {
      lateSends += 1;
      if (lateSends === 1) {
        return new Promise<Response>(() => {
          /* the tab reloaded before it answered */
        });
      }
    }
    return Promise.resolve(
      json({
        recordId: '66666666-6666-4666-8666-666666666666',
        revision: 1,
        detail: { key: 'Proj-Call-Client' },
      }),
    );
  }) as unknown as typeof globalThis.fetch;
  return {
    client: new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }),
    landed: () =>
      sent.filter(
        (one) =>
          one.to === '/task/create' &&
          one.body['parentId'] !== undefined &&
          (one.body['fields'] as { title?: unknown }).title === 'Call the client',
      ),
    creates: () =>
      sent.filter((one) => one.to === '/task/create' && one.body['parentId'] === undefined),
  };
}

describe('review/305-pf-keep-2 a replayed create after a reload', () => {
  it('does not write again the subtask that already landed on the task', async () => {
    const storage = store();
    const api = server();
    const opened = await draft({ client: api.client, storage });
    await typeInto(opened.view, '#panel-draft-name', 'New brief');
    await typeInto(opened.view, '#panel-draft-steps', 'Call the client');
    await press(opened.view, '#panel-draft-steps', 'Enter');
    await typeInto(opened.view, '#panel-draft-steps', 'Send the recap');
    await press(opened.view, '#panel-draft-steps', 'Enter');
    await create(opened.view);
    expect(api.landed(), 'the first Create wrote its first subtask').toHaveLength(1);
    await opened.view.unmount();

    const again = await draft({ client: api.client, storage });
    await create(again.view);
    const [first, second] = api.creates().map((one) => one.body['operationId']);
    expect(second, 'the reopened draft replays the same create').toBe(first);
    expect(api.landed(), 'the replayed create wrote the landed subtask a second time').toHaveLength(
      1,
    );
  });
});
