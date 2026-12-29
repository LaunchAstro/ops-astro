// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's acts (C32, C58, C39-T): each section sends one write at
// a time through `useAct` and draws its own outcome line in the server's words.
// The lists send through `useHeldSend`, which keeps a lost write's id for the
// same act pressed again, and the invitations through `useInvites`.

import { useRef, useState, type ReactElement } from 'react';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { describeFailure, type SubmitResult } from '../../records/submit.ts';
import type { InvitationView } from '../../../../../packages/core-wire/src/index.ts';
import { isUndecided } from '../../records/undecided.ts';
import { settle } from '../../records/use-command.ts';

/**
 * One write, then the list read again; a refusal changes nothing but the
 * outcome line. Null when another act of its section was still out, so nothing
 * was sent. An act of several writes that stops at a refusal after some went
 * in says so through `changed`, and the list is read again to show them.
 */
export type Act = (
  send: () => Promise<SubmitResult>,
  done: string,
  changed?: () => boolean,
) => Promise<SubmitResult | null>;

/** The outcome line for an act held back while another is out. */
const HELD = 'Not sent: another act is still being sent. Try again once it has answered.';

/** A refusal is drawn as Settings draws one; a success stays a quiet line. */
const Outcome = (props: { readonly text: string; readonly refused: boolean }): ReactElement =>
  props.refused ? (
    <p className="field__error" role="alert" data-access-outcome="refused">
      {props.text}
    </p>
  ) : (
    <p className="card__sub" role="status" data-access-outcome="done">
      {props.text}
    </p>
  );

/**
 * One write at a time: a second while one is out sends nothing and says so.
 * After one that worked the list is read again; after any answer the
 * invitations are.
 */
export function useAct(reload: () => void) {
  const out = useRef(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [outcome, setOutcome] = useState<{ text: string; refused: boolean } | null>(null);
  const act: Act = async (send, done, changed) => {
    if (out.current) {
      setOutcome({ text: HELD, refused: true });
      return null;
    }
    out.current = true;
    setBusy(true);
    const result = await send();
    out.current = false;
    const failure = describeFailure(result);
    setBusy(false);
    setOutcome({ text: failure ?? done, refused: failure !== null });
    if (failure === null || changed?.() === true) reload();
    setVersion((was) => was + 1);
    return result;
  };
  const line = outcome === null ? null : <Outcome {...outcome} />;
  return { act, busy, version, outcome: line };
}

/** The writes the access lists send. */
export type ListCommand =
  | 'delegation.revoke'
  | 'access.grant'
  | 'access.grant_preset'
  | 'access.end'
  | 'access.revoke'
  | 'client.set_privacy';

/** Sends one list write: under the lost write's id when it is the same act, else a new one. */
export type Send = (
  command: ListCommand,
  body: Readonly<Record<string, unknown>>,
) => Promise<SubmitResult>;

/** The list writes' sender, holding the last write whose answer was lost. */
export function useHeldSend(client: OperationsClient): Send {
  const held = useRef<{ readonly act: string; readonly id: string } | null>(null);
  return async (command, body) => {
    const words = JSON.stringify([command, body]);
    const id = held.current?.act === words ? held.current.id : client.newOperationId();
    held.current = { act: words, id };
    const answer = await client.mutate(command, body, { operationId: id });
    if (settle(answer).kind !== 'unknown') held.current = null;
    return answer;
  };
}

/** One act on one invitation, as its row shows it. */
export type InvitationSend = (
  command: 'invitation.resend' | 'invitation.revoke',
  invitation: Pick<InvitationView, 'invitationId' | 'state'>,
) => Promise<SubmitResult>;

/**
 * The invitations' acts and their sender. Each act on each invitation keeps its
 * own id until it is answered, whatever is sent between, since a second
 * `invitation.resend` is a second email. A refusal that says nothing of the act
 * (`undecided.ts`) is no answer to it. The next press after a lost one is always
 * the same act, also when the row already shows a newer Sent time: that time may
 * be the lost act's own email. The row's state is part of the act: once it is
 * accepted, the same command sends a password link instead.
 */
export function useInvites(client: OperationsClient, reload: () => void) {
  const held = useRef(new Map<string, string>());
  const send: InvitationSend = async (command, { invitationId, state }) => {
    const act = JSON.stringify([command, invitationId, state]);
    const id = held.current.get(act) ?? client.newOperationId();
    held.current.set(act, id);
    const answer = await client.mutate(command, { invitationId }, { operationId: id });
    const open = isUnavailable(answer) || (isRefusal(answer) && isUndecided(answer));
    if (!open) held.current.delete(act);
    return answer;
  };
  return { ...useAct(reload), send };
}
