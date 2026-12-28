// SPDX-License-Identifier: AGPL-3.0-only
//
// A request to delete the task, answered in the dock task panel as on the task
// page (#3781), by a person the server says may answer it. A confirmed delete
// closes the panel: its task is in the bin, so there is nothing left to draw.

import type { ReactElement } from 'react';
import type { InternalTaskDetail as Task } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { DeleteRequest } from './DeleteRequest.tsx';
import { useTaskMay } from './may.ts';

interface PanelDeleteRequestProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly task: Task;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}

export function PanelDeleteRequest(props: PanelDeleteRequestProps): ReactElement {
  const may = useTaskMay(props.client, props.grantKey);
  return (
    <DeleteRequest
      client={props.client}
      task={props.task}
      disabled={false}
      mayAnswer={may.answerDelete}
      onAnswered={props.onChanged}
      onBinned={() => {
        props.onChanged();
        props.onClose();
      }}
    />
  );
}
