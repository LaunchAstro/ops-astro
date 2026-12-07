// SPDX-License-Identifier: AGPL-3.0-only
//
// The Agent pane on the task page (MP-6-1), wired to the real commands.
//
// `AgentPane` draws what `task.read` returned; its controls take the page's own
// paths. A decision names the gate and version the pane drew, from the read
// that showed the evidence, and the server compares that version under its
// locks: a stale page is told so and reads again, never decides by accident.
// Reject is the decide path's `reject`, from the proposal header; escalate,
// past the rounds of changes, names the person chosen (DA-07).
// Cancel is `task.cancel`, which asks `gate:decide`. A person's word on an
// unknown effect (C54) is `budget.record_outcome` (T3d1) or `budget.write_off`
// (T3c), naming the attempt the read showed; both ask `billing:decide`, and the
// write-off's second approver above the band is the server's. A run stopped at
// its ceiling (AW-05) is answered with `run.top_up` (`billing:decide`) or
// `run.end_at_budget_stop` (`gate:decide`), naming the task, run and stop read.
// Every outcome ends in a reread, as the proposals section's does. The
// operational log (MP-6-2) is `task.execution`'s events and their runs' plans,
// read again with each new task read, as the run's own section reads them; a
// refused or failed read draws no log, and the run's section says why.

import { useState, type ReactElement, type ReactNode } from 'react';
import { AgentPane, type GateDecision } from '@launchastro/ui';
import {
  stopControls,
  unknownControls,
  type Call,
  type StopControls,
  type UnknownControls,
} from './agent-budget-controls.ts';
import { askDrawer, newAttemptAsk } from '../assistant/asks.ts';
import type { OperationsClient } from '../operations/client.ts';
import type {
  PersonView,
  ProposalView,
  TaskLedgerView,
} from '../../../../packages/core-wire/src/index.ts';
import { pathTo } from '../routes.ts';
import type { Settlement } from '../records/use-command.ts';
import { useStepUpHold } from './step-up-hold.ts';
import { useMoneyCommand, type StepUpAsk } from '../records/use-money-command.ts';
import { closedNote, refusesRecipient, type DecisionNote } from './gate-controls.tsx';
import { ExecutionMap } from './run-progress.tsx';
import { StepUpPrompt } from './step-up-prompt.tsx';
import { activityOf, useTaskExecution, type TaskExecutionRead } from './task-execution.ts';

export interface AgentSectionProps {
  readonly brief?: ReactNode;
  readonly client: OperationsClient;
  /**
   * The session the page is read under: the drawer's ask carries it, and the
   * operational log's read is made under it (MP-6-2).
   */
  readonly grantKey: string;
  readonly recordId: string;
  /** The task's title as the read gave it, or its key while it has none: the drawer's ask names it. */
  readonly title: string;
  /**
   * The client the task is under, as `task.read` sent it: null on an internal
   * task, and on one whose client the reader's grants do not reach (CS-4.12).
   * The drawer's ask carries it, so the egress rule sees whose data a plan
   * would carry (AW-04).
   */
  readonly clientId: string | null;
  /** The task is under a client the reader cannot see (`clientSet`, no id): its setting reads as off. */
  readonly clientUnseen: boolean;
  /** The task's key, for the operational log's read (MP-6-2). */
  readonly taskKey: string;
  /** The task read's latest answer: each new one re-reads the log. */
  readonly readOf: unknown;
  /** The task page shares its one admitted execution answer with this log. */
  readonly execution?: TaskExecutionRead;
  readonly proposals: readonly ProposalView[];
  readonly people: readonly PersonView[];
  /** `task.read`'s token ledger (MP-6-5): null for a reader it is not shown to, absent on an older read. */
  readonly ledger: TaskLedgerView | null | undefined;
  readonly onChanged: () => void;
  /** The task page's held decision refusal: closed in either view, closed in both. */
  readonly note: DecisionNote | null;
  readonly onDecided: (note: DecisionNote | null) => void;
  readonly onStepUp?: (open: true | null) => void;
  /**
   * What the pane said about its own last write, held by the task page above
   * its read (#2636): the reread that write starts draws the page as loading,
   * which unmounts the pane. Without a host the pane holds them itself.
   */
  readonly said?: PaneWords | null;
  readonly onSaid?: (words: PaneWords | null) => void;
}

/** The pane's words on its last write: a refusal, or a wait on a second person. */
export interface PaneWords {
  readonly refusal: string | null;
  readonly awaiting: string | null;
  readonly stopAwaiting: string | null;
}

export interface AgentControls extends StopControls, UnknownControls {
  readonly busy: boolean;
  readonly refusal: string | null;
  readonly decide: (
    gate: { readonly gateId: string; readonly versionId: string },
    decision: GateDecision | 'reject',
    recipientPersonId?: string,
  ) => void;
  readonly cancel: (lineageId: string) => void;
  /** The server's word that the last write-off waits on a second person, or null. */
  readonly awaiting: string | null;
  /** The server's word that the last top-up at a stop waits on a second person, or null. */
  readonly stopAwaiting: string | null;
  /** The money step-up prompt, while a refused money write waits on a code. */
  readonly stepUp: StepUpAsk | null;
}

/** The `detail.state` a command's answer carries, if any. */
const stateOf = (value: unknown): unknown =>
  typeof value === 'object' && value !== null
    ? (value as { readonly detail?: Readonly<Record<string, unknown>> }).detail?.['state']
    : undefined;

