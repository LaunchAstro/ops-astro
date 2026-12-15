// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's grant review: what the grant screen will give, in plain
// words, place by place, waiting on its confirmation before anything is
// sent; and the sender that gives it. Each step is its own `access.grant`, the
// body the single grant always sent (clientId null over the whole business,
// else the client's id), sent one at a time through the held sender, so a
// write whose answer was lost goes again under its own id when the same grant
// is pressed again. A review names its steps once; a reread only takes away
// the steps it shows already held, and never adds one. The first refusal or
// lost answer stops the rest and, if anything may have gone in, the list is
// read again, so pressing again offers only what is still missing, each with
// its identical body. A first step refused outright changes nothing, so
// nothing is read again. The staff set is one `access.grant_preset`, as Give
// staff access sent it.

import type { ReactElement } from 'react';
import { Button, Card } from '@launchastro/ui';
import {
  ACCESS_PRESETS,
  type AccessReadResult,
  type PersonView,
} from '../../../../../packages/core-wire/src/index.ts';
import { describeFailure, type SubmitResult } from '../../records/submit.ts';
import { settle } from '../../records/use-command.ts';
import { scopeWords } from './rows.tsx';
import type { Act, Send } from './use-act.tsx';
import { accessWords, asksStepUp, STEP_UP_WORDS } from './words.ts';

/** One grant the review will make: a permission's action, over the whole business (null) or one client. */
export interface GrantStep {
  readonly collection: string;
  readonly action: string;
  readonly clientId: string | null;
}

/** What the review gives: the grant steps it names, or the staff set in one act. */
export type GrantPlan =
  | {
      readonly kind: 'steps';
      readonly steps: readonly GrantStep[];
      /** Null over the whole business, else the picked clients' ids. */
      readonly clients: readonly string[] | null;
    }
  | { readonly kind: 'staff' };

type Member = AccessReadResult['team'][number];

const STAFF = (ACCESS_PRESETS['staff'] ?? []).map((key) => {
  const [collection = '', action = ''] = key.split(':');
  return { collection, action, clientId: null };
});

type Clients = AccessReadResult['clientRecords'];

/** Whether the read lists a step's place: the whole business, or a client in its own records. */
const listed = (step: GrantStep, clients: Clients): boolean =>
  step.clientId === null || clients.some((client) => client.clientId === step.clientId);

/**
 * The steps of a plan the latest read does not yet hold, at places it still
 * lists: a reread only ever takes steps away.
 */
export function unresolved(
  plan: GrantPlan,
  person: Member,
  clients: Clients,
): readonly GrantStep[] {
  if (plan.kind === 'staff') return STAFF;
  return plan.steps.filter(
    (step) =>
      listed(step, clients) &&
      !person.grants.some(
        (grant) =>
          grant.collection === step.collection &&
          grant.action === step.action &&
          (step.clientId === null
            ? grant.scope.kind === 'business'
            : grant.scope.kind === 'party' && grant.scope.id === step.clientId),
      ),
  );
}

/** Steps grouped by where they apply, in order: the whole business, then each client. */
function byPlace(steps: readonly GrantStep[]): ReadonlyMap<string | null, GrantStep[]> {
  const places = new Map<string | null, GrantStep[]>();
  for (const step of steps) places.set(step.clientId, [...(places.get(step.clientId) ?? []), step]);
  return places;
}

/** What will be given, place by place, in plain words. */
const WillGive = (props: {
  readonly steps: readonly GrantStep[];
  readonly where: (id: string | null) => string;
}): ReactElement => (
  <ul className="stack" data-will-give>
    {[...byPlace(props.steps)].map(([id, here]) => (
      <li key={id ?? 'business'}>
        <strong>{props.where(id)}</strong>
        {accessWords(here).map((line) => (
          <span key={line.collection}>
            {' · '}
            {line.words}
          </span>
        ))}
      </li>
    ))}
  </ul>
);

export function GrantReview(props: {
  readonly person: Member;
  readonly plan: GrantPlan;
  readonly result: AccessReadResult;
  readonly busy: boolean;
  readonly onSend: (steps: readonly GrantStep[]) => void;
  readonly onBack: () => void;
}): ReactElement | null {
  const { plan, person } = props;
  const clients = props.result.clientRecords;
  const steps = unresolved(plan, person, clients);
  if (steps.length === 0) return null;
  const where = (id: string | null): string =>
    id === null ? 'Whole business' : scopeWords({ kind: 'party', id }, clients);
  return (
    <div data-confirm="grant">
      <Card
        title={
          plan.kind === 'staff'
            ? `Give ${person.name} the staff set?`
            : `Give ${person.name} this access?`
        }
        sub="Each is its own grant, removable alone. Nothing else is sent."
      >
        <WillGive steps={steps} where={where} />
        {steps.some(({ collection, action }) => asksStepUp(`${collection}:${action}`)) ? (
          <p className="card__sub">Billing and money levels: each {STEP_UP_WORDS.team}.</p>
        ) : null}
        <div className="btnrow">
          <span data-act="send">
            <Button variant="primary" disabled={props.busy} onClick={() => props.onSend(steps)}>
              Give access
            </Button>
          </span>
          <span data-act="back">
            <Button variant="ghost" onClick={props.onBack}>
              Back
            </Button>
          </span>
        </div>
      </Card>
    </div>
  );
}

/** The steps the latest read still lacks for a holder, at places it still lists; none once they are gone from it, or with no read to go by. */
const stillMissing =
  (latest: () => AccessReadResult | null, holder: PersonView, steps: readonly GrantStep[]) =>
  (): readonly GrantStep[] => {
    const read = latest();
    const person = read?.team.find((each) => each.personId === holder.personId);
    if (read === null || person === undefined) return [];
    return unresolved({ kind: 'steps', steps, clients: null }, person, read.clientRecords);
  };

/**
 * Gives a review's steps for one person: one write at a time, stopping at the
 * first refusal or lost answer. Before each step the latest read is consulted,
 * so a step it shows held, or at a place it no longer lists, is not sent, and
 * nothing more is sent once the latest read is refused or unavailable.
 */
export const giveWith =
  (send: Send, act: Act, latest: () => AccessReadResult | null) =>
  (holder: PersonView, plan: GrantPlan, steps: readonly GrantStep[]): void => {
    if (plan.kind === 'staff') {
      const body = { holderId: holder.personId, preset: 'staff' };
      void act(() => send('access.grant_preset', body), `Gave ${holder.name} the staff set.`);
      return;
    }
    const missing = stillMissing(latest, holder, steps);
    if (missing().length === 0) return;
    let went = 0;
    let lost = false;
    const all = async (): Promise<SubmitResult> => {
      let last: SubmitResult | null = null;
      for (const step of steps) {
        if (!missing().includes(step)) continue;
        const { collection, action, clientId } = step;
        const body = { holderId: holder.personId, collection, action, clientId };
        // eslint-disable-next-line no-await-in-loop -- one grant at a time, so the first refusal stops the rest
        last = await send('access.grant', body);
        lost = settle(last).kind === 'unknown';
        if (describeFailure(last) !== null) return last;
        went += 1;
      }
      return last as SubmitResult;
    };
    const count = steps.length === 1 ? 'one grant' : `${String(steps.length)} grants`;
    // A stop after a grant went in, or on a lost answer, reads the list again,
    // so what the server holds shows and is never sent twice.
    void act(all, `Gave ${holder.name} ${count}.`, () => went > 0 || lost);
  };
