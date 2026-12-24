// SPDX-License-Identifier: AGPL-3.0-only
import { Banner, Empty } from '@launchastro/ui';
import type { ChatModel } from './chat.ts';

function Outage({ retry }: { readonly retry: () => void }) {
  return (
    <div className="readstate" data-outcome="unavailable">
      <Banner
        tone="bad"
        lead="Chat is temporarily unavailable."
        action={
          <button type="button" className="btn" onClick={retry}>
            Try again
          </button>
        }
      >
        Some conversations could not be read.
      </Banner>
    </div>
  );
}

export function TeamOutage({ chat }: { readonly chat: ChatModel }) {
  if (chat.retryList) return <Outage retry={chat.retryList} />;
  if (chat.list === null || chat.list === 'none') return null;
  const missing = chat.list.filter((view) => chat.held[view.conversationId] === 'unavailable');
  if (missing.length === 0) return null;
  return (
    <Outage
      retry={() => {
        for (const view of missing) chat.reread(view.conversationId);
      }}
    />
  );
}

export function ChatAbsence({
  chat,
  requested,
}: {
  readonly chat: ChatModel;
  readonly requested: string | null;
}) {
  if (chat.retryList) return <Outage retry={chat.retryList} />;
  if (requested === null)
    return <Empty look="inline" title="Choose a conversation from Chat in the menu." />;
  const listed =
    chat.list !== 'none' && chat.list?.some((view) => view.conversationId === requested);
  const history = chat.held[requested];
  if (listed && history === 'unavailable') return <Outage retry={() => chat.reread(requested)} />;
  if (chat.list === null || (listed && history === undefined))
    return (
      <div className="readstate" data-outcome="loading" role="status">
        <Empty look="inline" title="Loading the conversation…" />
      </div>
    );
  return <Empty look="inline" title="This conversation is not available." />;
}
