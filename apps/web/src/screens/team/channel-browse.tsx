// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { ChatBrowse } from '@launchastro/ui';
import type { ChatChannelsResult } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useRead } from '../../data/use-read.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import { RecordState } from '../../views/record-state.tsx';
import { pathTo } from '../../routes.ts';
import { useChannelWrite } from './channel-write.ts';

export function ChannelBrowse(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly navigate: (path: string) => void;
}) {
  const channels = useRead<ChatChannelsResult>({
    grantKey: props.grantKey,
    deps: [props.client],
    run: () => props.client.read('chat.channels', {}),
    rollup: tabRollupFloor(),
  });
  const write = useChannelWrite(props.client, props.grantKey);
  const [joining, setJoining] = useState<string | null>(null);
  const open = (id: string): void =>
    props.navigate(`${pathTo('agency:chat')}?conversation=${encodeURIComponent(id)}`);
  return (
    <>
      <RecordState state={channels.state} subject="channels" onRetry={channels.reload} keep>
        {(value) => (
          <ChatBrowse
            channels={value.channels}
            pending={write.pending ? joining : null}
            onOpen={open}
            onCreate={() => props.navigate(`${pathTo('agency:chat')}?create=channel`)}
            onJoin={(id) => {
              setJoining(id);
              write.run('chat.join', { conversationId: id }, open);
            }}
          />
        )}
      </RecordState>
      {write.because === null ? null : (
        <p className="field__error" role="alert">
          {write.because}
        </p>
      )}
    </>
  );
}
