// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { Button } from '../kit/controls.tsx';

export interface BrowseChannel {
  readonly conversationId: string;
  readonly name: string;
  readonly about: string | null;
  readonly memberCount: number;
  readonly joined: boolean;
}

export function ChatBrowse(props: {
  readonly channels: readonly BrowseChannel[];
  readonly pending: string | null;
  readonly onJoin: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onCreate: () => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = props.channels.filter((one) =>
    `${one.name} ${one.about ?? ''}`.toLowerCase().includes(needle),
  );
  return (
    <section className="chat-browse" aria-label="Browse channels">
      <div className="chat-browse__bar">
        <h2>Browse channels</h2>
        <Button onClick={props.onCreate}>Create channel</Button>
      </div>
      <label className="field">
        Find a channel
        <input
          className="input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <p className="field__hint">Team channels are for staff. Clients cannot see or join them.</p>
      {shown.length === 0 ? (
        <p role="status">No channels found.</p>
      ) : (
        <ul className="chat-browse__list">
          {shown.map((one) => (
            <ChannelRow key={one.conversationId} one={one} {...props} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ChannelRow({
  one,
  ...props
}: Parameters<typeof ChatBrowse>[0] & { readonly one: BrowseChannel }): ReactElement {
  return (
    <li className="chat-browse__row">
      <div>
        <h3>#{one.name}</h3>
        {one.about === null || one.about === '' ? null : <p>{one.about}</p>}
        <span className="field__hint">
          {one.memberCount} {one.memberCount === 1 ? 'member' : 'members'}
          {one.joined ? ' · Joined' : ''}
        </span>
      </div>
      <Button
        disabled={props.pending !== null}
        onClick={() =>
          one.joined ? props.onOpen(one.conversationId) : props.onJoin(one.conversationId)
        }
      >
        {props.pending === one.conversationId ? 'Joining…' : one.joined ? 'Open' : 'Join'}
      </Button>
    </li>
  );
}
