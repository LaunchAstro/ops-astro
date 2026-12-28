// SPDX-License-Identifier: AGPL-3.0-only
//
// `/sign-in`. An email and a password, then the six-digit code where the
// login has an authenticator app (#1999 PR 3). Nothing else, at any step: no
// business field, hint, list or chooser. The server finds the one business
// the login belongs to, and only once its factor and standing there are
// proved (`session/sign-in-steps.ts`); the page lands the person there.
//
// **The notice above the form prints the server's code.** The API refuses a
// bearer it will not act on with a 401 on one of two codes
// (`docs/local/WEB.md`, "When the session ends"): `AUTH_SESSION_EXPIRED` for a
// bearer whose signature verifies and whose `exp` has passed, and
// `AUTH_UNKNOWN_LOGIN` for a missing, forged, unsigned or subject-less one. Both
// end the session the same way, so the notice says what holds for both: the
// session has ended, this is the word the server used, and anything unsaved is
// gone. The code is printed because a refusal a person cannot quote is a refusal
// they cannot get help with -- the same rule the read states follow. Ended
// access (C58) is the third ending and arrives as 403 `AUTH_ACCESS_ENDED`. Signing
// in again is no help there, so its notice says in plain words that access has
// ended and whom to ask, and prints no code: those words belong to that code
// alone. Every notice carries its code in `data-code`. After the other endings,
// signing in again takes the person back to where they were when it is the same
// business (`use-signed-in.ts`). A person who signs out here is told the same
// about their unsaved edit, without a code.
//
// **A failed sign-in is paired with the password control and announced.** The
// control carries `aria-invalid` and points at the message with
// `aria-describedby`, the pairing `FieldError` documents, and the message sits
// in an alert region so a screen reader hears it when it appears.
//
// **The installation's own legal documents are linked from every step**, at
// an address that names no business (`agency:installation-legal`).

import { useState, type FormEvent, type ReactElement } from 'react';
import { BrandMark, FieldError } from '@launchastro/ui';
import { buildStamp } from '../app-state.ts';
import { pathTo } from '../routes.ts';
import { useSignInSteps, type SignInView } from '../session/sign-in-steps.ts';
import { ACCESS_ENDED } from '../operations/session-endings.ts';
import { CodeField } from '../views/step-up-prompt.tsx';
import { PUBLIC_DOCUMENTS } from './Legal.tsx';
import type { Interruption, Session } from '../session/token.ts';

export interface SignInProps {
  readonly gotrueUrl: string;
  readonly apiOrigin: string;
  readonly fetch: typeof globalThis.fetch;
  readonly onSignedIn: (session: Session) => void;
  /** Set when the person was put here by a session that ended under them. */
  readonly ended: Interruption | null;
  /** True when the person signed out in this tab. */
  readonly signedOut?: boolean;
  /** The version stamp, drawn where the rail would draw it; the build's own when not given. */
  readonly build?: string | null;
}

