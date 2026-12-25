// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's page for one person or one agent, drawn from
// `access.read`'s own row for them and nothing else, so each reread after an
// act redraws it. A person's live grants, a team member's or a client
// login's alike, are policy rows, one per scope, with clients that hold the
// same permissions sharing a row; a policy's Remove lists its grants, each
// removed alone by `access.revoke` once confirmed.
// What they may do now is the server's preview, in plain words, with the money
// step-up said in words. End access (`access.end`) is here, for a team member
// only. The `collection:action` code sits small beside the words, for support.

import { useState, type ReactElement } from 'react';
import { Button, Card, Chip } from '@launchastro/ui';
import type {
  AccessGrant,
  AccessReadResult,
  ClientView,
} from '../../../../../packages/core-wire/src/index.ts';
import { scopeWords } from './rows.tsx';
import { AccessLines, Code, MayDo } from './may-do.tsx';
import { keyWords, STEP_UP_WORDS } from './words.ts';

type Person = AccessReadResult['team'][number];
type Agent = AccessReadResult['agents'][number];

/** One place a policy applies to: keyed by its scope id, so two clients of one name stay two. */
interface Place {
  readonly key: string;
  readonly name: string;
}

/** One policy: a scope, what it applies to, and the grants behind it. */
interface Policy {
  readonly id: string;
  readonly scope: string;
  readonly appliesTo: readonly Place[];
  readonly grants: readonly AccessGrant[];
}

const keysOf = (grants: readonly AccessGrant[]): string =>
  [...new Set(grants.map((each) => `${each.collection}:${each.action}`))].toSorted().join(' ');

/** Grants of one scope kind, by the id of the client or record each is over, in read order. */
function byScope(grants: readonly AccessGrant[], kind: string): ReadonlyMap<string, AccessGrant[]> {
  const by = new Map<string, AccessGrant[]>();
  for (const each of grants)
    if (each.scope.kind === kind) {
      const id = each.scope.id ?? '';
      by.set(id, [...(by.get(id) ?? []), each]);
    }
  return by;
}

/** A person's grants as policies: the whole business, clients holding the same keys, each record. */
export function policiesOf(
  grants: readonly AccessGrant[],
  clients: readonly ClientView[],
): readonly Policy[] {
  const whole = grants.filter((each) => each.scope.kind === 'business');
  const byClient = byScope(grants, 'party');
  const byKeys = new Map<string, AccessGrant[]>();
  for (const held of byClient.values())
    byKeys.set(keysOf(held), [...(byKeys.get(keysOf(held)) ?? []), ...held]);
  const named = (held: readonly AccessGrant[]): readonly Place[] =>
    [...byScope(held, 'party').keys()].map((id) => ({
      key: id,
      name: scopeWords({ kind: 'party', id }, clients),
    }));
  return [
    ...(whole.length > 0
      ? [
          {
            id: 'business',
            scope: 'Whole business',
            appliesTo: [{ key: 'business', name: 'All of the business' }],
            grants: whole,
          },
        ]
      : []),
    // A client policy is known by its permissions, so an open Remove list stays on it across a reread.
    ...[...byKeys].map(([keys, held]) => ({
      id: `clients ${keys}`,
      scope: 'Specific clients',
      appliesTo: named(held),
      grants: held,
    })),
    // Each record is its own policy: its grants are that record's alone.
    ...[...byScope(grants, 'record')].map(([id, held]) => ({
      id: `record ${id}`,
      scope: 'One record',
      appliesTo: [{ key: id, name: 'One record' }],
      grants: held,
    })),
  ];
}

