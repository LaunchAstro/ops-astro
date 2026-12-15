// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's agent credentials as `credential.list` answers them
// (#1837): the caller's own live ones, or every person's for a holder of
// `access:manage`, so one made before this page was opened can be revoked
// here, by its id. Each row says what it is for, what it may do (its scope)
// and until when, and whose it is when it is not the caller's. The list holds
// no secret: the server never sends one. It is read under the session's grant
// key, so a business or person switch starts a new read and drops the rows
// drawn for the last one.

import type { ReactElement } from 'react';
import { Button, Chip } from '@launchastro/ui';
import { useRead } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import type {
  AgentCredentialView,
  CredentialListResult,
} from '../../../../../packages/core-wire/src/index.ts';

/** The list read, again on `reload` after each act that changed it. */
export const useCredentialList = (client: OperationsClient, grantKey: string) =>
  useRead<CredentialListResult>({
    live: { hub: hubOf(client), floor: false, topic: () => 'access' },
    rollup: tabRollupFloor(),
    grantKey,
    run: () => client.read<CredentialListResult>('credential.list', {}),
    isEmpty: (value) => value.credentials.length === 0,
    deps: [client],
  });

function Row(props: {
  readonly one: AgentCredentialView;
  readonly yours: boolean;
  readonly revoked: boolean;
  readonly busy: boolean;
  readonly onRevoke: () => void;
}): ReactElement {
  const { one } = props;
  const whose = props.yours ? '' : ` · ${one.person.name}`;
  return (
    <div className="setrow" data-credential={one.credentialId}>
      <span>
        {one.purpose}
        {` · ${one.scope.map((key) => `${key.collection}:${key.action}`).join(', ')}`}
        {` · until ${new Date(one.expiresAt).toLocaleString()}`}
        {whose}
      </span>
      {props.revoked ? (
        <Chip>Revoked</Chip>
      ) : (
        <span data-act="revoke">
          <Button onClick={props.onRevoke} disabled={props.busy}>
            Revoke credential
          </Button>
        </span>
      )}
    </div>
  );
}

export function CredentialRows(props: {
  readonly state: ReadState<CredentialListResult>;
  readonly reload: () => void;
  /** The signed-in person, so another person's row can name its person. */
  readonly personId: string;
  /** Revoked here, and still drawn until the list read again drops them. */
  readonly revoked: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onRevoke: (one: AgentCredentialView) => void;
}): ReactElement {
  return (
    <RecordState
      state={props.state}
      subject="agent credentials"
      onRetry={props.reload}
      keep
      empty={<p className="card__sub">No live agent credential.</p>}
    >
      {(result) => (
        <div className="set">
          {result.credentials.map((one) => (
            <Row
              key={one.credentialId}
              one={one}
              yours={one.person.personId === props.personId}
              revoked={props.revoked.has(one.credentialId)}
              busy={props.busy}
              onRevoke={() => props.onRevoke(one)}
            />
          ))}
        </div>
      )}
    </RecordState>
  );
}
