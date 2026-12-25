// SPDX-License-Identifier: AGPL-3.0-only
//
// The two money forms of a task: the top-up of its open envelope (T2e) and the
// proposal. The task page's Proposals section and the split page's Agent side
// (#3781) both draw these, from the drafts and answers held above the read.

import type { ReactElement } from 'react';
import type { OperationsClient } from '../operations/client.ts';
import type { TaskEnvelope } from '../../../../packages/core-wire/src/index.ts';
import { Propose, TopUp, type ProposeDraft, type TopUpNote } from './propose-form.tsx';

export interface ProposalFormsProps {
  readonly client: OperationsClient;
  readonly recordId: string;
  /** The revision the page holds; a proposal is offered against it. */
  readonly revision: number;
  /** The task's open envelope, or null when the read carried none (T2e). */
  readonly envelope: TaskEnvelope | null;
  /** The last top-up's answer, held above the read that follows it (T2e). */
  readonly topUpNote: TopUpNote | null;
  readonly onTopUpNote: (note: TopUpNote | null) => void;
  /** The top-up's step-up prompt opened or closed, so the page holds its reread meanwhile. */
  readonly onTopUpStepUp?: (open: true | null) => void;
  /** The server's refusal of a proposal on this reader's authority, held above the read. */
  readonly proposeRefusal: string | null;
  readonly onProposeRefused: (because: string) => void;
  /** The unsent proposal, held above the read so a reread keeps it. */
  readonly proposeDraft: ProposeDraft | null;
  readonly onProposeDraft: (next: ProposeDraft | null) => void;
  readonly onChanged: () => void;
  /** The task cap's currency, which the propose form offers and nothing else. */
  readonly capCurrency: string | null | undefined;
  /** The forms this person may send; absent, the host has not asked and both are drawn. */
  readonly may?: { readonly propose: boolean; readonly topUp: boolean };
}

export function ProposalForms(props: ProposalFormsProps): ReactElement {
  const { may = { propose: true, topUp: true } } = props;
  return (
    <>
      {props.envelope === null || !may.topUp ? null : (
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

      {may.propose ? (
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
      ) : null}
    </>
  );
}