/** Each grant of a policy, each removed alone once confirmed. */
function RemoveList(props: {
  readonly policy: Policy;
  readonly clients: readonly ClientView[];
  readonly onRevoke: (grant: AccessGrant) => void;
}): ReactElement {
  return (
    <ul className="stack" data-policy-grants>
      {props.policy.grants.map((grant) => (
        <li key={grant.grantId}>
          {keyWords(grant.collection, grant.action)}, {scopeWords(grant.scope, props.clients)}{' '}
          <Code>{`${grant.collection}:${grant.action}`}</Code>{' '}
          <span data-revoke-grant={grant.grantId}>
            <Button variant="ghost" onClick={() => props.onRevoke(grant)}>
              Remove
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One policy's row: its scope, what it applies to, its access, and its Remove list. */
function PolicyRow(props: {
  readonly policy: Policy;
  readonly clients: readonly ClientView[];
  readonly removing: boolean;
  readonly onToggle: () => void;
  readonly onRevoke: (grant: AccessGrant) => void;
}): ReactElement {
  const { policy } = props;
  return (
    <tr data-policy={policy.id}>
      <td>
        <strong>{policy.scope}</strong>
      </td>
      <td>
        {policy.appliesTo.map((place) => (
          <span key={place.key} data-applies-to>
            <Chip>{place.name}</Chip>
          </span>
        ))}
      </td>
      <td>
        <AccessLines keys={policy.grants} />
        {props.removing ? (
          <RemoveList policy={policy} clients={props.clients} onRevoke={props.onRevoke} />
        ) : null}
      </td>
      <td className="r">
        <span data-policy-remove>
          <Button variant="ghost" onClick={props.onToggle}>
            {props.removing ? 'Close' : 'Remove…'}
          </Button>
        </span>
      </td>
    </tr>
  );
}

/** A person's policies, one row each, drawn in the kit's table style. */
function Policies(props: {
  readonly person: Person;
  readonly clients: readonly ClientView[];
  readonly onRevoke: (grant: AccessGrant) => void;
}): ReactElement {
  const [removing, setRemoving] = useState<string | null>(null);
  const policies = policiesOf(props.person.grants, props.clients);
  if (policies.length === 0) return <p className="card__sub">No access given yet.</p>;
  return (
    <div className="tablewrap">
      <table className="table">
        <caption className="visually-hidden">Access policies</caption>
        <thead>
          <tr>
            <th scope="col">Scope</th>
            <th scope="col">Applies to</th>
            <th scope="col">Access</th>
            <th scope="col" className="r" aria-label="Acts" />
          </tr>
        </thead>
        <tbody>
          {policies.map((policy) => (
            <PolicyRow
              key={policy.id}
              policy={policy}
              clients={props.clients}
              removing={removing === policy.id}
              onToggle={() => setRemoving(removing === policy.id ? null : policy.id)}
              onRevoke={props.onRevoke}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Back = (props: { readonly onBack: () => void }): ReactElement => (
  <span data-act="members">
    <Button variant="ghost" onClick={props.onBack}>
      ← Members
    </Button>
  </span>
);

/** End access, for a team member: their login, every session and every grant, in one act. */
function EndAccess(props: {
  readonly person: Person;
  readonly onEnd: (person: Person) => void;
}): ReactElement {
  const { person } = props;
  return (
    <Card title="End access" sub="Ends their login, every session and every grant, in one act.">
      <span data-end={person.personId}>
        <Button onClick={() => props.onEnd(person)}>End access</Button>
      </span>
    </Card>
  );
}

/** Give access, for a team member only: access.grant needs an active membership, which a client never holds. */
const GiveButton = (props: { readonly onGive: () => void }): ReactElement => (
  <span data-act="give">
    <Button variant="primary" onClick={props.onGive}>
      Give access
    </Button>
  </span>
);

export function PersonPage(props: {
  readonly person: Person;
  readonly team: boolean;
  readonly result: AccessReadResult;
  readonly onBack: () => void;
  readonly onRevokeGrant: (person: Person, grant: AccessGrant) => void;
  readonly onEnd: (person: Person) => void;
  readonly onGive: (person: Person) => void;
}): ReactElement {
  const { person, result } = props;
  const clients = result.clientRecords;
  return (
    <div className="stack" data-access="person" data-person-page={person.personId}>
      <Back onBack={props.onBack} />
      <Card
        title={person.name}
        sub={props.team ? 'Team member' : 'Client login'}
        actions={props.team ? <GiveButton onGive={() => props.onGive(person)} /> : null}
      >
        <Policies
          person={person}
          clients={clients}
          onRevoke={(grant) => props.onRevokeGrant(person, grant)}
        />
      </Card>
      <Card
        title="What they may do now"
        sub="As the server grants it now, read again after each change"
      >
        <MayDo
          permissions={person.permissions}
          clients={clients}
          stepUpWords={props.team ? STEP_UP_WORDS.team : STEP_UP_WORDS.clients}
        />
      </Card>
      {/* access.end needs an active membership, which a client never holds. */}
      {props.team ? <EndAccess person={person} onEnd={props.onEnd} /> : null}
    </div>
  );
}

export function AgentPage(props: {
  readonly agent: Agent;
  readonly clients: readonly ClientView[];
  readonly onBack: () => void;
  readonly onRevoke: (agent: Agent) => void;
}): ReactElement {
  const { agent } = props;
  return (
    <div className="stack" data-access="agent">
      <Back onBack={props.onBack} />
      <Card
        title={agent.purpose}
        sub={`Agent acting for ${agent.person.name}, on a live delegation`}
      >
        {agent.heldToRun ? (
          <p data-held-to-run>
            This agent has started its work, so it is held to that run. At most it may read its
            task, pick up the approved plan on it, send that run’s updates and ask for a website
            correction. It cannot comment on the task or edit it.
          </p>
        ) : null}
        <MayDo permissions={agent.permissions} clients={props.clients} />
        <span data-revoke={agent.delegationId}>
          <Button onClick={() => props.onRevoke(agent)}>Revoke delegation</Button>
        </span>
      </Card>
    </div>
  );
}
