// SPDX-License-Identifier: AGPL-3.0-only
//
// Restart an onboarding from the step that stopped it (#4239). A press that got no answer needs no
// kept id: once restarted it runs, so another press is refused and the page is read again.

import { useRef, useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';

export function RestartOnboarding(props: {
  readonly client: OperationsClient;
  /** The stopped step's task. */
  readonly taskId: string;
  readonly onSettled: () => void;
}): ReactElement {
  const { client, taskId, onSettled } = props;
  const { busy, locked, because, run } = useCommand();
  /** Restarted: nothing more to press while the page reads it. */
  const [sent, setSent] = useState(false);
  // A second press can arrive before React disables the button.
  const pending = useRef(false);
  const restart = (): void => {
    if (pending.current || locked || sent) return;
    run(
      () => {
        pending.current = true;
        return client.mutate('onboarding.restart', { recordId: taskId });
      },
      (settlement) => {
        pending.current = false;
        if (settlement.kind === 'ok') setSent(true);
        if (settlement.kind !== 'unknown') onSettled();
      },
    );
  };
  return (
    <div data-step-restart>
      <Button disabled={locked || sent} onClick={restart}>
        {busy ? 'Restarting…' : 'Restart onboarding'}
      </Button>
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </div>
  );
}
