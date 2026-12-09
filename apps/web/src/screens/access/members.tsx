// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's members list: one row per team member, client login and
// agent from `access.read`, each with a short access summary in plain words.
// A row opens that person's page; nothing on the list acts. A client is named
// only from the read's own records, and a scope the read does not list is said
// as that (`scopeWords`).

import { useState, type ReactElement } from 'react';
import { Button, Card, SearchBox, Table } from '@launchastro/ui';
import {
  ACCESS_PRESETS,
  type AccessPermission,
  type AccessReadResult,
  type ClientView,
} from '../../../../../packages/core-wire/src/index.ts';
import { scopeWords } from './rows.tsx';

type Person = AccessReadResult['team'][number];
type Agent = AccessReadResult['agents'][number];

const STAFF: ReadonlySet<string> = new Set(ACCESS_PRESETS['staff'] ?? []);
const keyOf = (each: AccessPermission): string => `${each.collection}:${each.action}`;

/** What a person was given, or for a client login what is shared with them. */
const heldBy = (person: Person): readonly AccessPermission[] =>
  person.grants.length > 0 ? person.grants : person.permissions;

/** "No access", "Staff" for exactly the staff set business-wide, else "Custom, n permissions". */
export function accessSummary(held: readonly AccessPermission[]): string {
  const keys = new Set(held.map((each) => keyOf(each)));
  if (keys.size === 0) return 'No access';
  const wholeBusiness = held.every((each) => each.scope.kind === 'business');
  if (wholeBusiness && keys.size === STAFF.size && [...keys].every((key) => STAFF.has(key)))
    return 'Staff';
  return `Custom, ${String(keys.size)} ${keys.size === 1 ? 'permission' : 'permissions'}`;
}

/** Where someone's access reaches, in one short phrase. */
export function reachSummary(
  held: readonly AccessPermission[],
  clients: readonly ClientView[],
): string {
  if (held.some((each) => each.scope.kind === 'business')) return 'Whole business';
  const parties = [
    ...new Set(held.filter((each) => each.scope.kind === 'party').map((each) => each.scope.id)),
  ];
  if (parties.length === 1) {
    const only = held.find((each) => each.scope.kind === 'party');
    return only === undefined ? 'Nothing' : scopeWords(only.scope, clients);
  }
  if (parties.length > 1) return `${String(parties.length)} clients`;
  return held.length > 0 ? 'One record' : 'Nothing';
}

const until = (at: string): string => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? 'Until it expires'
    : `Until ${date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

const COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'type', label: 'Type' },
  { key: 'access', label: 'Access' },
  { key: 'reaches', label: 'Reaches' },
  { key: 'status', label: 'Status' },
];

/** Where the members list sends a click: a person's page or an agent's. */
export type Open = (to: { readonly kind: 'person' | 'agent'; readonly id: string }) => void;

function personRow(person: Person, type: string, clients: readonly ClientView[], open: Open) {
  const held = heldBy(person);
  // A team member's grants with no live login answer no preview: they hold them but cannot use them.
  const unused = person.grants.length > 0 && person.permissions.length === 0;
  return {
    name: (
      <span data-person={person.personId}>
        <Button variant="ghost" onClick={() => open({ kind: 'person', id: person.personId })}>
          {person.name}
        </Button>
      </span>
    ),
    type,
    access: accessSummary(held),
    reaches: reachSummary(held, clients),
    status: unused ? 'No live login' : 'Active',
  };
}

function agentRow(agent: Agent, clients: readonly ClientView[], open: Open) {
  return {
    name: (
      <span data-agent={agent.delegationId}>
        <Button variant="ghost" onClick={() => open({ kind: 'agent', id: agent.delegationId })}>
          {`${agent.purpose}, for ${agent.person.name}`}
        </Button>
      </span>
    ),
    type: 'Agent',
    access: accessSummary(agent.permissions),
    reaches: reachSummary(agent.permissions, clients),
    status: until(agent.expiresAt),
  };
}

export function Members(props: {
  readonly result: AccessReadResult;
  readonly onOpen: Open;
}): ReactElement {
  const { result, onOpen } = props;
  const [search, setSearch] = useState('');
  const clients = result.clientRecords;
  const shows = (name: string): boolean => name.toLowerCase().includes(search.trim().toLowerCase());
  const rows = [
    ...result.team
      .filter((person) => shows(person.name))
      .map((person) => personRow(person, 'Team member', clients, onOpen)),
    ...result.clients
      .filter((person) => shows(person.name))
      .map((person) => personRow(person, 'Client login', clients, onOpen)),
    ...result.agents
      .filter((agent) => shows(`${agent.purpose} ${agent.person.name}`))
      .map((agent) => agentRow(agent, clients, onOpen)),
  ];
  return (
    <div data-access="members">
      <Card
        title="Members"
        sub="Everyone who can sign in or act here. Open a person to see and change their access."
        flush
      >
        <div className="stack">
          <SearchBox
            label="Search members"
            value={search}
            onChange={setSearch}
            placeholder="Search by name"
          />
          <Table caption="Members" columns={COLUMNS} rows={rows} />
        </div>
      </Card>
    </div>
  );
}
