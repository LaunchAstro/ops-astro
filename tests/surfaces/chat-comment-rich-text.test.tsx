// SPDX-License-Identifier: AGPL-3.0-only
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ChatMessages } from '../../packages/ui/src/surfaces/ChatMessages.tsx';
import { CommentThread } from '../../apps/web/src/screens/task/Thread.tsx';

it('renders saved chat formatting with safe links and visible mentions', () => {
  const html = renderToStaticMarkup(
    <ChatMessages
      conversationId="conversation"
      name="Planning"
      lastRead={null}
      me="author"
      people={[]}
      tasks={new Map()}
      target={null}
      onOpenTask={() => {}}
      onCopy={() => {}}
      messages={[
        {
          id: 'message',
          authorId: 'author',
          author: 'Ada',
          at: '2026-12-11T01:00:00Z',
          body: '**Plan** for @Tess\n\n- [Notes](https://example.org)',
        },
      ]}
    />,
  );
  expect(html).toContain('<strong>Plan</strong>');
  expect(html).toContain('@Tess');
  expect(html).toContain('<ul>');
  expect(html).toContain('rel="noopener noreferrer nofollow"');
});

it('renders saved comment formatting for the comment audience', () => {
  const html = renderToStaticMarkup(
    <CommentThread
      empty="No comments"
      actions={{
        onReply: () => {},
        onEdit: () => {},
        onDelete: () => {},
        editing: null,
        onEditing: () => {},
        busy: false,
      }}
      comments={[
        {
          id: 'comment',
          author: 'actor',
          authorName: 'Ada',
          own: true,
          source: 'web',
          signal: null,
          body: '**Plan** for @Tess\n\n++Important++',
          audience: 'internal',
          comment_type: 'note',
          posted_at: '2026-12-11T01:00:00Z',
          edited_at: null,
          parent: null,
        },
      ]}
    />,
  );
  expect(html).toContain('<strong>Plan</strong>');
  expect(html).toContain('<u>Important</u>');
});