const AWAITING =
  'Your write-off is recorded. Above the four-eyes threshold a second person approves it too.';
const STOP_AWAITING =
  'Your top-up is recorded. Above the four-eyes threshold it applies when a second person approves the same amount.';

/** What the pane says on a write's answer, or null when it says nothing. */
function wordsOf(settlement: Settlement): PaneWords | null {
  const state = settlement.kind === 'ok' ? stateOf(settlement.value) : undefined;
  const words = {
    refusal: settlement.kind === 'ok' ? null : settlement.because,
    awaiting: state === 'awaiting_second_approver' ? AWAITING : null,
    stopAwaiting: state === 'awaiting_second' ? STOP_AWAITING : null,
  };
  return words.refusal === null && words.awaiting === null && words.stopAwaiting === null
    ? null
    : words;
}

/** The pane's controls on the real commands, each ending in a reread. */
function useAgentControls(props: AgentSectionProps): AgentControls {
  const money = useMoneyCommand(props.client);
  const { busy, run, stepUp } = money;
  const own = useState<PaneWords | null>(null);
  const [said, setSaid] = props.onSaid === undefined ? own : [props.said ?? null, props.onSaid];
  const hold = useStepUpHold(props, money);
  const settle = (settlement: Settlement, decision = false): void => {
    hold(settlement, decision);
    setSaid(wordsOf(settlement));
    props.onChanged();
  };
  const decide: AgentControls['decide'] = (gate, decision, recipientPersonId) => {
    if (busy || props.note?.closed === true) return;
    props.onDecided(null);
    const exact = { gateId: gate.gateId, versionId: gate.versionId, decision };
    run(
      (client) =>
        client.mutate('task.decide', {
          ...exact,
          note: `Decided from the Agent pane (${decision}).`,
          ...(recipientPersonId === undefined ? {} : { recipientPersonId }),
        }),
      (settlement) => {
        if (settlement.kind === 'closed' && !refusesRecipient(settlement)) {
          props.onDecided(closedNote(props.proposals, gate.gateId, settlement.because));
        }
        settle(settlement, true);
      },
    );
  };
  const cancel = (lineageId: string): void => {
    if (busy) return;
    run(
      (client) =>
        client.mutate('task.cancel', {
          recordId: props.recordId,
          lineageId,
          reason: 'Cancelled from the Agent pane.',
        }),
      settle,
    );
  };
  const send = (call: Call): void => run(call, settle);
  const acts = { ...unknownControls(props, busy, send), ...stopControls(props, busy, send) };
  const { refusal = null, awaiting = null, stopAwaiting = null } = said ?? {};
  return { busy, refusal, decide, cancel, awaiting, stopAwaiting, stepUp, ...acts };
}

export function AgentSection(props: AgentSectionProps): ReactElement {
  return props.execution === undefined ? (
    <ReadAgentSection {...props} />
  ) : (
    <AgentSectionBody {...props} execution={props.execution} />
  );
}

function ReadAgentSection(props: AgentSectionProps): ReactElement {
  const execution = useTaskExecution({ ...props, taskId: props.recordId });
  return <AgentSectionBody {...props} execution={execution} />;
}

// oxlint-disable-next-line max-lines-per-function -- this adapter supplies one complete typed configuration to the shared Agent pane.
function AgentSectionBody(
  props: AgentSectionProps & {
    readonly execution: TaskExecutionRead;
  },
): ReactElement {
  const controls = useAgentControls(props);
  const { busy, refusal, decide, cancel, recordOutcome, writeOff, awaiting } = controls;
  // The person's own choice for this view. It is saved through the one
  // preference store once that store is in (MP-2-11); until then it lasts
  // as long as the page.
  const [jobListOpen, setJobListOpen] = useState(false);
  const activity = activityOf(props.execution);
  const state = props.execution;
  const nameOf = (personId: string): string =>
    props.people.find((person) => person.personId === personId)?.name ?? 'a person';

  return (
    <section className="sb__sect" data-section="agent" aria-label="Agent">
      <AgentPane
        brief={props.brief}
        executionMap={<ExecutionMap state={state} {...props} />}
        lineages={props.proposals}
        effect={null}
        nameOf={nameOf}
        jobListOpen={jobListOpen}
        onJobList={setJobListOpen}
        busy={busy}
        refusal={refusal}
        decideClosed={props.note?.closed === true}
        onDecide={decide}
        onReject={(gate) => decide(gate, 'reject')}
        people={props.people}
        onCancel={cancel}
        // Each grant the stamp names leads to the access ledger, Settings ▸ Access (F71).
        ledgerHref={() => pathTo('agency:access')}
        ledger={props.ledger ?? null}
        onOutcome={recordOutcome}
        onWriteOff={writeOff}
        writeOffAwaiting={awaiting}
        onTopUpAtStop={controls.topUpAtStop}
        onEndAtStop={controls.endAtStop}
        stopAwaiting={controls.stopAwaiting}
        onStartAttempt={() => {
          const { recordId: id, title, clientId } = props;
          const unseen = props.clientUnseen ? { clientUnseen: true as const } : {};
          askDrawer(newAttemptAsk({ id, title, clientId, ...unseen }), props.grantKey);
        }}
        {...(activity === undefined ? {} : { activity })}
      />
      {controls.stepUp === null ? null : <StepUpPrompt ask={controls.stepUp} />}
    </section>
  );
}
