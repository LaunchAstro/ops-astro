// SPDX-License-Identifier: AGPL-3.0-only
import { Shell, type ShellProps } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { buildStamp } from '../../app-state.ts';
import { ChatListProvider } from './chat-list.tsx';
import { ChatRail } from './chat-rail.tsx';
import { TaskRail } from './task-rail.tsx';

type ChatShellProps = Omit<ShellProps, 'build'> & {
  readonly reader: { readonly client: OperationsClient; readonly grantKey: string } | null;
};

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
            <TaskRail client={reader.client} grantKey={reader.grantKey} here={shell.here} />
          </>
        }
      />
    </ChatListProvider>
  );
}
