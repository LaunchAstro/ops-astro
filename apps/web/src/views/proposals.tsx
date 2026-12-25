// SPDX-License-Identifier: AGPL-3.0-only
//
// The proposals on a task: what was proposed, what the evidence said, who
// decided it, and the control that decides the version on the screen.
//
// **Everything here comes out of one answer.** `task.read` carries the whole
// projection (`docs/local/API.md`, "Proposal projection"), so the `versionId`
// the approve button sends is the `versionId` of the version whose evidence and
// digest are drawn beside it. That is the point of the projection riding on the
// detail rather than sitting behind a read of its own: a screen that fetched the
// version separately could offer a decision on something it never displayed,
// and `task.decide` compares the exact version under the locks precisely so
// that cannot pass unnoticed.
//
// **Nothing here is recomputed.** The evidence pack is printed as it was stored,
// the digests are printed as they arrived, and the decision chain is the stored
// rows with their stored hashes. Re-rendering evidence, or recomputing a hash
// and drawing it as though it were the stored one, would make exactly the
// tampering these records exist to expose invisible. So this file formats money
// and dates for reading and leaves every other value alone.
//
// **The expiry is the server's answer, not the browser's arithmetic.** A gate
// carries both `expiresAt` and `expired`, and the controls close on `expired`. A
// clock a few minutes out would otherwise either offer a decision the server is
// certain to refuse or hide one it would have accepted, and the gate — not the
// reader's laptop — is what the deadline belongs to.
//
// **Only an undecided gate expires.** `task.read` reads a gate stored `pending`
// past its deadline as `state: 'expired'` (Nathan's decision, 23 September
// 2026: show expired on read, preserve the stored record). A decided gate keeps
// its outcome whatever the clock says, so `lapsed` (`gate-controls.tsx`) draws an approved,
// rejected or sent-back gate by its outcome even if `expired` arrived true.
//
// **A refused decision is quoted and the page is read again.** A refusal like
// `PROPOSAL_SUPERSEDED` is the server saying this page is no longer describing
// the record, so the answer to it is a fresh read rather than a retry. The
// refusal text is held above the read (`TaskDetail.tsx`) because the reread
// unmounts everything below it, and a message that vanished with the thing it
// was explaining would leave a person watching the screen change for no stated
// reason.
//
// **A refusal is quoted under the gate it was about.** The note carries the
// gate the refused control sent, so a task with two lineages does not draw one
// gate's refusal beside the other gate's live controls. It is drawn under that
// gate's version whether or not the version is still the head: a refusal
// because the gate was superseded arrives with a reread that has moved the
// head on, and a quote kept only beside the head's controls would be drawn
// nowhere. A reread that no longer lists the gate at all gets the quote under
// the lineage it was about, and failing that above the list.
//
// **A proposal whose answer was lost is sent again as the same attempt.** The
// server may have stored it, so a retry of the unchanged form carries the same
// `operationId` and the register replays the original answer rather than
// opening a second lineage with its own gate. The retry resends the revision
// the attempt was first sent at, not the one the page now shows: the register
// compares every field but the identity, so a newer revision after a reread
// would be refused `OPERATION_ID_REUSED` rather than replayed. If the first
// attempt was never stored, that old revision is the server's `VERSION_STALE`,
// which the stale path handles. Changing the form is a different proposal and
// gets a new one.
//
// **What the person typed is held above the read** (`TaskDetail.tsx`), with
// the attempt, because every reread remounts this form. A proposal refused
// `VERSION_STALE` rereads the task, keeps the fields and quotes the refusal, so
// the next press goes out against the revision the page now shows.
//
// **A reader without the grant is refused once.** There is no capability read in
// this build, so this screen cannot know whether a person may decide before it
// asks. It asks once, quotes the server's own code, and then stops offering a
// control that has already been refused for this reader. That closure is about
// the reader, so it closes every gate on the task, and the propose form's own
// closure is held above the read for the same reason the note is.
//
// **An ended lineage is not offered for a decision.** Cancelling a lineage
// leaves its head gate stored `pending`, and `task.decide` refuses any decision
// on it with `LINEAGE_TERMINAL`. The lineage state is in the same answer as the
// gate, so the controls close on it rather than inviting that refusal.

