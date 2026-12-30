// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's onboarding, laid out as tasks in phases (C41-A, CS-15.2 and
// CS-15.4), for the client its address names. It draws no mockup surface: it is
// built from the kit alone, and the top bar names it, as it names every page.
//
// It reads `onboarding.read` and follows the board (#4201): starting an
// onboarding makes its tasks and each result is a comment on one, and both are
// told on that topic. A client without one is offered the templates the read
// names (#4236).

import type { ReactElement } from 'react';
import { Empty } from '@launchastro/ui';
import type { OnboardingReadResult } from '../../../../packages/core-wire/src/index.ts';
import { BOARD } from '../data/board-live.ts';
import { hubOf } from '../data/live.ts';
import { useRead } from '../data/use-read.ts';
import type { OperationsClient } from '../operations/client.ts';
import { RecordState } from '../views/record-state.tsx';
import { useTeam } from './clients/card-reads.ts';
import { RecordResult, takesResult, UnsavedResult, useStepResult } from './onboarding/result.tsx';
import { RestartOnboarding } from './onboarding/restart.tsx';
import { NotStarted, useStartOnboarding } from './onboarding/start.tsx';
import { OnboardingPhases } from './onboarding/steps.tsx';

interface OnboardingProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** The client the address names, if any. */
  readonly clientId: string | undefined;
}

const STATE = {
  running: 'Under way',
  stopped: 'Stopped: a person restarts it',
  done: 'Finished',
} as const;

function ClientOnboarding(props: OnboardingProps & { readonly clientId: string }): ReactElement {
  const { client, grantKey, clientId } = props;
  const team = useTeam(client, grantKey);
  // Above the read, so a failed one loses nothing chosen, typed or pressed without an answer.
  const starting = useStartOnboarding(client, clientId);
  const recording = useStepResult(client);
  const { state, reload } = useRead<OnboardingReadResult>({
    grantKey,
    run: async () => await client.read<OnboardingReadResult>('onboarding.read', { clientId }),
    deps: [client, clientId],
    live: { hub: hubOf(client), topic: () => BOARD },
  });
  return (
    <RecordState state={state} subject="onboarding" onRetry={reload} keep>
      {({ clientName, onboarding, templates, mayRecord, mayRestart }) =>
        onboarding === null ? (
          <NotStarted
            starting={starting}
            clientName={clientName}
            templates={templates}
            onSettled={reload}
          />
        ) : (
          <>
            <p data-onboarding-client>
              <strong>{clientName}</strong>{' '}
              <span className="t-2" data-onboarding-state>
                {STATE[onboarding.state]}
              </span>
            </p>
            <UnsavedResult onboarding={onboarding} recording={recording} />
            <OnboardingPhases
              onboarding={onboarding}
              team={team}
              act={(step) => {
                if (mayRestart && step.state === 'stopped') {
                  const { taskId } = step;
                  return <RestartOnboarding client={client} taskId={taskId} onSettled={reload} />;
                }
                return mayRecord && takesResult(onboarding, step) ? (
                  <RecordResult step={step} recording={recording} onSettled={reload} />
                ) : null;
              }}
            />
          </>
        )
      }
    </RecordState>
  );
}

export function OnboardingScreen(props: OnboardingProps): ReactElement {
  const { clientId } = props;
  return (
    <section className="page" data-screen="onboarding" data-onboarding>
      {clientId === undefined ? (
        <Empty
          title="No client chosen."
          description="This page shows one client’s onboarding: open it for a client."
        />
      ) : (
        // Another client or another person starts the page over.
        <ClientOnboarding key={`${props.grantKey}:${clientId}`} {...props} clientId={clientId} />
      )}
    </section>
  );
}
