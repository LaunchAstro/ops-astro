// SPDX-License-Identifier: AGPL-3.0-only
//
// A form's state, Save, Publish, Close and Open again (#4206). Each act that changes what a
// website shows asks first and says what will happen; Cancel holds the focus, so Enter alone
// never does it, and Escape cancels.

import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { Button } from '@launchastro/ui';
import type { FormView } from '../../../../../packages/core-wire/src/index.ts';
import { lacking, type Typed } from './form-draft.ts';
import type { Problem } from './form-write.ts';
import { STATE_WORDS } from './form-words.ts';

export type ActName = 'save_draft' | 'publish' | 'close' | 'reopen';
type Asked = Exclude<ActName, 'save_draft'>;

const QUESTIONS: Readonly<
  Record<Asked, { readonly title: string; readonly body: string; readonly yes: string }>
> = {
  publish: {
    title: 'Publish this form?',
    body: 'Every website on its list shows this version within a minute. The version before it is kept as it was.',
    yes: 'Publish',
  },
  close: {
    title: 'Close this form?',
    body: 'Within a minute it stops showing and takes no more messages. Visitors see your other contact instead. You can open it again.',
    yes: 'Close the form',
  },
  reopen: {
    title: 'Open this form again?',
    body: 'The websites on its list show the version that was published last, and it takes messages again.',
    yes: 'Open again',
  },
};

interface ActsProps {
  readonly form: FormView;
  readonly manage: boolean;
  readonly unsaved: boolean;
  readonly shown: Typed;
  readonly busy: ActName | null;
  readonly problem: Problem | null;
  readonly run: (act: ActName) => void;
  readonly takeNewer: () => void;
}

/** Why the form can't be published now, or undefined when it can. */
function heldBack(props: ActsProps): string | undefined {
  if (props.unsaved) return 'Save your changes first.';
  if (lacking(props.shown.draft).size > 0) return 'Fill in the fields marked below first.';
  if (!props.form.unpublished) return 'There is nothing new to publish.';
  return undefined;
}

export function FormActs(props: ActsProps): ReactElement {
  const { form, busy, run } = props;
  const [asked, setAsked] = useState<Asked | null>(null);
  const why = heldBack(props);
  return (
    <header className="forms__head">
      <h2 className="card__title">{props.shown.name}</h2>
      <StateLine form={form} />
      {props.manage ? (
        <div className="forms__acts">
          <Button
            variant="primary"
            disabled={!props.unsaved || busy !== null}
            busy={busy === 'save_draft' ? 'Saving…' : undefined}
            onClick={() => {
              run('save_draft');
            }}
          >
            Save
          </Button>
          <Button
            disabled={why !== undefined || busy !== null}
            reason={why}
            busy={busy === 'publish' ? 'Publishing…' : undefined}
            onClick={() => {
              setAsked('publish');
            }}
          >
            Publish
          </Button>
          <TurnButton state={form.state} busy={busy} ask={setAsked} />
          {why === undefined ? null : <span className="forms__fact">{why}</span>}
        </div>
      ) : null}
      {asked === null ? null : (
        <Confirm
          asked={asked}
          onNo={() => {
            setAsked(null);
          }}
          onYes={() => {
            setAsked(null);
            run(asked);
          }}
        />
      )}
      <Trouble problem={props.problem} takeNewer={props.takeNewer} />
    </header>
  );
}

/** The form's state, its newest version, and whether it was changed since. */
function StateLine({ form }: { readonly form: FormView }): ReactElement {
  return (
    <p className="forms__state" data-forms="state">
      {STATE_WORDS[form.state]}
      {form.versions[0] === undefined ? '' : `, version ${String(form.versions[0].number)}`}
      {form.state !== 'draft' && form.unpublished ? ', with changes not published' : ''}
    </p>
  );
}

function TurnButton(props: {
  readonly state: FormView['state'];
  readonly busy: ActName | null;
  readonly ask: (act: Asked) => void;
}): ReactElement | null {
  if (props.state === 'draft') return null;
  const act = props.state === 'published' ? 'close' : 'reopen';
  return (
    <Button
      disabled={props.busy !== null}
      busy={props.busy === act ? 'One moment…' : undefined}
      onClick={() => {
        props.ask(act);
      }}
    >
      {act === 'close' ? 'Close' : 'Open again'}
    </Button>
  );
}

function Trouble(props: {
  readonly problem: Problem | null;
  readonly takeNewer: () => void;
}): ReactElement | null {
  if (props.problem === null) return null;
  return (
    <div role="alert" data-forms="problem">
      <p className="field__error">{props.problem.words}</p>
      {props.problem.stale ? (
        <Button onClick={props.takeNewer}>Drop my changes and show the newer version</Button>
      ) : null}
    </div>
  );
}

function Confirm(props: {
  readonly asked: Asked;
  readonly onYes: () => void;
  readonly onNo: () => void;
}): ReactElement {
  const [title, body] = [useId(), useId()];
  const words = QUESTIONS[props.asked];
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    box.current?.querySelector('button')?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <div
      ref={box}
      className="forms__confirm"
      role="alertdialog"
      aria-labelledby={title}
      aria-describedby={body}
      data-confirm={props.asked}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        props.onNo();
      }}
    >
      <p className="forms__question" id={title}>
        {words.title}
      </p>
      <p id={body}>{words.body}</p>
      <div className="forms__acts">
        <Button onClick={props.onNo}>Cancel</Button>
        <Button variant="primary" onClick={props.onYes}>
          {words.yes}
        </Button>
      </div>
    </div>
  );
}
