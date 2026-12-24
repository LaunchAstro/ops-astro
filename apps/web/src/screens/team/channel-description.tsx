// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ChatDescription } from '@launchastro/ui';
import type { ChatConversationView } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { membership, RoomAttempts, useAttempts, useChannelWrite } from './channel-write.ts';

type Draft = {
  room: string;
  reader: string;
  about: string;
  local: OperationsClient | null;
};
type EditorState = [Draft | null, (draft: Draft | null) => void];
const Editor = createContext<EditorState | null>(null);

function useEditor() {
  const editor = useContext(Editor);
  if (!editor) throw new Error('Missing ChatWrites');
  return editor;
}

// The team read can remount ChatSession while the same reader changes client.
export function ChatWrites(props: { readonly grantKey: string; readonly children: ReactNode }) {
  const attempts = useAttempts(props.grantKey);
  const editor = useState<Draft | null>(null);
  return (
    <RoomAttempts value={attempts}>
      <Editor value={editor}>{props.children}</Editor>
    </RoomAttempts>
  );
}

export function useDescription(
  props: { readonly client: OperationsClient; readonly grantKey: string },
  reader: string,
  view: ChatConversationView | undefined,
  listed: boolean,
) {
  const [draft, setDraft] = useEditor();
  const room =
    view?.canManage && view.joinedAt !== null && view.members.includes(reader)
      ? membership(view)
      : null;
  // Without a join timestamp we cannot carry a draft to another client.
  const local = view?.joinedAt ? null : props.client;
  const editing =
    draft !== null && draft.room === room && draft.reader === reader && draft.local === local;
  const write = useChannelWrite(props.client, props.grantKey, view, editing);
  useEffect(() => {
    if (listed && draft && !editing) setDraft(null);
  }, [listed, draft, editing, setDraft]);
  const close = () => setDraft(null);
  return {
    open: room ? () => setDraft({ room, reader, local, about: view?.about ?? '' }) : null,
    dialog:
      editing && view ? (
        <ChatDescription
          about={draft.about}
          onChange={(about) => setDraft({ ...draft, about })}
          pending={write.pending}
          because={write.because}
          onClose={close}
          onSave={(about) =>
            write.run(
              'chat.rename_group',
              { conversationId: view.conversationId, about },
              close,
              'description',
            )
          }
        />
      ) : null,
  };
}
