// SPDX-License-Identifier: AGPL-3.0-only
//
// The panel keeps the reader's Away form mounted while Team waits for the first unread
// conversation. Chat and the panel share the directory, including refresh after a save.

import { useCallback, useEffect, useState, type ReactElement } from 'react';
import {
  TeamPanel,
  useStaffProfiles,
  type AvailabilityChange,
  type Teammate,
} from '@launchastro/ui';
import type { TeamMemberView } from '../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../operations/client.ts';
import { TeamOutage } from './team/chat-absence.tsx';
import { DirectoryView, useChatDirectory } from './team/chat-directory.tsx';
import type { StorageLike } from '../session/storage-slot.ts';
import { describeRefusal } from '../records/submit.ts';
import { availabilitySaver } from './team/availability-saves.ts';
import { talkFor } from './team/asked.ts';
import { useChat } from './team/chat.ts';
import { useOutboxed } from './team/outbox.ts';

/** A member as the panel draws them: the first name under the face. */
function teammate(member: TeamMemberView): Teammate {
  return {
    personId: member.personId,
    name: member.name,
    short: member.name.split(/\s+/u).find((word) => word !== '') ?? member.name,
    away: member.availability?.state === 'away' ? { reason: member.availability.reason } : null,
  };
}

/**
 * The reader's own availability changes, through this screen's queue
 * (`team/availability-saves.ts`): the person's last choice is the one stored.
 */
function useSetAvailability(
  client: OperationsClient,
  grantKey: string,
  say: (because: string | null) => void,
  reload: () => void,
): (change: AvailabilityChange) => void {
  const [save] = useState(availabilitySaver);
  return (change) => {
    say(null);
    save(client, grantKey, change, (result) => {
      if (isRefusal(result)) say(describeRefusal(result));
      else if (isUnavailable(result)) say(result.because);
      else reload();
    });
  };
}

/** Refusals belong to the reader and transport that asked, including the first switched render. */
function useNotice(client: OperationsClient, grantKey: string) {
  const [notice, setNotice] = useState<{
    readonly owner: string;
    readonly client: OperationsClient;
    readonly because: string | null;
  }>({ owner: grantKey, client, because: null });
  if (notice.owner !== grantKey || notice.client !== client) {
    setNotice({ owner: grantKey, client, because: null });
  }
  const setBecause = useCallback(
    (because: string | null) => {
      setNotice((was) =>
        was.owner === grantKey && was.client === client ? { ...was, because } : was,
      );
    },
    [client, grantKey],
  );
  const because = notice.owner === grantKey && notice.client === client ? notice.because : null;
  return [because, setBecause] as const;
}

export function TeamScreen(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** The whole address the screen is drawn at: the page's, or the dock panel's place. */
  readonly address?: string;
  /** Where the tab keeps unsent chat words across a reload; null keeps them in memory only. */
  readonly storage?: StorageLike | null;
}): ReactElement {
  const { client } = props;
  const { refresh } = useStaffProfiles();
  useEffect(refresh, [refresh]);
  const team = useChatDirectory(props);
  const { state, reload } = team;
  const [because, setBecause] = useNotice(client, props.grantKey);
  const me = state.outcome === 'ready' ? state.value.you : undefined;
  const chat = useChat(client, props.grantKey, setBecause, null, me);
  const outboxed = useOutboxed(client, props.grantKey, props.storage ?? null, chat.run);
  const onSetAvailability = useSetAvailability(client, props.grantKey, setBecause, reload);

  return (
    <div className="stack">
      <DirectoryView team={team}>
        {(value) => (
          <TeamPanel
            key={props.grantKey}
            people={value.people?.map((member) => teammate(member)) ?? null}
            me={value.you}
            onSetAvailability={onSetAvailability}
            work={null}
            conversations={outboxed(talkFor(chat, value.you, props.address))}
          />
        )}
      </DirectoryView>
      {state.outcome === 'ready' ? <TeamOutage chat={chat} /> : null}
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </div>
  );
}
