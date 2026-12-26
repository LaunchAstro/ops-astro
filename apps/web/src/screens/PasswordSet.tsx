// SPDX-License-Identifier: AGPL-3.0-only
//
// `/password/#<token>`: the link an invited person is mailed once their login
// is made, to set its first password. The token is in the fragment, which no
// request carries to a server. The page takes it once, then clears it from
// the address bar and the tab's history entry before it draws or asks
// anything, and holds it in memory alone, as the invitation's page does.
//
// The person types the password twice. Two that differ, or one outside 12 to
// 72 bytes, send nothing. Setting sends the token and the password, and
// nothing else, to `POST /api/password/set`, then says to sign in. Every link
// that cannot be used reads alike, whatever the reason; the page never
// repeats the token or the password.

import { useState, type ReactElement } from 'react';
import { Card, FieldError } from '@launchastro/ui';
import { pathTo } from '../routes.ts';

export const PASSWORD_SET_API_PATH = '/api/password/set';

/** The bounds the route holds a password to, in UTF-8 bytes. */
const BYTES = { least: 12, most: 72 } as const;

type Outcome = 'set' | 'invalid' | 'refused' | 'support' | 'failed';
type Problem = 'differ' | 'length';

const WORDS: Readonly<Record<Outcome, string>> = {
  set: 'Your password is set. Sign in with your email address and this password.',
  invalid:
    'This link cannot be used. It may have been used already, replaced by a newer one, or expired, or your access may have ended. Ask the person who invited you.',
  refused:
    'That password was not accepted. Ask the person who invited you for a new link, and choose a different password.',
  support:
    'This login needs a person to reset it. Ask the person who invited you; nothing has been changed.',
  failed: 'Something went wrong on our side. Ask the person who invited you for a new link.',
};

const PROBLEMS: Readonly<Record<Problem, string>> = {
  differ: 'The two passwords differ. Type the same password in both.',
  // The bounds are bytes: a plain letter is one, an accented letter two, an emoji four or more.
  length: `Use a password of ${BYTES.least} to ${BYTES.most} characters. Accented letters, letters of other alphabets and emoji count as two or more each.`,
};

export interface PasswordSetScreenProps {
  /** The whole address, fragment included, as the tab held it on arrival. */
  readonly path: string;
  readonly apiOrigin: string;
  readonly fetch: typeof globalThis.fetch;
  /** The tab whose address bar and history entry the token is cleared from. */
  readonly tab: Pick<Window, 'location' | 'history'>;
}

/** The token from the arrival address, the address bar cleared of it first. */
function takeToken(path: string, tab: PasswordSetScreenProps['tab']): string {
  const token = new URL(path, 'http://here').hash.slice(1);
  if (tab.location.hash !== '') {
    tab.history.replaceState(
      tab.history.state,
      '',
      `${tab.location.pathname}${tab.location.search}`,
    );
  }
  return token;
}

/** The answer's code, or nothing when its body is not one. */
async function codeOf(answer: Response): Promise<unknown> {
  try {
    const body: unknown = await answer.json();
    return typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['code']
      : undefined;
  } catch {
    return undefined;
  }
}

async function setPassword(
  props: PasswordSetScreenProps,
  token: string,
  password: string,
): Promise<Outcome> {
  try {
    const answer = await props.fetch(`${props.apiOrigin}${PASSWORD_SET_API_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, password }),
      redirect: 'error',
    });
    if (answer.status === 200) return 'set';
    if (answer.status === 422) return 'refused';
    if (answer.status === 403) return 'support';
    if (answer.status === 400)
      return (await codeOf(answer)) === 'PASSWORD_INVALID' ? 'refused' : 'invalid';
    if (answer.status === 401 || answer.status === 413) return 'invalid';
    return 'failed';
  } catch {
    return 'failed';
  }
}

/** Why two typed passwords send nothing, or nothing. */
function problemWith(password: string, again: string): Problem | undefined {
  if (password !== again) return 'differ';
  const bytes = new TextEncoder().encode(password).length;
  return bytes < BYTES.least || bytes > BYTES.most ? 'length' : undefined;
}

/** One password field, its label, and its problem when it has one. */
function PasswordField(props: {
  readonly name: 'password' | 'again';
  readonly label: string;
  readonly value: string;
  readonly onValue: (value: string) => void;
  readonly disabled: boolean;
  readonly problem: Problem | undefined;
}): ReactElement {
  const id = `password-set-${props.name}`;
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {props.label}
      </label>
      <input
        id={id}
        name={props.name}
        className="tf"
        type="password"
        autoComplete="new-password"
        required
        disabled={props.disabled}
        aria-invalid={props.problem !== undefined}
        aria-describedby={props.problem === undefined ? undefined : `${id}-error`}
        value={props.value}
        onChange={(event) => {
          props.onValue(event.target.value);
        }}
      />
      {props.problem === undefined ? null : (
        <div role="alert" data-problem={props.problem}>
          <FieldError controlId={id} say={PROBLEMS[props.problem]} />
        </div>
      )}
    </div>
  );
}

/** The two fields and the button, until the route has answered; then what it said. */
function PasswordForm(props: {
  readonly token: string;
  readonly screen: PasswordSetScreenProps;
  readonly onOutcome: (outcome: Outcome) => void;
}): ReactElement {
  const [password, setFirst] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState<Problem | undefined>();
  const [sending, setSending] = useState(false);
  const onSet = async (): Promise<void> => {
    const found = problemWith(password, again);
    setProblem(found);
    if (found !== undefined) return;
    setSending(true);
    const done = await setPassword(props.screen, props.token, password);
    // The fields are emptied once answered: the page keeps no password.
    setFirst('');
    setAgain('');
    props.onOutcome(done);
  };
  return (
    <>
      <p>Choose the password you will sign in to Ops Astro with.</p>
      <PasswordField
        name="password"
        label="Password"
        value={password}
        onValue={setFirst}
        disabled={sending}
        problem={problem === 'length' ? problem : undefined}
      />
      <PasswordField
        name="again"
        label="The same password again"
        value={again}
        onValue={setAgain}
        disabled={sending}
        problem={problem === 'differ' ? problem : undefined}
      />
      <button
        className="btn btn--primary"
        type="button"
        disabled={sending}
        onClick={() => void onSet()}
      >
        {sending ? 'Setting…' : 'Set the password'}
      </button>
    </>
  );
}

export function PasswordSetScreen(props: PasswordSetScreenProps): ReactElement {
  // Taken once, before the first draw: the token never stays in the address.
  const [token] = useState(() => takeToken(props.path, props.tab));
  const [outcome, setOutcome] = useState<Outcome | undefined>(token === '' ? 'invalid' : undefined);
  return (
    <div data-screen="password-set" data-stage={outcome ?? 'ready'}>
      <Card title="Set your password">
        {outcome === undefined ? (
          <PasswordForm token={token} screen={props} onOutcome={setOutcome} />
        ) : (
          <p data-outcome={outcome}>{WORDS[outcome]}</p>
        )}
        {outcome === 'set' ? <a href={pathTo('agency:sign-in')}>Go to sign in</a> : null}
      </Card>
    </div>
  );
}
