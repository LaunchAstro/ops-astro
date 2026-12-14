// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's acts that wait on a confirmation before anything is
// sent: ending a person's access (`access.end`), removing one grant
// (`access.revoke`) and revoking an agent's delegation (`delegation.revoke`).
// The confirmations stay open across a move between the members list and a
// person's page; one whose grant or delegation a reread no longer lists closes.

import { useState, type ReactElement } from 'react';
import type { AccessReadResult, PersonView } from '../../../../../packages/core-wire/src/index.ts';
import { ConfirmEnd, ConfirmRevokeDelegation, ConfirmRevokeGrant, type Revoking } from './acts.tsx';
import type { Act, Send } from './use-act.tsx';
import { keyWords } from './words.ts';

type Agent = AccessReadResult['agents'][number];

/** Whether the read still lists a grant, on a team member or a client login. */
const listsGrant = (result: AccessReadResult, grantId: string): boolean =>
  [...result.team, ...result.clients].some((person) =>
    person.grants.some((grant) => grant.grantId === grantId),
  );

/** Revoking an agent's delegation, sent once its confirmation is pressed. */
function usePendingDelegation(send: Send, act: Act) {
  const [delegation, setDelegation] = useState<Agent | null>(null);
  const revoke = (agent: Agent): void => {
    setDelegation(null);
    void act(
      () => send('delegation.revoke', { delegationId: agent.delegationId }),
      `Revoked the delegation for ${agent.purpose}.`,
    );
  };
  // A confirmation whose delegation a reread no longer lists closes.
  const confirmation = (result: AccessReadResult): ReactElement | null =>
    delegation === null ||
    !result.agents.some((agent) => agent.delegationId === delegation.delegationId) ? null : (
      <ConfirmRevokeDelegation
        agent={delegation}
        onKeep={() => setDelegation(null)}
        onRevoke={() => revoke(delegation)}
      />
    );
  return { confirmation, onRevokeDelegation: setDelegation };
}

/**
 * The three acts that wait on a confirmation before anything is sent: ending a
 * person's access (`access.end`), revoking one grant (`access.revoke`) and
 * revoking an agent's delegation (`delegation.revoke`).
 */
export function usePending(send: Send, act: Act) {
  const [ending, setEnding] = useState<PersonView | null>(null);
  const [revoking, setRevoking] = useState<Revoking | null>(null);
  const endAccess = (person: PersonView): void => {
    setEnding(null);
    void act(
      () => send('access.end', { holderId: person.personId }),
      `Ended ${person.name}'s access: their login, sessions and grants.`,
    );
  };
  const revokeGrant = ({ person, grant }: Revoking): void => {
    setRevoking(null);
    void act(
      () => send('access.revoke', { grantId: grant.grantId }),
      `Removed ${person.name}'s ${keyWords(grant.collection, grant.action)}.`,
    );
  };
  const delegation = usePendingDelegation(send, act);
  const confirmations = (result: AccessReadResult): ReactElement => (
    <>
      {delegation.confirmation(result)}
      {/* A confirmation whose grant a reread no longer lists closes: it would name a gone grant. */}
      {revoking === null || !listsGrant(result, revoking.grant.grantId) ? null : (
        <ConfirmRevokeGrant
          revoking={revoking}
          result={result}
          onKeep={() => setRevoking(null)}
          onRevoke={() => revokeGrant(revoking)}
        />
      )}
      {ending === null ? null : (
        <ConfirmEnd
          person={ending}
          onKeep={() => setEnding(null)}
          onEnd={() => endAccess(ending)}
        />
      )}
    </>
  );
  const onRevokeGrant = (person: PersonView, grant: Revoking['grant']): void =>
    setRevoking({ person, grant });
  return {
    confirmations,
    onEnd: setEnding,
    onRevokeGrant,
    onRevokeDelegation: delegation.onRevokeDelegation,
  };
}
