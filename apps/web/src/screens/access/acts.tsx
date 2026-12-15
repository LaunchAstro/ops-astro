// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's confirmations: C58's End access, removing one grant and
// revoking an agent's delegation each wait on one of these before anything is
// sent. Giving access is the grant screen's (`grant.tsx`).

import type { ReactElement } from 'react';
import { Button, Card } from '@launchastro/ui';
import type {
  AccessGrant,
  AccessReadResult,
  PersonView,
} from '../../../../../packages/core-wire/src/index.ts';
import { scopeWords } from './rows.tsx';
import { keyWords } from './words.ts';

export function ConfirmEnd(props: {
  readonly person: PersonView;
  readonly onEnd: () => void;
  readonly onKeep: () => void;
}): ReactElement {
  return (
    <div data-confirm="end-access">
      <Card
        title={`End ${props.person.name}'s access?`}
        sub="Their login is deactivated, every session they hold ends and every grant they hold is revoked, in one act."
      >
        <span data-act="end">
          <Button variant="primary" onClick={props.onEnd}>
            End access now
          </Button>
        </span>
        <span data-act="keep">
          <Button variant="ghost" onClick={props.onKeep}>
            Keep access
          </Button>
        </span>
      </Card>
    </div>
  );
}

/** A person and one grant of theirs, waiting on the confirmation before `access.revoke`. */
export interface Revoking {
  readonly person: PersonView;
  readonly grant: AccessGrant;
}

export function ConfirmRevokeGrant(props: {
  readonly revoking: Revoking;
  readonly result: AccessReadResult;
  readonly onRevoke: () => void;
  readonly onKeep: () => void;
}): ReactElement {
  const { person, grant } = props.revoking;
  const over = scopeWords(grant.scope, props.result.clientRecords);
  return (
    <div data-confirm="revoke-grant">
      <Card
        title={`Remove ${person.name}'s ${keyWords(grant.collection, grant.action)} over ${over}?`}
        sub="Only this grant ends; their other grants and their login stay."
      >
        <span data-act="revoke">
          <Button variant="primary" onClick={props.onRevoke}>
            Remove
          </Button>
        </span>
        <span data-act="keep">
          <Button variant="ghost" onClick={props.onKeep}>
            Keep
          </Button>
        </span>
      </Card>
    </div>
  );
}

/** An agent's delegation, waiting on the confirmation before `delegation.revoke`. */
export function ConfirmRevokeDelegation(props: {
  readonly agent: AccessReadResult['agents'][number];
  readonly onRevoke: () => void;
  readonly onKeep: () => void;
}): ReactElement {
  return (
    <div data-confirm="revoke-delegation">
      <Card
        title={`Revoke the delegation for ${props.agent.purpose}?`}
        sub="The agent can no longer act under it; its other delegations stay."
      >
        <span data-act="revoke">
          <Button variant="primary" onClick={props.onRevoke}>
            Revoke delegation
          </Button>
        </span>
        <span data-act="keep">
          <Button variant="ghost" onClick={props.onKeep}>
            Keep delegation
          </Button>
        </span>
      </Card>
    </div>
  );
}
