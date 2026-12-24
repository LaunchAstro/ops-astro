// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A comment whose answer was lost comes back after a reload from its kept copy
// (#3801). Sent again and refused because the task has moved on, its words,
// recipients and reply stay in the box, and the next Send is a new comment at
// the revision now shown. One that lands still empties the box.

import { expect, it } from 'vitest';
import { pathTo } from '../../apps/web/src/routes.ts';
import { ADA, response } from './internal-task-mentions-support.tsx';
import { BODY, compose, PARENT, world } from './p05-comment-recovery-support.tsx';
import { draftApp, draftTab, type Sent } from './projects-draft-app-support.tsx';

const STALE = { refused: true, code: 'VERSION_STALE', names: ['expectedRevision'], fixes: [] };
const POST = 'main [data-comment="post"]';

/** A comment whose answer was lost, and the page opened again on the same tab storage. */
async function reopened(retry: 'refused' | 'stored') {
  const server = world();
  const storage = draftTab();
  const path = pathTo('agency:task-detail', { key: 'Recovery-comment' });
  const first = await draftApp({ storage, path, reply: server.reply });
  await compose(first.view);
  const lost = first.sent.find((sent) => sent.path === '/task/comment')?.body;
  await first.view.unmount();
  let posts = 0;
  const app = await draftApp({
    storage,
    path,
    reply: async (sent: Sent) => {
      if (sent.path !== '/task/comment') return await server.reply(sent);
      posts += 1;
      if (posts > 1 || retry === 'stored') return await server.reply(sent);
      server.advance();
      return response(STALE, 409);
    },
  });
  const comments = () => app.sent.filter((sent) => sent.path === '/task/comment');
  return { app, lost, comments };
}

it('a refused retry leaves the whole comment ready to send again, once, as a new one', async () => {
  const { app, lost, comments } = await reopened('refused');
  expect(app.view.find('#comment-body')).toHaveProperty('value', BODY);
  await app.view.click(POST);
  expect(comments()[0]?.body).toEqual(lost);
  expect(app.view.find('#comment-body')).toHaveProperty('value', BODY);
  expect(app.view.find('#comment-body')).toHaveProperty('disabled', false);
  expect(app.view.find('[data-comment="replying"]')).not.toBeNull();
  await app.view.click(POST);
  const again = comments()[1]?.body;
  expect(comments()).toHaveLength(2);
  expect(again).toMatchObject({
    body: BODY,
    parentId: PARENT,
    mentions: [ADA],
    expectedRevision: 9,
  });
  expect(again?.['operationId']).not.toEqual(lost?.['operationId']);
  expect(app.view.find('#comment-body')).toHaveProperty('value', '');
});

it('a retry that lands empties the box', async () => {
  const { app, lost, comments } = await reopened('stored');
  await app.view.click(POST);
  expect(comments().map((sent) => sent.body)).toEqual([lost]);
  expect(app.view.find('#comment-body')).toHaveProperty('value', '');
});
