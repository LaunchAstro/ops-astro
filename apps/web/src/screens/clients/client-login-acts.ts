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

import { useRef, useState, type MutableRefObject } from 'react';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { describeRefusal } from '../../records/submit.ts';
import { isUndecided } from '../../records/undecided.ts';

type LoginAct = 'client_login.invite' | 'client_login.resend' | 'client_login.revoke';
export type LoginIds = MutableRefObject<Map<string, string>>;

/** The unanswered login writes' operation ids by intent, for the record to hold above its read. */
export const useLoginIds = (): LoginIds => useRef(new Map<string, string>());

/** One act at a time, its operation id kept per intent until any answer comes. */
export function useLoginActs(
  client: OperationsClient,
  clientId: string,
  unanswered: LoginIds,
  onAnswered: () => void,
) {
  const [busy, setBusy] = useState(false);
  const [because, setBecause] = useState<string | null>(null);
  const send = async (name: LoginAct, body: object, operationId: string) => {
    const answer = await client.mutate(name, { ...body }, { operationId });
    setBusy(false);
    if (isUnavailable(answer)) return setBecause(answer.because);
    // An answer means the login may have moved: replay no earlier write, and read it again.
    if (!isRefusal(answer) || !isUndecided(answer)) unanswered.current.clear();
    if (isRefusal(answer)) setBecause(describeRefusal(answer));
    onAnswered();
  };
  const act = (name: LoginAct, body: object): void => {
    const intent = JSON.stringify([name, body]);
    const operationId = unanswered.current.get(intent) ?? client.newOperationId();
    unanswered.current.set(intent, operationId);
    setBusy(true);
    setBecause(null);
    // A throw is no answer either: the id stays for the next press of the same intent.
    void send(name, body, operationId).catch(() => {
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
