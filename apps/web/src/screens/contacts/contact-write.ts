// SPDX-License-Identifier: AGPL-3.0-only
//
// One contact write at a time, with its operation id kept per intent: an
// attempt whose answer never came keeps its id, so sending the same thing
// again replays on the server rather than writing twice. Every such attempt
// is kept, not only the last, so another command sent in between (Make main
// on another card) never makes the first one's retry a new write. A known
// answer (applied or refused) ends that attempt, and the next press is a new
// one. A refusal that says nothing of the attempt, such as too many requests,
// is no answer to it and keeps its id (`records/undecided.ts`).

import { useRef, useState, type MutableRefObject } from 'react';
import {
  isRefusal,
  isUnavailable,
  type CallResult,
  type WireRefusal,
} from '../../operations/client.ts';
import { describeRefusal } from '../../records/submit.ts';
import { isUndecided, MAY_BE_THERE } from '../../records/undecided.ts';

/** The contact commands this screen sends, and (#2703) a service's link. */
export type ContactCommand =
  | 'client_tag.rename'
  | 'client_tag.delete'
  | 'record.create'
  | 'record.update'
  | 'record.link'
  | 'record.unlink'
  | 'record.set_main_contact';

export type ContactSend = (
  name: ContactCommand,
  body: Readonly<Record<string, unknown>>,
  options: { readonly operationId: string; readonly expectedRevision?: number },
) => Promise<CallResult<unknown>>;

export interface ContactWrite {
  readonly busy: boolean;
  /** The last write's failure in the server's words, until the next write starts. */
  readonly because: string | null;
  /**
   * Send one write; `done` runs only when it was applied, with the answer, and
   * `refused` only when the server said no. A lost answer runs neither.
   */
  readonly send: (
    name: ContactCommand,
    body: Readonly<Record<string, unknown>>,
    done: (answer: unknown) => void,
    expectedRevision?: number,
    refused?: (refusal: WireRefusal) => void,
  ) => void;
}

/** Each unanswered attempt's operation id, by what it sent, and whether an answer to it was lost. */
export type Unanswered = MutableRefObject<
  Map<string, { readonly id: string; readonly lost: boolean }>
>;

/** `held`: the unanswered attempts, for a caller that keeps them longer than it is drawn. */
export function useContactWrite(
  send: ContactSend,
  newOperationId: () => string,
  held?: Unanswered,
): ContactWrite {
  const [busy, setBusy] = useState(false);
  const [because, setBecause] = useState<string | null>(null);
  const own: Unanswered = useRef(new Map());
  const unanswered = held ?? own;
  const write: ContactWrite['send'] = (name, body, done, expectedRevision, refused) => {
    const sent = JSON.stringify([name, body, expectedRevision ?? null]);
    const attempt = unanswered.current.get(sent) ?? { id: newOperationId(), lost: false };
    const operationId = attempt.id;
    unanswered.current.set(sent, attempt);
    setBusy(true);
    setBecause(null);
    const settle = (answer: CallResult<unknown>): void => {
      setBusy(false);
      if (isUnavailable(answer)) {
        unanswered.current.set(sent, { ...attempt, lost: true });
        setBecause(answer.because);
        return;
      }
      const undecided = isRefusal(answer) && isUndecided(answer);
      if (!undecided) unanswered.current.delete(sent);
      if (isRefusal(answer)) {
        const doubt = undecided && attempt.lost && name === 'record.create';
        setBecause(`${describeRefusal(answer)}${doubt ? ` ${MAY_BE_THERE}` : ''}`);
        refused?.(answer);
        return;
      }
      done(answer.value);
    };
    const options =
      expectedRevision === undefined ? { operationId } : { operationId, expectedRevision };
    void send(name, body, options).then(settle, () => {
      settle({ unavailable: true, because: 'The write did not get an answer. Try again.' });
    });
  };
  return { busy, because, send: write };
}
