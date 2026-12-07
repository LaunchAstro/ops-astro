// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-7-11: the assistant drawer in the dock (DOCK T-16, AI-01 to AI-12).
//
// It decides nothing and stores nothing. The open conversations, the drafted
// question, the page in scope and which models may be offered are the
// application's (`apps/web/src/assistant/`); each control here hands the tab,
// title, model or question to its caller, whose path is the real conversation
// command. The panel label and its accessible name are "Agent" (the U7-SCORE
// finding), and the head keeps the model picker, the eye control and the tab
// strip.
//
// **With no model on offer and a reason in words, the drawer sends nothing**
// (owner line 72): the picker is empty and disabled, the reason sits under the
// head, and a question asked anyway is answered in the drawer, not sent.
// A model shown as unavailable (#2175) is listed with its reason and never
// chosen, and counts as no model on offer.
import { StyledSelect } from '../kit/styled-select.tsx';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { usePanelToolbar } from './PageToolbar.tsx';
import type {
  AssistantChat,
  AssistantMessage,
  AssistantModel,
  AssistantOffer,
  AssistantPanelProps,
} from './assistant/types.ts';
import { Icon } from '../primitives/Icon.tsx';
import { Asker } from './assistant/asker.tsx';
import { useHistory } from './assistant/history.tsx';
import { TabRow } from './assistant/tab-row.tsx';
import { Transcript } from './assistant/transcript.tsx';

export type {
  AssistantChat,
  AssistantCitation,
  AssistantCite,
  AssistantHistory,
  AssistantMessage,
  AssistantModel,
  AssistantOffer,
  AssistantPage,
  AssistantPanelProps,
  AssistantPast,
  AssistantPick,
  AssistantPickMove,
  AssistantPickRow,
  AssistantPlan,
  AssistantProposal,
  AssistantRole,
  AssistantSubjectView,
  PlanCardState,
  ProposalCardState,
} from './assistant/types.ts';
export { PICK_SIZE } from './assistant/proposal-pick.tsx';

const NO_MESSAGES: readonly AssistantMessage[] = [];

/** The models that may be chosen now: not those shown as unavailable. */
const onOffer = (offer: AssistantOffer): readonly AssistantModel[] =>
  offer.models.filter((model) => model.unavailable === undefined);

function ModelPicker(props: {
  readonly chat: AssistantChat | undefined;
  readonly offer: AssistantOffer;
  readonly onModel: (key: string, model: string) => void;
}): ReactElement {
  const { chat, offer } = props;
  const available = onOffer(offer);
  return (
    <StyledSelect
      className="aip__hmodel"
      data-assistant="model"
      aria-label="Which model you are talking to"
      disabled={available.length === 0 || chat === undefined}
      value={chat?.model ?? available[0]?.id ?? ''}
      onChange={(event) => {
        const choice = event.target.value;
        if (chat === undefined || !available.some((model) => model.id === choice)) return;
        props.onModel(chat.key, choice);
      }}
    >
      {offer.models.map((model) =>
        model.unavailable === undefined ? (
          <option key={model.id} value={model.id}>
            {model.label}
          </option>
        ) : (
          <option key={model.id} value={model.id} disabled title={model.unavailable}>
            {`${model.label} (unavailable)`}
          </option>
        ),
      )}
    </StyledSelect>
  );
}

/** The drawer's own close, after a divider, when it stands alone. */
function Close(props: { readonly onClose: () => void }): ReactElement {
  return (
    <>
      <span className="aip__actdiv" aria-hidden="true" />
      <button
        className="aip__act aip__x"
        type="button"
        data-assistant="close"
        title="Close the panel"
        aria-label="Close the panel"
        onClick={() => {
          props.onClose();
        }}
      >
        <Icon name="cross-small" />
      </button>
    </>
  );
}