import type { ReactElement } from 'react';
import { Empty } from '@launchastro/ui';
import type { OperationsClient } from '../operations/client.ts';
import type {
  PersonView as TaskPerson,
  ProposalVersionView as ProposalVersion,
  ProposalView as ProposalLineage,
  TaskEnvelope,
} from '../../../../packages/core-wire/src/index.ts';
import { Decide, lapsed, type DecisionNote } from './gate-controls.tsx';
import { Chain, money, RejectProposal, Reservations, stored } from './proposal-record.tsx';
import { Propose, TopUp, type ProposeDraft, type TopUpNote } from './propose-form.tsx';

export type { DecisionNote } from './gate-controls.tsx';

/** Where a note is drawn: under its gate, its lineage, or above the list. */
type NoteAt = 'gate' | 'lineage' | 'section';

function noteAt(note: DecisionNote | null, proposals: readonly ProposalLineage[]): NoteAt | null {
  if (note === null) return null;
  const drawn = proposals.flatMap((lineage) => lineage.versions);
  if (drawn.some((version) => version.gate?.id === note.gateId)) return 'gate';
  if (proposals.some((lineage) => lineage.lineageId === note.lineageId)) return 'lineage';
  return 'section';
}

export interface ProposalsProps {
  readonly client: OperationsClient;
  /** Absent means the answer carried no projection at all. Not the same as none. */
  readonly proposals: readonly ProposalLineage[] | undefined;
  /** The task's open envelope, or null when the read carried none (T2e). */
  readonly envelope: TaskEnvelope | null;
  /** The last top-up's answer, held above the read that follows it (T2e). */
  readonly topUpNote: TopUpNote | null;
  readonly onTopUpNote: (note: TopUpNote | null) => void;
  /** The top-up's step-up prompt opened or closed, so the page holds its reread meanwhile. */
  readonly onTopUpStepUp?: (open: true | null) => void;
  readonly recordId: string;
  /** The revision the page holds; a proposal is offered against it. */
  readonly revision: number;
  readonly note: DecisionNote | null;
  readonly onDecided: (note: DecisionNote | null) => void;
  /** The server's refusal of a proposal on this reader's authority, held above the read. */
  readonly proposeRefusal: string | null;
  readonly onProposeRefused: (because: string) => void;
  /** The unsent proposal, held above the read so a reread keeps it. */
  readonly proposeDraft: ProposeDraft | null;
  readonly onProposeDraft: (next: ProposeDraft | null) => void;
  readonly onChanged: () => void;
  /** The task cap's currency, which the propose form offers and nothing else. */
  readonly capCurrency: string | null | undefined;
  /** Who an escalation may name, from `person.list`; the server checks the role. */
  readonly persons?: readonly TaskPerson[];
}

export function Proposals(props: ProposalsProps): ReactElement {
  const at = noteAt(props.note, props.proposals ?? []);
  return (
    <section className="sb__sect" data-proposals="section">
      <div className="sb__sh">
        <span className="sb__k">Proposals</span>
        <span className="sbact__meta">{countWord(props.proposals)}</span>
      </div>

      <ProposalList {...props} at={at} />

      {props.envelope === null ? null : (
        <TopUp
          client={props.client}
          envelope={props.envelope}
          note={props.topUpNote}
          onNote={props.onTopUpNote}
          onStepUp={props.onTopUpStepUp}
          onChanged={props.onChanged}
          recordId={props.recordId}
        />
      )}

      <Propose
        capCurrency={props.capCurrency}
        client={props.client}
        draft={props.proposeDraft}
        onChanged={props.onChanged}
        onDraft={props.onProposeDraft}
        onRefused={props.onProposeRefused}
        recordId={props.recordId}
        refusal={props.proposeRefusal}
        revision={props.revision}
      />
    </section>
  );
}

