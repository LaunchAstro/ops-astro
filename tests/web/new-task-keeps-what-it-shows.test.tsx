// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// New task keeps exactly what it shows (#2586, Sol S2621-1 and S2621-2). The
// creator, once shown as the assignee after the person's first edit, is kept
// with the draft, as is one shown after a name typed at the door was kept, so
// a reopen shows the same assignee. A draft kept from
// before the change, whose Create is let go, drops the parts New task no
// longer shows, so a new Create never writes a hidden note.

import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import type { DraftScope } from '../../apps/web/src/screens/task/DraftPanel.tsx';
import { prefillOf } from '../../apps/web/src/screens/task/task-prefill.ts';
import {
  emptyDraft,
  keepDraft,
  newAttempt,
  readAttempt,
  readDraft,
} from '../../apps/web/src/screens/task/task-draft.ts';
import { ADA, create, draft, store, valueOf } from './draft-support.tsx';
import { json, typeInto } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

const ME = '11111111-1111-4111-8111-111111111111';
const HELD = '33333333-3333-4333-8333-333333333333';

const team = (): Response =>
  json({ ok: true, you: ME, people: [{ personId: ME, name: 'Ada Alpha', availability: null }] });

/** A server whose `team.list` answers when `answer` is called; every write recorded. */
function serving(refuse: readonly string[] = []) {
  const paths: string[] = [];
  const waiting: ((response: Response) => void)[] = [];
  const fetch = ((url: string | URL, init?: RequestInit) => {
    const to = String(url).replace(/^.*?(\/[a-z]+\/[a-z_]+)$/u, '$1');
    if (to === '/team/list')
      return new Promise<Response>((resolve) => {
        waiting.push(resolve);
      });
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      operationId?: string;
    };
    paths.push(to);
    if (refuse.includes(String(body.operationId)))
      return Promise.resolve(json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404));
    const comment = to === '/task/comment';
    return Promise.resolve(
      json({
        recordId: '7c1e5a52-0b43-4c1f-9d1a-1b2c3d4e5f60',
        revision: 1,
        detail: comment
          ? { commentId: '88888888-8888-4888-8888-888888888888' }
          : { key: 'Proj-New' },
      }),
    );
  }) as unknown as typeof globalThis.fetch;
  const answer = async (): Promise<void> => {
    for (const each of waiting.splice(0)) each(team());
    await tick();
    await tick();
  };
  return {
    client: new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }),
    paths,
    answer,
  };
}

let opened: Awaited<ReturnType<typeof draft>> | undefined;
afterEach(async () => {
  await opened?.view.unmount();
  opened = undefined;
});

it('keeps the creator shown after the first edit, so a reopen shows the same assignee', async () => {
  const storage = store();
  const api = serving();
  opened = await draft({ client: api.client, storage });
  await typeInto(opened.view, '#panel-draft-name', 'Fix the menu');
  await api.answer();
  expect(valueOf(opened.view, '#panel-draft-owner')).toBe(`person:${ME}`);
  await opened.view.unmount();
  opened = await draft({ client: serving().client, storage });
  expect(valueOf(opened.view, '#panel-draft-name')).toBe('Fix the menu');
  expect(valueOf(opened.view, '#panel-draft-owner')).toBe(`person:${ME}`);
});

it('keeps the creator shown after a name typed at the door was kept', async () => {
  const storage = store();
  const api = serving();
  const scope: DraftScope = {
    clientId: null,
    from: 'Projects',
    prefill: prefillOf({ from: 'Projects', title: 'Door-typed task' }, new Date(2026, 11, 7)),
  };
  opened = await draft({ client: api.client, storage, scope });
  await api.answer();
  expect(valueOf(opened.view, '#panel-draft-owner')).toBe(`person:${ME}`);
  await opened.view.unmount();
  opened = await draft({ client: serving().client, storage });
  expect(valueOf(opened.view, '#panel-draft-name')).toBe('Door-typed task');
  expect(valueOf(opened.view, '#panel-draft-owner')).toBe(`person:${ME}`);
});

it('a creator answer after another view sent a Create leaves that Create as sent', async () => {
  const storage = store();
  const api = serving();
  opened = await draft({ client: api.client, storage });
  // Another view of this person's New task sends its Create before the answer lands.
  keepDraft(storage, ADA, { ...emptyDraft(null), title: 'Sent elsewhere' }, newAttempt(HELD));
  await api.answer();
  expect(readAttempt(storage, ADA)?.id).toBe(HELD);
  expect(readDraft(storage, ADA)?.owner).toBeNull();
});

it('a kept Create let go drops the hidden note, so a new Create writes none', async () => {
  const storage = store();
  const held = { ...emptyDraft(null), title: 'Held task', note: 'Hidden legacy note' };
  keepDraft(storage, ADA, held, newAttempt(HELD));
  const api = serving([HELD]);
  opened = await draft({ client: api.client, storage });
  await create(opened.view);
  expect(opened.view.host.querySelector('[data-draft="let-go"]')).not.toBeNull();
  await opened.view.click('[data-draft="let-go"]');
  await tick();
  await create(opened.view);
  expect(opened.outcome.created).toBe('Proj-New');
  expect(api.paths).not.toContain('/task/comment');
});
