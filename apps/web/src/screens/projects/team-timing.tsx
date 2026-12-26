// SPDX-License-Identifier: AGPL-3.0-only
//
// #3660 (owner decision Q77): who is timing what now, for an owner or admin
// of the business, each counting up from their start. The read refuses anyone
// else, and a refused read draws nothing and follows no live topic. The list
// re-reads when a timer in the business starts or stops, told on the reader's own
// `account` topic, and on the tab's floor.

import type { ReactElement } from 'react';
import { Card } from '@launchastro/ui';
import type { TimeTeamResult } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import { useRead } from '../../data/use-read.ts';
import { Elapsed } from '../task/task-timer-clock.tsx';

export function TeamTiming(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
}): ReactElement | null {
  const { client, grantKey } = props;
  const { state } = useRead<TimeTeamResult>({
    grantKey,
    run: () => client.read<TimeTeamResult>('time.team', {}),
    deps: [client],
    live: { hub: hubOf(client), floor: false, topic: () => 'account' },
    rollup: tabRollupFloor(),
  });
  if (state.outcome !== 'ready' && state.outcome !== 'empty') return null;
  return (
    <div data-team-timing>
      <Card title="Timing now" flush>
        {state.value.running.length === 0 ? (
          <p className="card__sub">No one is timing anything right now.</p>
        ) : (
          <ul>
            {state.value.running.map((row) => (
              <li
                key={`${row.person.personId} ${row.task.id}`}
                className="ttime__logging"
                data-team-timing-row={row.person.personId}
              >
                <span className="ttime__label">{row.person.name}</span>
                <span>{row.task.title ?? row.task.key ?? 'Untitled task'}</span>
                <Elapsed startedAt={row.startedAt} className="ttime__clock" clock="team" />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