/** The lineages the answer carried, or why there are none to draw. */
function ProposalList(props: ProposalsProps & { readonly at: NoteAt | null }): ReactElement {
  const { at } = props;
  return props.proposals === undefined ? (
    // The answer did not carry the projection. Drawing "no proposals" here
    // would be this screen reporting an absence it never established.
    <p className="card__sub" data-proposals="not-carried">
      This task read carried no proposal projection, so what has been proposed on this task is not
      known here. It is not that there is nothing: it is that nothing was read.
    </p>
  ) : props.proposals.length === 0 ? (
    <div data-proposals="none">
      <Empty look="inline" title="Nothing has been proposed on this one yet." />
    </div>
  ) : (
    <div className="stack" data-proposals="list">
      {at === 'section' ? <Refusal note={props.note} /> : null}
      {props.proposals.map((lineage) => (
        <Lineage
          client={props.client}
          key={lineage.lineageId}
          lineage={lineage}
          note={props.note}
          noteAt={at}
          onChanged={props.onChanged}
          onDecided={props.onDecided}
          persons={props.persons ?? []}
        />
      ))}
    </div>
  );
}

interface LineageProps {
  readonly client: OperationsClient;
  readonly lineage: ProposalLineage;
  readonly note: DecisionNote | null;
  readonly noteAt: NoteAt | null;
  readonly onDecided: (note: DecisionNote | null) => void;
  readonly onChanged: () => void;
  readonly persons: readonly TaskPerson[];
}

function Lineage(props: LineageProps): ReactElement {
  const { lineage } = props;
  return (
    <article
      className="sb__sect"
      data-lineage-id={lineage.lineageId}
      data-lineage-state={lineage.state}
    >
      <div className="sb__sh">
        <span className="sb__k">Lineage</span>
        <span className="sb__state">{lineage.state}</span>
        <span className="sbact__meta">{lineage.lineageId}</span>
        <RejectProposal {...props} />
      </div>
      {props.noteAt === 'lineage' && props.note?.lineageId === lineage.lineageId ? (
        <Refusal note={props.note} />
      ) : null}

      {lineage.versions.map((version, index) => (
        <Version
          client={props.client}
          // The head of the list is the live one, and only it may be decided.
          // The older versions are here to be read, not to be acted on.
          head={index === 0}
          key={version.versionId}
          lineageId={lineage.lineageId}
          lineageState={lineage.state}
          note={props.note}
          onChanged={props.onChanged}
          onDecided={props.onDecided}
          persons={props.persons}
          version={version}
        />
      ))}

      <Chain decisions={lineage.decisions} />
      <Reservations reservations={lineage.reservations} versions={lineage.versions} />
    </article>
  );
}

interface VersionProps {
  readonly client: OperationsClient;
  readonly version: ProposalVersion;
  readonly head: boolean;
  readonly lineageId: string;
  /** The lineage's state from the same answer. Only a `live` lineage is decided. */
  readonly lineageState: string;
  readonly note: DecisionNote | null;
  readonly onDecided: (note: DecisionNote | null) => void;
  readonly onChanged: () => void;
  readonly persons: readonly TaskPerson[];
}