/** The six-digit code, its continue and its cancel back to the password. */
function CodeStep(props: {
  readonly view: SignInView;
  readonly code: string;
  readonly onCode: (code: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const { codeSaid, checking } = props.view;
  return (
    <>
      <p className="card__sub" data-sign-in="code">
        Enter the six-digit code from your authenticator app to finish signing in. Lost your phone?
        Ask your administrator for help.
      </p>
      <CodeField code={props.code} onCode={props.onCode} ask={{ because: codeSaid, checking }} />
      <div className="signin__foot btnrow">
        <button
          className="btn btn--primary"
          type="submit"
          disabled={checking || !/^\d{6}$/u.test(props.code)}
          aria-busy={checking}
        >
          {checking ? 'Checking…' : 'Continue'}
        </button>
        <button
          className="btn btn--ghost"
          type="button"
          data-sign-in="cancel"
          onClick={props.onCancel}
        >
          Cancel
        </button>
      </div>
    </>
  );
}

/** Why the person is at sign-in when their session ended under them. */
function EndedNotice(props: { readonly ended: Interruption }): ReactElement {
  const { code, idle } = props.ended;
  return (
    <div className="banner banner--warn" role="status" data-reason="session-ended" data-code={code}>
      {code === ACCESS_ENDED ? (
        <p className="banner__body">
          Your access has ended. Ask the person who invited you if you think this is a mistake. Any
          edit you had not saved was not saved.
        </p>
      ) : idle === true ? (
        <p className="banner__body">
          You were signed out after no activity for 8 hours. Your unsaved task and brand voice
          drafts are kept in this tab: sign in again as yourself to go back to them.
        </p>
      ) : (
        <p className="banner__body">
          Your session ended. The server answered <code>{code}</code>. Any edit you had not saved
          was not saved. Sign in again to go back to where you were.
        </p>
      )}
    </div>
  );
}

export function SignIn(props: SignInProps): ReactElement {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const route = { gotrueUrl: props.gotrueUrl, apiOrigin: props.apiOrigin, fetch: props.fetch };
  const { view, submit, check, cancel } = useSignInSteps(route, (landed) => {
    props.onSignedIn(landed satisfies Session);
  });
  const { step, because } = view;
  const asking = step === 'credentials';

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (step === 'code') {
      check(code);
      setCode('');
      return;
    }
    if (!asking) return;
    // The submitted password goes to the grant alone; the field is emptied now.
    submit(email, password);
    setPassword('');
  };

  // Signed out there is no shell: the rail's pages all ask for a session, so
  // the page is the brand mark and the form, held to the kit (B6).
  const build = props.build === undefined ? buildStamp() : props.build;
  return (
    <main className="signin" data-screen="sign-in">
      <form className="signin__form card" aria-labelledby="signin-title" onSubmit={onSubmit}>
        <div className="signin__brand">
          <BrandMark variant="wordmark" />
          <span className="rail__hub">Ops Astro</span>
        </div>
        <h1 className="card__title" id="signin-title">
          Sign in
        </h1>
        {props.ended === null ? null : <EndedNotice ended={props.ended} />}
        {props.ended === null && props.signedOut === true ? (
          <div className="banner banner--info" role="status" data-reason="signed-out">
            <p className="banner__body">
              You have signed out. Any edit you had not saved was not saved.
            </p>
          </div>
        ) : null}
        {step === 'code' ? (
          <CodeStep view={view} code={code} onCode={setCode} onCancel={cancel} />
        ) : (
          <>
            <div className="field">
              <label className="field__label" htmlFor="signin-email">
                Email
              </label>
              <input
                id="signin-email"
                className="tf"
                type="email"
                autoComplete="username"
                required
                disabled={!asking}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                }}
              />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="signin-password">
                Password
              </label>
              <input
                id="signin-password"
                className="tf"
                type="password"
                autoComplete="current-password"
                required
                disabled={!asking}
                aria-invalid={because !== null}
                aria-describedby={because === null ? undefined : 'signin-password-error'}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
              {because === null ? null : (
                <div role="alert">
                  <FieldError controlId="signin-password" say={because} />
                </div>
              )}
            </div>
            <div className="signin__foot btnrow">
              <button
                className="btn btn--primary"
                type="submit"
                disabled={!asking}
                aria-busy={!asking}
              >
                {asking ? 'Sign in' : 'Signing in…'}
              </button>
              {asking ? null : (
                <button
                  className="btn btn--ghost"
                  type="button"
                  data-sign-in="cancel"
                  onClick={cancel}
                >
                  Cancel
                </button>
              )}
            </div>
          </>
        )}
      </form>
      <p>
        <a href={pathTo('agency:forgot-password')}>Forgot password?</a>
      </p>
      {/* The installation's own legal documents (C81, #1999 D5), at addresses that name no business. */}
      <nav aria-label="Legal documents">
        {PUBLIC_DOCUMENTS.map(([document, words]) => (
          <p key={document}>
            <a href={pathTo('agency:installation-legal', { document })}>{words}</a>
          </p>
        ))}
      </nav>
      {/* The version stamp's fixed place when there is no rail (S0-1). */}
      <p className="rail__build signin__build" data-build={build ?? ''}>
        {build === null ? 'Build not stamped' : `Build ${build}`}
      </p>
    </main>
  );
}
