// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import { usePageToolbar } from '@launchastro/ui';
import { RecordState } from '../../views/record-state.tsx';
import type { ClientsBoardProps } from './ClientsBoard.tsx';
import { Leads } from './Leads.tsx';
import { ReloadLeads, useNewLead } from './NewLead.tsx';

export function LeadsBoard(props: ClientsBoardProps): ReactElement {
  const toolbar = usePageToolbar();
  const { state, reload } = props.board;
  const lead = useNewLead(props.client);
  return (
    <RecordState state={state} subject="leads" onRetry={reload} keep>
      {(answer) => (
        <ReloadLeads value={reload}>
          <Leads
            rows={answer.clients}
            lead={lead}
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
