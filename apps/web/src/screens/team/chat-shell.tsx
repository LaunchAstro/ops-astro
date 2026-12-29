// SPDX-License-Identifier: AGPL-3.0-only
import { useRef } from 'react';
import { Shell, type ShellProps } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { buildStamp } from '../../app-state.ts';
import { ChatListProvider, useChatList } from './chat-list.tsx';
import { ChatRail } from './chat-rail.tsx';
import { TaskRail } from './task-rail.tsx';

type ChatShellProps = Omit<ShellProps, 'build'> & {
  readonly reader: { readonly client: OperationsClient; readonly grantKey: string } | null;
};

/**
 * The Tasks group, asked for once the conversation list has had its first answer,
 * whatever it was: a page that opens sends no more reads at once for it (#4058).
 */
function TasksBehindChat(props: Parameters<typeof TaskRail>[0]) {
  const chat = useChatList();
  const answered = useRef(false);
  if (chat !== null && chat.state.outcome !== 'loading') answered.current = true;
  return answered.current ? <TaskRail {...props} /> : null;
}

export function ChatShell({ reader, ...shell }: ChatShellProps) {
  if (reader === null || shell.face !== 'agency') return <Shell {...shell} build={buildStamp()} />;
  return (
    <ChatListProvider key={reader.grantKey} client={reader.client} grantKey={reader.grantKey}>
      <Shell
        {...shell}
        build={buildStamp()}
        railExtra={
          <>
            <ChatRail
              client={reader.client}
              grantKey={reader.grantKey}
              here={shell.here}
              navigate={(href) => shell.onNavigate?.(href)}
            />
            <TasksBehindChat client={reader.client} grantKey={reader.grantKey} here={shell.here} />
          </>
        }
      />
    </ChatListProvider>
  );
}
