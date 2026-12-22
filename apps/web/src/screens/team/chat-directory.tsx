// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { TeamListResult } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RETIRED, useRead, type UseReadLive } from '../../data/use-read.ts';
import { RecordState } from '../../views/record-state.tsx';

interface Reader {
  readonly client: OperationsClient;
  readonly grantKey: string;
}

const Directory = createContext<{
  readonly team: UseReadLive<TeamListResult>;
  readonly change: (update: (count: number) => number) => void;
} | null>(null);

function useNames({ client, grantKey }: Reader, needed: boolean) {
  return useRead<TeamListResult>({
    grantKey,
    breaks: (state) => state.outcome === 'denied',
    deps: [client, needed],
    run: () => (needed ? client.read<TeamListResult>('team.list', {}) : Promise.resolve(RETIRED)),
    isEmpty: (value) => value.people.length === 0,
  });
}

/** A channel-only rail needs no directory. Share one read while any screen needs names. */
export function ChatDirectory(props: Reader & { readonly children: ReactNode }) {
  const [count, change] = useState(0);
  const team = useNames(props, count > 0);
  return <Directory value={{ team, change }}>{props.children}</Directory>;
}

export function useChatDirectory(reader: Reader, needed = true) {
  const shared = useContext(Directory);
  const change = shared?.change;
  useEffect(() => {
    if (!needed || !change) return;
    change((count) => count + 1);
    return () => change((count) => count - 1);
  }, [change, needed]);
  const own = useNames(reader, needed && shared === null);
  return shared?.team ?? own;
}

export interface ChatMembers {
  readonly you: string;
  readonly people: TeamListResult['people'] | null;
  readonly retry?: (() => void) | undefined;
}

/** Keep the mounted editors, never a directory snapshot, through an outage and its retry. */
export function DirectoryView({
  team,
  children,
}: {
  readonly team: UseReadLive<TeamListResult>;
  readonly children: (members: ChatMembers) => ReactNode;
}) {
  const { state, reload, own, breaks } = team;
  const [reader, setReader] = useState<{ you: string; denials: number } | null>(null);
  const pending = state.outcome === 'loading';
  const directory = pending ? state.previous : state.outcome === 'ready' ? state.value : null;
  const sameReader = own && reader !== null && reader.denials === breaks;
  const retrying = pending || state.outcome === 'unavailable';
  const you = directory?.you ?? (sameReader && retrying ? reader.you : null);
  if (you === null || directory?.people.length === 0) {
    if (reader !== null) setReader(null);
    return (
      <RecordState<TeamListResult> state={state} subject="team" onRetry={reload} keep>
        {children}
      </RecordState>
    );
  }
  if (reader?.you !== you || reader.denials !== breaks) setReader({ you, denials: breaks });
  return (
    <div
      key={JSON.stringify([you, breaks])}
      className="readstate"
      data-outcome={state.outcome === 'unavailable' ? undefined : state.outcome}
      aria-busy={pending}
    >
      {state.outcome === 'unavailable' ? (
        <RecordState state={state} subject="team" onRetry={reload}>
          {() => null}
        </RecordState>
      ) : null}
      {children({
        you,
        people: directory?.people ?? null,
        retry: state.outcome === 'unavailable' ? reload : undefined,
      })}
    </div>
  );
}