function Head(props: {
  readonly chat: AssistantChat | undefined;
  readonly offer: AssistantOffer;
  readonly onModel: (key: string, model: string) => void;
  readonly onAddPage: (key: string) => void;
  readonly onClose: (() => void) | undefined;
  /** The history control, beside Page, where the caller offers a history. */
  readonly history: ReactElement | null;
}): ReactElement {
  const { onClose } = props;
  const toolbar = usePanelToolbar();
  // In a host's frame (the dock's `ai` panel) the host's head names the drawer
  // and closes it, so this row keeps only the model picker and Page.
  const Row = onClose === undefined ? 'div' : 'header';
  const head = (
    <Row className="aip__head">
      <div className="aip__id">
        {onClose === undefined ? null : (
          <>
            <Icon name="sparkles" />
            <span className="aip__title">Agent</span>
          </>
        )}
        <ModelPicker chat={props.chat} offer={props.offer} onModel={props.onModel} />
      </div>
      <div className="aip__acts">
        <button
          className="aip__act"
          type="button"
          data-assistant="add-page"
          title="Add page to context"
          aria-label="Add page to context"
          onClick={() => {
            if (props.chat !== undefined) props.onAddPage(props.chat.key);
          }}
        >
          <Icon name="eye" size="sm" />
        </button>
        {props.history}
        {onClose === undefined ? null : <Close onClose={onClose} />}
      </div>
    </Row>
  );
  return toolbar === null ? head : createPortal(head, toolbar);
}

/** Where this tab lives (its own address, once started) and what the ask came from. */
function Provenance(props: {
  readonly address: string | null;
  readonly citation: AssistantPanelProps['citation'];
}): ReactElement {
  return (
    <>
      {props.address === null ? null : (
        <a className="aip__address" data-assistant="address" href={props.address}>
          Open at its address
        </a>
      )}
      {props.citation === null ? null : (
        <p className="aip__cited" data-assistant="citation" data-ask-row={props.citation.row}>
          Asked from {props.citation.label}
        </p>
      )}
    </>
  );
}

/** The selected tab's transcript, and that it is answering while a question is out. */
function Thread(props: {
  readonly chat: AssistantChat | undefined;
  readonly answering: boolean;
  /** The clicks on the transcript's cards. */
  readonly cards: Pick<AssistantPanelProps, 'onAccept' | 'onPropose' | 'onPick'>;
}): ReactElement {
  const { chat } = props;
  const { onAccept, onPropose, onPick } = props.cards;
  const byMessage = (
    click: ((key: string, messageId: string) => void) | undefined,
  ): ((messageId: string) => void) | undefined =>
    click === undefined || chat === undefined
      ? undefined
      : (messageId) => click(chat.key, messageId);
  return (
    <>
      <Transcript
        messages={chat?.messages ?? NO_MESSAGES}
        onAccept={byMessage(onAccept)}
        onPropose={byMessage(onPropose)}
        onPick={
          onPick === undefined || chat === undefined
            ? undefined
            : (messageId, move) => onPick(chat.key, messageId, move)
        }
      />
      {props.answering ? (
        <p className="aip__msg aip__msg--note" role="status" data-assistant="answering">
          Answering…
        </p>
      ) : null}
    </>
  );
}

export function AssistantPanel(props: AssistantPanelProps): ReactElement {
  const chat = props.chats.find((each) => each.key === props.selected);
  const sendable = !(onOffer(props.offer).length === 0 && props.offer.waiting !== null);
  const history = useHistory(props.history);
  return (
    <section className="aipanel" data-assistant="panel" aria-label="Agent">
      <Head
        chat={chat}
        offer={props.offer}
        onModel={props.onModel}
        onAddPage={props.onAddPage}
        onClose={props.onClose}
        history={history.control}
      />
      <TabRow
        chats={props.chats}
        selected={props.selected}
        onSelect={props.onSelect}
        onRename={props.onRename}
        onTakeOut={props.onTakeOut}
        onNew={props.onNew}
      />
      {history.list}
      {props.offer.waiting === null ? null : (
        <p className="aip__msg aip__msg--note" data-assistant="local-model">
          {props.offer.waiting}
        </p>
      )}
      <Provenance address={props.address ?? null} citation={props.citation} />
      {props.allowance}
      <Thread chat={chat} answering={props.answering === true} cards={props} />
      <Asker
        // A new draft, or another tab, starts the field again.
        key={`${props.selected} ${props.citation?.id ?? ''} ${props.draft}`}
        placeholder={props.subject.placeholder}
        subject={props.subject.label}
        draft={props.draft}
        sendable={sendable}
        onSend={(text) => (chat === undefined ? undefined : props.onSend(chat.key, text))}
      />
    </section>
  );
}
