// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S LOGIN (C39-C), below its contacts: who has the client's one login
// to its questionnaire, or the invitation waiting, and **Give login** to one
// contact with an email address. **Send again** owes a new link and the older
// one dies; **End login** waits on a confirmation, then ends the invitation or
// the login, with its sessions. A refusal shows in the server's words.
//
// It reads `client_login.get`, which answers only a teammate holding
// `access:share` at this client: anyone else is refused, and the card is not
// drawn. The read names the contact, never the address, and so does the card:
// a contact given a login leaves the contacts list above, so this is where that
// person is named. Its writes go one at a time, each with an operation id kept
// until an answer comes; an answered one reads the login again. An archived
// client is given no new login or link, and its login can still be ended.

import { useRef, useState, type ReactElement } from 'react';
import type {
  ClientLoginGetResult,
  ClientLoginView,
  RecordContactView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import {
  isRefusal,
  isUnavailable,
  type CallResult,
  type OperationsClient,
} from '../../operations/client.ts';
import { describeRefusal } from '../../records/submit.ts';
import { RecordState } from '../../views/record-state.tsx';

type LoginAct = 'client_login.invite' | 'client_login.resend' | 'client_login.revoke';

const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const STATES: ReadonlySet<string> = new Set(['none', 'pending', 'active']);

/** An answer with no login state this card knows is not drawn as one. */
function loginOrUnavailable(
  answer: CallResult<ClientLoginGetResult>,
): CallResult<ClientLoginGetResult> {
  if (!('ok' in answer)) return answer;
  const { login } = answer.value as Partial<ClientLoginGetResult>;
  if (login !== undefined && STATES.has(login.state)) return answer;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

/** One act at a time, its operation id kept per intent until an answer comes. */
function useLoginActs(client: OperationsClient, clientId: string, onAnswered: () => void) {
  const [busy, setBusy] = useState(false);
  const [because, setBecause] = useState<string | null>(null);
  const unanswered = useRef(new Map<string, string>());
  const send = async (name: LoginAct, body: object, intent: string, operationId: string) => {
    const answer = await client.mutate(name, { ...body }, { operationId });
    setBusy(false);
    if (isUnavailable(answer)) return setBecause(answer.because);
    unanswered.current.delete(intent);
    if (isRefusal(answer)) setBecause(describeRefusal(answer));
    // Applied or refused, the login may have moved: read it again.
    onAnswered();
  };
  const act = (name: LoginAct, body: object): void => {
    const intent = JSON.stringify([name, body]);
    const operationId = unanswered.current.get(intent) ?? client.newOperationId();
    unanswered.current.set(intent, operationId);
    setBusy(true);
    setBecause(null);
    // A throw is no answer either: the id stays for the next press of the same intent.
    void send(name, body, intent, operationId).catch(() => {
      setBusy(false);
      setBecause('The write did not get an answer. Try again.');
    });
  };
  return {
    busy,
    because,
    onGive: (contactRecordId: string) => {
      act('client_login.invite', { clientId, contactRecordId });
    },
    onResend: () => {
      act('client_login.resend', { clientId });
    },
    onEnd: () => {
      act('client_login.revoke', { clientId });
    },
  };
}

function GiveLogin(props: {
  readonly contacts: readonly RecordContactView[];
  readonly busy: boolean;
  readonly onGive: (contactRecordId: string) => void;
}): ReactElement {
  const reachable = props.contacts.filter((contact) => contact.email !== null);
  const [chosen, setChosen] = useState('');
  const picked = reachable.some((contact) => contact.personId === chosen) ? chosen : '';
  if (reachable.length === 0) {
    return <p className="card__sub">Add an email address to a contact to give them a login.</p>;
  }
  return (
    <div className="form__actions">
      <select
        className="tf"
        id="client-login-pick"
        aria-label="Contact to give a login"
        value={picked}
        disabled={props.busy}
        onChange={(event) => {
          setChosen(event.target.value);
        }}
      >
        <option value="">Choose a contact</option>
        {reachable.map((contact) => (
          <option key={contact.personId} value={contact.personId}>
            {contact.name}
          </option>
        ))}
      </select>
      <button
        className="btn btn--primary btn--sm"
        type="button"
        data-login-give
        disabled={props.busy || picked === ''}
        onClick={() => {
          props.onGive(picked);
        }}
      >
        Give login
      </button>
    </div>
  );
}

function EndConfirm(props: {
  readonly pending: boolean;
  readonly busy: boolean;
  readonly onEnd: () => void;
  readonly onKeep: () => void;
}): ReactElement {
  return (
    <div className="form__actions">
      <span>
        {props.pending
          ? 'End this invitation now? Its link stops working.'
          : 'End this login now? Anyone signed in with it is signed out.'}
      </span>
      <button
        className="btn btn--primary btn--sm"
        type="button"
        data-login-confirm
        disabled={props.busy}
        onClick={props.onEnd}
      >
        End login
      </button>
      <button
        className="btn btn--text btn--sm"
        type="button"
        data-login-keep
        onClick={props.onKeep}
      >
        Keep it
      </button>
    </div>
  );
}

/** Send again while an invitation waits on a client not archived, and End login. */
function LiveActions(props: {
  readonly resend: boolean;
  readonly busy: boolean;
  readonly onResend: () => void;
  readonly onEnd: () => void;
}): ReactElement {
  return (
    <div className="form__actions">
      {props.resend ? (
        <button
          className="btn btn--secondary btn--sm"
          type="button"
          data-login-resend
          disabled={props.busy}
          onClick={props.onResend}
        >
          Send again
        </button>
      ) : null}
      <button
        className="btn btn--secondary btn--sm"
        type="button"
        data-login-end
        disabled={props.busy}
        onClick={props.onEnd}
      >
        End login
      </button>
    </div>
  );
}

interface LoginActs {
  readonly busy: boolean;
  readonly archived: boolean;
  readonly onGive: (contactRecordId: string) => void;
  readonly onResend: () => void;
  readonly onEnd: () => void;
}

function LiveLogin(props: LoginActs & { readonly login: ClientLoginView }): ReactElement {
  const { login } = props;
  const [confirming, setConfirming] = useState(false);
  const who = login.name ?? 'A contact';
  const pending = login.state === 'pending';
  const until = login.expiresAt === null ? null : DAY.format(new Date(login.expiresAt));
  return (
    <>
      <p>
        {pending
          ? `${who} has been invited. ${until === null ? '' : `The link works until ${until}.`}`
          : `${who} has a login to this client's questionnaire.`}
      </p>
      {confirming ? (
        <EndConfirm
          pending={pending}
          busy={props.busy}
          onEnd={props.onEnd}
          onKeep={() => {
            setConfirming(false);
          }}
        />
      ) : (
        <LiveActions
          resend={pending && !props.archived}
          busy={props.busy}
          onResend={props.onResend}
          onEnd={() => {
            setConfirming(true);
          }}
        />
      )}
    </>
  );
}

/** The login as read: Give login with none (never on an archived client), else who has it. */
function LoginBody(
  props: LoginActs & {
    readonly login: ClientLoginView;
    readonly contacts: readonly RecordContactView[];
  },
): ReactElement {
  const { login } = props;
  if (login.state !== 'none') return <LiveLogin key={login.state} {...props} />;
  if (props.archived) return <p className="card__sub">No one has a login to this client.</p>;
  return <GiveLogin contacts={props.contacts} busy={props.busy} onGive={props.onGive} />;
}

export function ClientLogin(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly contacts: readonly RecordContactView[];
  readonly archived: boolean;
}): ReactElement | null {
  const { client, clientId } = props;
  const { state, reload } = useRead<ClientLoginGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      loginOrUnavailable(await client.read<ClientLoginGetResult>('client_login.get', { clientId })),
    deps: [client, clientId],
  });
  const { because, ...acts } = useLoginActs(client, clientId, reload);
  if (state.outcome === 'denied') return null;
  if (state.outcome === 'loading' && state.previous === null) return null;
  // The state drawn: the answer, or while it is read again the one kept on screen.
  const shown =
    state.outcome === 'ready' ? state.value : state.outcome === 'loading' ? state.previous : null;
  return (
    <section
      className="clbook__login"
      aria-label="Client login"
      data-client-login={shown?.login.state}
    >
      <h3 className="card__title">Client login</h3>
      <RecordState state={state} subject="client login" onRetry={reload} keep>
        {({ login }) => (
          <LoginBody login={login} contacts={props.contacts} archived={props.archived} {...acts} />
        )}
      </RecordState>
      {because === null ? null : (
        <p className="card__sub" role="alert">
          {because}
        </p>
      )}
    </section>
  );
}
