// SPDX-License-Identifier: AGPL-3.0-only
//
// The run line under a task's name: how its agent work stands, the revision,
// and Restart after a stop that was not a finish (#1719). Drawn by the task
// page's header and by the split page (#3781).

import type { ReactElement } from 'react';
import type { InternalTaskDetail } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RunRestart } from './RunRestart.tsx';
import type { runLineOf } from './run-line.ts';

/** Restart's door: where it is sent, and what follows one that lands. */
export interface RestartDoor {
  readonly client: OperationsClient;
  readonly onRestarted: () => void;
}

export function RunStatus(props: {
  readonly task: InternalTaskDetail;
  readonly run: ReturnType<typeof runLineOf>;
  readonly restart: RestartDoor | undefined;
}): ReactElement {
  const { task, run, restart } = props;
  return (
    <>
      {run === null ? null : (
        <p className="card__sub" data-run={run.shape}>
          {run.words}{' '}
          <span
            className="tpr__revision"
            title={task.completedAt === null ? 'Not completed' : `Completed ${task.completedAt}`}
          >
            · Revision {task.revision}
          </span>
          {run.restart === undefined || restart === undefined ? null : (
            <>
              {' '}
              <RunRestart
                client={restart.client}
                recordId={task.id}
                lineageId={run.restart}
                onRestarted={restart.onRestarted}
              />
            </>
          )}
        </p>
      )}
      {run === null ? (
        <div className="card__sub tpr__revision">
          Revision {task.revision} ·{' '}
          {task.completedAt === null ? 'not completed' : `completed ${task.completedAt}`}
        </div>
      ) : null}
    </>
  );
}
