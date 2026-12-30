// SPDX-License-Identifier: AGPL-3.0-only
//
// A client login card's writes: `client_login.invite`, `.resend` and `.revoke`,
// one at a time. Each is sent with an operation id kept per intent until an
// answer comes, so a press again after a lost answer replays it rather than
// sending a second link or a second end. The ids are held by the client record
// above its own read (`useLoginIds`), so a read again of the record that fails,
// and takes the card with it, keeps them. Any answer clears them all: the login
// may have moved, and an older write is not replayed over it. A refusal that
// says nothing of the write (`undecided.ts`) is no answer to it and keeps them:
// after a lost Send again, a new id would send the client a second email.
//
// What an answer said stays on the card until the next press, or until the read
// says that the contact has to wait (#4120): by then it is out of date, and it
// must not stand there again once the wait is over.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { ClientLoginView } from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { describeRefusal } from '../../records/submit.ts';
import { isUndecided } from '../../records/undecided.ts';

type LoginAct = 'client_login.invite' | 'client_login.resend' | 'client_login.revoke';
export type LoginIds = MutableRefObject<Map<string, string>>;
/** Why a write did not go through, and the contact it was for when it was Give login. */
interface Said {
  readonly words: string;
  readonly to: string | null;
}

/** The unanswered login writes' operation ids by intent, for the record to hold above its read. */
export const useLoginIds = (): LoginIds => useRef(new Map<string, string>());

/** What was said, forgotten for good once the read says that contact has to wait. */
export function useStillSaid(
  login: ClientLoginView | null,
  said: Said | null,
  forget: () => void,
): string | null {
  const told = login?.state === 'none' ? (login.ending ?? []) : [];
  const past =
    said !== null &&
    told.some((one) => one.sameAddress && (said.to ?? one.personId) === one.personId);
  useEffect(() => {
    if (past) forget();
  }, [past, forget]);
  return past ? null : (said?.words ?? null);
}

/** One act at a time, its operation id kept per intent until any answer comes. */
export function useLoginActs(
  client: OperationsClient,
  clientId: string,
  unanswered: LoginIds,
  onAnswered: () => void,
) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const forget = useCallback(() => {
    setSaid(null);
  }, []);
  const send = async (name: LoginAct, body: object, operationId: string, to: string | null) => {
    const answer = await client.mutate(name, { ...body }, { operationId });
    setBusy(false);
    if (isUnavailable(answer)) return setSaid({ words: answer.because, to });
    // An answer means the login may have moved: replay no earlier write, and read it again.
    if (!isRefusal(answer) || !isUndecided(answer)) unanswered.current.clear();
    if (isRefusal(answer)) setSaid({ words: describeRefusal(answer), to });
    onAnswered();
  };
  const act = (name: LoginAct, body: object, to: string | null = null): void => {
    const intent = JSON.stringify([name, body]);
    const operationId = unanswered.current.get(intent) ?? client.newOperationId();
    unanswered.current.set(intent, operationId);
    setBusy(true);
    forget();
    // A throw is no answer either: the id stays for the next press of the same intent.
    void send(name, body, operationId, to).catch(() => {
      setBusy(false);
      setSaid({ words: 'The write did not get an answer. Try again.', to });
    });
  };
  return {
    busy,
    said,
    forget,
    onGive: (contactRecordId: string) => {
      act('client_login.invite', { clientId, contactRecordId }, contactRecordId);
    },
    onResend: () => {
      act('client_login.resend', { clientId });
    },
    onEnd: () => {
      act('client_login.revoke', { clientId });
    },
  };
}
