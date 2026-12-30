// SPDX-License-Identifier: AGPL-3.0-only
//
// Signing out while a question still waits for the person to choose between two answers (#3988).
// Their own words are not sent, as that would be choosing for them, and they go with the tab. So
// the page says so first, names each question, and the person goes back to choose or signs out
// all the same. With nothing to choose, signing out asks nothing. Drawn modal, as "Delete this
// task?" is: Go back takes the focus, so Enter alone loses nothing, and Escape goes back.

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import type { OperationsClient } from '../operations/client.ts';
import { keepTabInside, useInertBehind } from '../screens/task/DeleteConfirm.tsx';
import { heldBackWrites, takePendingWrites, type PendingWrite } from './pending-writes.ts';
import { sessionGeneration } from './token.ts';

/** Tab stays on the two buttons, and Escape goes back. */
const keysOf =
  (onBack: () => void) =>
  (event: KeyboardEvent<HTMLElement>): void => {
    keepTabInside(event);
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onBack();
  };

function LeavingWords(props: {
  readonly title: string;
  readonly body: string;
  readonly questions: readonly string[];
}): ReactElement {
  const one = props.questions.length === 1;
  return (
    <>
      <div className="delconfirm__head">
        <p className="delconfirm__title" id={props.title}>
          {one ? 'One of your answers is not saved' : 'Some of your answers are not saved'}
        </p>
      </div>
      <div className="delconfirm__body" id={props.body}>
        <p>
          {one
            ? 'This question was also answered elsewhere. If you sign out before you choose which answer to keep, yours is lost.'
            : 'These questions were also answered elsewhere. If you sign out before you choose which answers to keep, yours are lost.'}
        </p>
        <ul>
          {props.questions.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      </div>
    </>
  );
}

function LeavingConfirm(props: {
  readonly questions: readonly string[];
  readonly onBack: () => void;
  readonly onLeave: () => void;
}): ReactElement {
  const title = useId();
  const body = useId();
  const scrim = useInertBehind(true);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus();
  }, []);
  return createPortal(
    <div className="delconfirm__scrim" ref={scrim}>
      <div
        className="delconfirm"
        role="alertdialog"
        aria-modal
        aria-labelledby={title}
        aria-describedby={body}
        data-confirm="sign-out"
        onKeyDown={keysOf(props.onBack)}
      >
        <LeavingWords title={title} body={body} questions={props.questions} />
        <div className="delconfirm__acts">
          <button ref={back} className="btn" type="button" data-confirm-keep onClick={props.onBack}>
            Go back and choose
          </button>
          <button
            className="btn delconfirm__delete"
            type="button"
            data-confirm-leave
            onClick={props.onLeave}
          >
            Sign out anyway
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Sign-out with that question before it: what the button calls, and the step while it is asked.
 * `signOut` is handed the waiting saves, taken before it clears the session.
 */
export function useLeaving(
  client: OperationsClient,
  signOut: (writes: readonly PendingWrite[]) => void,
): { readonly leave: () => void; readonly leaving: ReactElement | null } {
  // For the client it was asked under: a session that ends meanwhile takes the question with it.
  const [asked, setAsked] = useState<{
    readonly client: OperationsClient;
    readonly questions: readonly string[];
  } | null>(null);
  const generation = useMemo(() => sessionGeneration(), [client]);
  const go = (): void => {
    signOut(generation === sessionGeneration() ? takePendingWrites(client) : []);
  };
  const leave = (): void => {
    const questions = heldBackWrites(client);
    if (questions.length === 0) go();
    else setAsked({ client, questions });
  };
  const leaving =
    asked?.client === client ? (
      <LeavingConfirm
        questions={asked.questions}
        onBack={() => {
          setAsked(null);
        }}
        onLeave={() => {
          setAsked(null);
          go();
        }}
      />
    ) : null;
  return { leave, leaving };
}
