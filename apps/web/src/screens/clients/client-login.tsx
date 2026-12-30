// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S LOGIN (C39-C), in the card of the contact it is for: who has the
// client's one login to its questionnaire, or the invitation waiting, and
// **Give login** in the card of a contact with an email address. **Send
// again** owes a new link and the older one dies; **End login** waits on a
// confirmation, then ends the invitation or the login, with its sessions. A
// refusal shows in the server's words. While a contact's earlier login is still
// being ended their card says so, from the read, and says to wait in place of
// Give login where the card still has that login's address (#4120).
//
// It reads `client_login.get`, which answers only a teammate holding
// `access:share` at this client: anyone else is refused, no login line is
// drawn, and the read is not asked again while the record stays open (#3998). The read names the contact, never the address, and so does the card.
// A contact given a login can leave the contacts list (it lists people outside
// the team only), so the record draws a chip for them beside the contacts.
// Its writes (`client-login-acts.ts`) go one at a time; an answered one reads
// the login again. An archived client is given no new login or link, and its
// login can still be ended.

import { useState, type ReactElement } from 'react';
import type {
  ClientLoginGetResult,
  ClientLoginView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useKeptOutage } from '../../data/kept-outage.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { useLoginActs, useStillSaid, type LoginIds } from './client-login-acts.ts';
import { refusedReader } from './questionnaire-parts.tsx';

const DAY = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium' });
const STATES: ReadonlySet<string> = new Set(['none', 'pending', 'active']);
const ENDING = 'This contact’s earlier login is still being ended.';
const WAIT = 'A new login at this address has to wait until that is done.';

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
  readonly passwordLink: boolean;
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
          {props.passwordLink ? 'Send password link' : 'Send again'}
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
          resend={(pending || login.canRenewPassword === true) && !props.archived}
          passwordLink={!pending}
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

/** The client's login as read, with its writes; null while unread or for a reader refused it. */
export interface ClientLoginRead {
  /** The login, or null when the read did not arrive (`problem` then says so). */
  readonly login: ClientLoginView | null;
  readonly problem: ReactElement | null;
  readonly because: string | null;
  readonly acts: LoginActs;
}

export function useClientLogin(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
  readonly archived: boolean;
  readonly ids: LoginIds;
}): ClientLoginRead | null {
  const { client, clientId } = props;
  const { state, reload, refresh } = useRead<ClientLoginGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      loginOrUnavailable(await client.read<ClientLoginGetResult>('client_login.get', { clientId })),
    deps: [client, clientId],
  });
  const asks = !refusedReader(state);
  useLiveRefresh(client, props.grantKey, `client-login:${clientId}`, refresh, asks);
  const { said, forget, ...acts } = useLoginActs(client, clientId, props.ids, reload);
  const drawn = useKeptOutage(state);
  // The state drawn: the answer, or while it is read again the one kept on screen.
  const shown =
    drawn.outcome === 'ready' ? drawn.value : drawn.outcome === 'loading' ? drawn.previous : null;
  const because = useStillSaid(shown?.login ?? null, said, forget);
  if (drawn.outcome === 'denied') return null;
  if (drawn.outcome === 'loading' && drawn.previous === null) return null;
  const problem =
    shown === null ? (
      <RecordState state={drawn} subject="client login" onRetry={reload}>
        {() => null}
      </RecordState>
    ) : null;
  return {
    login: shown?.login ?? null,
    problem,
    because,
    acts: { ...acts, archived: props.archived },
  };
}

/** Give login while no one holds it, or why this card has none. */
function NoLogin(props: {
  readonly acts: LoginActs;
  readonly personId: string;
  readonly hasEmail: boolean;
}): ReactElement {
  const { acts, personId } = props;
  if (acts.archived) return <p className="card__sub">No one has a login to this client.</p>;
  if (!props.hasEmail) {
    return <p className="card__sub">Add an email address to this contact to give them a login.</p>;
  }
  return (
    <div className="form__actions">
      <button
        className="contact-card__action"
        type="button"
        data-login-give
        disabled={acts.busy}
        onClick={() => {
          acts.onGive(personId);
        }}
      >
        Give login
      </button>
    </div>
  );
}

/**
 * The login line in one contact's card: who holds the login and its writes in
 * the holder's card; Give login in the card of a contact with an email address
 * while no one holds it; nothing in any other card but that an earlier login of
 * theirs is still being ended.
 */
export function ContactLogin(props: {
  readonly read: ClientLoginRead;
  readonly personId: string;
  readonly hasEmail: boolean;
}): ReactElement | null {
  const { read } = props;
  const { login, acts } = read;
  const ending = login?.ending?.find((one) => one.personId === props.personId);
  // The address is the reason a new login can't be given yet, so the card asks for no other.
  const waits =
    ending?.sameAddress === true && login?.state === 'none' && !acts.archived && props.hasEmail;
  let body: ReactElement | null = null;
  if (login === null) body = read.problem;
  else if (login.state !== 'none') {
    body =
      login.personId === props.personId ? (
        <LiveLogin key={login.state} login={login} {...acts} />
      ) : null;
  } else if (!waits) {
    body = <NoLogin acts={acts} personId={props.personId} hasEmail={props.hasEmail} />;
  }
  if (body === null && ending === undefined) return null;
  return (
    <div className="contact-card__login" aria-label="Client login" data-client-login={login?.state}>
      {ending === undefined ? null : (
        <p className="card__sub" data-login-ending>
          {ENDING}
          {waits ? ` ${WAIT}` : null}
        </p>
      )}
      {body}
      {read.because === null || waits ? null : (
        <p className="card__sub" role="alert">
          {read.because}
        </p>
      )}
    </div>
  );
}
