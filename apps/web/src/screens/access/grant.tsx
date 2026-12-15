// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's grant screen for one team member: a scope picker
// (the whole business, or the clients picked), a search with Bulk select
// beside it, and the grid of permissions (`grant-grid.tsx`), each with its
// level ticks View, Edit and Full access. A level already held over the scope
// is ticked and fixed. Review names the grants it will make, in plain words;
// only its confirmation sends anything (`grant-review.tsx`), and changing any
// choice closes it. After a reread the review offers only what the server
// still lacks, never more. Bulk select gives View wherever it is offered
// without taking anything away, clears the choices, or gives the staff set in
// one act (`access.grant_preset`).

import { useEffect, useState, type ReactElement } from 'react';
import { Button, Card, SearchBox } from '@launchastro/ui';
import type { AccessReadResult } from '../../../../../packages/core-wire/src/index.ts';
import { toggled, useChoices, type Choices } from './grant-choices.ts';
import { Grid, Tick } from './grant-grid.tsx';
import { Bulk, ScopePicker, type BulkPick } from './grant-pickers.tsx';
import { GrantReview, type GrantPlan, type GrantStep } from './grant-review.tsx';
import { offeredClients, scopeWords } from './rows.tsx';
import { AREAS, type Area } from './words.ts';

type Person = AccessReadResult['team'][number];

/** The areas a search leaves, each holding only the permissions it matches. */
const searched = (term: string): readonly Area[] =>
  AREAS.map((area) => ({
    id: area.id,
    name: area.name,
    permissions: area.permissions.filter((each) =>
      `${each.name} ${each.line} ${each.collection}`.toLowerCase().includes(term),
    ),
  })).filter((area) => area.permissions.length > 0);

/** The clients a grant over specific clients may pick: never an archived one. */
function ClientPicks(props: {
  readonly result: AccessReadResult;
  readonly picked: ReadonlySet<string>;
  readonly onPick: (clientId: string) => void;
}): ReactElement {
  return (
    <div className="btnrow">
      {offeredClients(props.result).map((client) => (
        <span key={client.value} data-client-pick={client.value}>
          <Tick
            label={client.label}
            words={client.label}
            checked={props.picked.has(client.value)}
            onChange={() => props.onPick(client.value)}
          />
        </span>
      ))}
    </div>
  );
}

/** The search box, Bulk select beside it, and the grid of the areas the search leaves. */
function Areas(props: {
  readonly choice: Choices;
  readonly result: AccessReadResult;
  readonly onBulk: (pick: BulkPick) => void;
}): ReactElement {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  return (
    <>
      <div className="permgrid__tools">
        <SearchBox
          label="Search permissions"
          value={search}
          onChange={setSearch}
          placeholder="Search permissions"
        />
        <Bulk onPick={props.onBulk} />
      </div>
      <Grid
        areas={searched(term)}
        searching={term !== ''}
        choice={props.choice}
        clientName={(id) => scopeWords({ kind: 'party', id }, props.result.clientRecords)}
      />
    </>
  );
}

/** The grant screen's card: scope, clients, the areas, and Review. */
function GrantChoices(props: {
  readonly person: Person;
  readonly result: AccessReadResult;
  readonly choice: Choices;
  readonly onBulk: (pick: BulkPick) => void;
  readonly busy: boolean;
  readonly onReview: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { person, result, choice } = props;
  return (
    <Card
      title={`Give ${person.name} access`}
      sub="Pick where it applies, then tick View, Edit or Full access for each permission."
    >
      <div className="stack">
        <ScopePicker scope={choice.scope} onScope={choice.setScope} />
        {choice.scope === 'clients' ? (
          <ClientPicks
            result={result}
            picked={choice.picked}
            onPick={(id) => choice.setPicked(toggled(choice.picked, id))}
          />
        ) : null}
        <Areas choice={choice} result={result} onBulk={props.onBulk} />
        <div className="permgrid__foot">
          <span data-act="cancel">
            <Button onClick={props.onCancel}>← Cancel</Button>
          </span>
          <span data-act="review">
            <Button
              variant="primary"
              disabled={!choice.ready || props.busy}
              onClick={props.onReview}
            >
              Review
            </Button>
          </span>
        </div>
      </div>
    </Card>
  );
}

export function GrantScreen(props: {
  readonly person: Person;
  readonly result: AccessReadResult;
  readonly busy: boolean;
  readonly onSend: (plan: GrantPlan, steps: readonly GrantStep[]) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { person, result } = props;
  const choice = useChoices(person);
  const [plan, setPlan] = useState<GrantPlan | null>(null);
  // A review binds the choices it was opened on: changing any of them closes it.
  useEffect(() => setPlan(null), [choice.choices]);
  const onBulk = (pick: BulkPick): void => {
    if (pick === 'staff') setPlan({ kind: 'staff' });
    else if (pick === 'read') choice.viewEverywhere();
    else choice.clear();
  };
  const send = (steps: readonly GrantStep[]): void => {
    if (plan === null) return;
    props.onSend(plan, steps);
    // The staff set is one act; a review of steps stays open until the read holds them all.
    if (plan.kind === 'staff') setPlan(null);
  };
  return (
    <div className="stack" data-access="grant">
      <span data-act="back">
        <Button variant="ghost" onClick={props.onClose}>{`← ${person.name}`}</Button>
      </span>
      <GrantChoices
        person={person}
        result={result}
        choice={choice}
        onBulk={onBulk}
        busy={props.busy}
        onReview={() => setPlan(choice.plan)}
        onCancel={props.onClose}
      />
      {plan === null ? null : (
        <GrantReview
          person={person}
          plan={plan}
          result={result}
          busy={props.busy}
          onBack={() => setPlan(null)}
          onSend={send}
        />
      )}
    </div>
  );
}
