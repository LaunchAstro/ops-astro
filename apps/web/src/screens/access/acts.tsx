// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's acts: giving one person one permission over the
// whole business or one client (C32, `access.grant`), giving a teammate the
// staff preset's keys in one act (#2559, `access.grant_preset`), and the
// confirmation C58's End access waits on before anything is sent. Under Give
// access, Preview access draws the chosen teammate's preview (`preview.tsx`, U14).

import { useState, type FormEvent, type ReactElement } from 'react';
import { Button, Card, Select, type Option } from '@launchastro/ui';
import {
  ACCESS_PRESETS,
  GRANTABLE_KEYS,
  type AccessGrant,
  type AccessReadResult,
  type PersonView,
} from '../../../../../packages/core-wire/src/index.ts';
import { PreviewAccess } from './preview.tsx';
import type { Act, Send } from './use-act.tsx';
import { offeredClients, scopeWords } from './rows.tsx';
import { keyWords } from './words.ts';

const WHOLE_BUSINESS = '';

/** One kit select, marked by the field it fills so a check can find it. */
function Choice(props: {
  readonly field: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly Option[];
}): ReactElement {
  return (
    <div data-field={props.field}>
      <Select
        label={props.label}
        value={props.value}
        onChange={props.onChange}
        options={props.options}
      />
    </div>
  );
}

const KEYS: readonly Option[] = GRANTABLE_KEYS.map((each) => {
  const [collection = '', action = ''] = each.split(':');
  return { value: each, label: keyWords(collection, action) };
});

export function GiveAccess(props: {
  readonly result: AccessReadResult;
  readonly busy: boolean;
  readonly onGive: (holder: PersonView, key: string, clientId: string | null) => void;
}): ReactElement {
  // access.grant needs an active membership, which a client never holds.
  const people = props.result.team;
  const [holder, setHolder] = useState('');
  const [key, setKey] = useState('');
  const [scope, setScope] = useState(WHOLE_BUSINESS);
  const chosen = people.find((person) => person.personId === holder);
  const over = [
    { value: WHOLE_BUSINESS, label: 'The whole business' },
    ...offeredClients(props.result),
  ];
  const give = (event: FormEvent): void => {
    event.preventDefault();
    if (chosen === undefined || key === '') return;
    props.onGive(chosen, key, scope === WHOLE_BUSINESS ? null : scope);
  };
  return (
    <div data-access="give">
      <Card title="Give access" sub="One permission, over the whole business or one client">
        <form className="stack" onSubmit={give}>
          <Choice
            field="holder"
            label="Person"
            value={holder}
            onChange={setHolder}
            options={people.map((person) => ({ value: person.personId, label: person.name }))}
          />
          <Choice field="key" label="Permission" value={key} onChange={setKey} options={KEYS} />
          <Choice field="scope" label="Over" value={scope} onChange={setScope} options={over} />
          <div className="btnrow">
            <Button
              type="submit"
              variant="primary"
              busy={props.busy ? 'Giving access…' : undefined}
              disabled={chosen === undefined || key === ''}
            >
              Give access
            </Button>
          </div>
        </form>
        <PreviewAccess people={people} holder={holder} clients={props.result.clientRecords} />
      </Card>
    </div>
  );
}

/** What each staff key lets a teammate do, in the words the card shows. */
const STAFF_WORDS: Readonly<Record<string, string>> = {
  'task:read': 'See tasks',
  'task:write': 'Make and change tasks',
  'time:write': 'Time their work',
  'task:comment': 'Post notes and mention people',
  'person:read': 'See and pick people',
  'docs:read': 'Read Docs',
};

const STAFF_KEYS: readonly string[] = ACCESS_PRESETS['staff'] ?? [];

/** #2559: Give staff access sends the preset for the chosen teammate. */
export const giveStaffWith =
  (send: Send, act: Act) =>
  (holder: PersonView): void => {
    const body = { holderId: holder.personId, preset: 'staff' };
    void act(() => send('access.grant_preset', body), `Gave ${holder.name} staff access.`);
  };

/** The grants Give staff access adds, named before it is pressed. */
function StaffKeys(): ReactElement {
  return (
    <ul className="stack" data-staff-keys>
      {STAFF_KEYS.map((key) => (
        <li key={key} data-staff-key={key}>
          {STAFF_WORDS[key] ?? key}{' '}
          <span className="card__sub" data-code>
            {key}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * #2559: Give staff access. The card names every grant it will add before it
 * is pressed; each is an ordinary grant over the whole business that the lists
 * above show and revoke on its own. Keys the person already holds stay as they are.
 */
export function GiveStaffAccess(props: {
  readonly result: AccessReadResult;
  readonly busy: boolean;
  readonly onGive: (holder: PersonView) => void;
}): ReactElement {
  const people = props.result.team;
  const [holder, setHolder] = useState('');
  const chosen = people.find((person) => person.personId === holder);
  const give = (event: FormEvent): void => {
    event.preventDefault();
    if (chosen !== undefined) props.onGive(chosen);
  };
  return (
    <div data-access="give-staff">
      <Card
        title="Give staff access"
        sub="Everything a teammate needs to work on tasks, over the whole business, in one step"
      >
        <form className="stack" onSubmit={give}>
          <Choice
            field="staff-holder"
            label="Person"
            value={holder}
            onChange={setHolder}
            options={people.map((person) => ({ value: person.personId, label: person.name }))}
          />
          <StaffKeys />
          <p className="card__sub">
            Each is its own grant: revoke any one in the list above. Keys they already hold stay as
            they are.
          </p>
          <div className="btnrow">
            <Button
              type="submit"
              variant="primary"
              busy={props.busy ? 'Giving staff access…' : undefined}
              disabled={chosen === undefined}
            >
              Give staff access
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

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