function Version(props: VersionProps): ReactElement {
  const { version } = props;
  const gate = version.gate;
  // Derived by comparing versions, never read from a stored field: an open gate
  // on a version the lineage has moved past is stale.
  const stale = gate !== null && gate.state === 'pending' && !lapsed(gate) && !props.head;
  const gateWord = gate === null ? '' : stale ? 'stale' : lapsed(gate) ? 'expired' : gate.state;
  const armed = gate !== null && props.head && gate.state === 'pending' && !lapsed(gate);
  return (
    <div
      className="sb__sect"
      data-version={version.version}
      data-version-id={version.versionId}
      data-version-superseded={version.supersededAt === null ? 'false' : 'true'}
    >
      <div className="sb__sh">
        <span className="sb__k">Version {version.version}</span>
        <span className="sb__state">{version.purpose}</span>
        <span className="sbact__meta" data-version="ceiling">
          up to {money(version.maximumMinor, version.currency)}
        </span>
      </div>
      <div className="card__sub">
        {/* The digest is the proposal's own identity for a decider: two
            versions with the same digest are the same proposal, and a digest
            that changed is a different one wearing the same number. */}
        <span data-version="digest">payload digest {version.payloadDigest}</span>
        {version.supersededAt === null ? null : <span> · superseded {version.supersededAt}</span>}
        {version.runId === null ? null : <span> · run {version.runId}</span>}
      </div>

      {version.payload === undefined ? null : (
        <pre className="card__body" data-version="payload">
          <code>{stored(version.payload)}</code>
        </pre>
      )}

      {version.evidence === null ? (
        <p className="card__sub" data-evidence="none">
          No evidence pack was stored against this version.
        </p>
      ) : (
        <div className="stack" data-evidence="pack">
          <div className="card__sub">
            <span data-evidence="renderer">rendered by {version.evidence.renderer}</span>
            <span data-evidence="digest"> · digest {version.evidence.digest}</span>
          </div>
          {/* As stored. This screen does not re-render evidence, so what a
              decider reads is what the decision was signed over. */}
          <pre className="card__body" data-evidence="body">
            <code>{stored(version.evidence.body)}</code>
          </pre>
        </div>
      )}

      {gate === null ? (
        <p className="card__sub" data-gate="none">
          No approval gate was raised on this version.
        </p>
      ) : (
        // The gate box (DS-TASK-7, TA-03): the gate line, the exact version it
        // is bound to, then its controls. Armed only while it can be decided.
        <div className={stale ? 'gatebox gatebox--stale' : 'gatebox'}>
          <div className={armed ? 'gate gate--armed' : 'gate'}>
            <span className="gate__mark" aria-hidden="true" />
            <div>
              <div className="gate__word">Human approval gate</div>
              <p
                className="gate__say"
                data-gate-expired={String(lapsed(gate))}
                data-gate-state={gateWord}
              >
                Gate {gateWord}, round {gate.round}
                {gate.expiresAt === null ? null : lapsed(gate) ? (
                  <span data-gate="expired">
                    {' '}
                    · deadline {gate.expiresAt} passed with no decision
                  </span>
                ) : (
                  <span> · expires {gate.expiresAt}</span>
                )}
              </p>
            </div>
          </div>
          <div className="sout__box">
            <div className="sout__row">
              <span className="tf__k">Exact artefact</span>
              <span className="sb__state">
                v{version.version} <span className="sbact__meta">{gate.payloadDigest}</span>
              </span>
            </div>
          </div>

          {stale ? (
            <p className="card__sub" data-gate="stale">
              A stale gate cannot be approved: the run has to raise it again against the current
              version.
            </p>
          ) : null}
          {props.head || stale ? (
            <Decide
              client={props.client}
              gate={gate}
              lineageId={props.lineageId}
              lineageState={props.lineageState}
              note={props.note}
              onChanged={props.onChanged}
              onDecided={props.onDecided}
              persons={props.persons}
              stale={stale}
              versionId={version.versionId}
            />
          ) : null}
          {props.note?.gateId === gate.id ? <Refusal note={props.note} /> : null}
        </div>
      )}
    </div>
  );
}

/** A refused decision, quoted as the server said it. */
function Refusal(props: { readonly note: DecisionNote | null }): ReactElement | null {
  if (props.note === null) return null;
  return (
    <p className="field__error" role="alert" data-decide="refusal" data-gate-id={props.note.gateId}>
      {props.note.because}
    </p>
  );
}

/** How many lineages are on the task, or that nobody has said. */
function countWord(proposals: readonly ProposalLineage[] | undefined): string {
  if (proposals === undefined) return 'not read';
  if (proposals.length === 0) return 'none';
  return `${String(proposals.length)} on this task`;
}
