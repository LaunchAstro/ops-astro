// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { usePageToolbar } from '@launchastro/ui';
import type { ClientBoardResult } from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import type { CallResult } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import type { ClientsBoardProps } from './ClientsBoard.tsx';
import { Leads } from './Leads.tsx';
import { ReloadLeads } from './NewLead.tsx';

function boardOrUnavailable(answer: CallResult<ClientBoardResult>): CallResult<ClientBoardResult> {
  if (!('ok' in answer) || Array.isArray(answer.value.clients)) return answer;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

/** The same authorised client read as Clients, refreshed on the agency rollup floor. */
export function LeadsBoard(props: ClientsBoardProps): ReactElement {
  const toolbar = usePageToolbar();
  const { state, reload } = useRead<ClientBoardResult>({
    grantKey: props.grantKey,
    run: async () =>
      boardOrUnavailable(await props.client.read<ClientBoardResult>('client.board', {})),
    deps: [props.client],
    rollup: tabRollupFloor(),
  });
  return (
    <RecordState state={state} subject="leads" onRetry={reload} keep>
      {(answer) => (
        <ReloadLeads value={reload}>
          <Leads
            rows={answer.clients}
            client={props.client}
            grantKey={props.grantKey}
            onOpen={props.openClient}
            onCreated={props.openClient}
            toolbar={props.hidden === true ? null : toolbar}
            inline={toolbar === null}
          />
        </ReloadLeads>
      )}
    </RecordState>
  );
}
