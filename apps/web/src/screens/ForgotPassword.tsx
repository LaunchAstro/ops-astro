// SPDX-License-Identifier: AGPL-3.0-only
import { useRef, useState, type ReactElement } from 'react';
import { Card } from '@launchastro/ui';
import { pathTo } from '../routes.ts';

type State = 'ready' | 'sending' | 'sent' | 'malformed' | 'failed';

/** The route's answers to an address it cannot read: misshapen, or too long. Never about a login. */
const MALFORMED: ReadonlySet<number> = new Set([400, 413]);

const PROBLEMS: Readonly<Partial<Record<State, string>>> = {
  malformed:
    'This is not a complete email address. Check it: it should look like name@example.com.',
  failed: 'We could not accept the request. Try again in a moment.',
};

export interface ForgotPasswordProps {
  readonly apiOrigin: string;
  readonly fetch: typeof globalThis.fetch;
}

function useResetRequest(props: ForgotPasswordProps) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<State>('ready');
  const busy = useRef(false);
  const request = async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setState('sending');
    try {
      const answer = await props.fetch(`${props.apiOrigin}/api/password/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        body: JSON.stringify({ email: email.trim() }),
      });
      if (MALFORMED.has(answer.status)) {
        setState('malformed');
        return;
      }
      if (!answer.ok) throw new Error('Request unavailable');
      setEmail('');
      setState('sent');
    } catch {
      setState('failed');
    } finally {
      busy.current = false;
    }
  };
  return { email, setEmail, state, request };
}

export function ForgotPasswordScreen(props: ForgotPasswordProps): ReactElement {
  const { email, setEmail, state, request } = useResetRequest(props);
  return (
    <div data-screen="forgot-password">
      <Card title="Forgot password">
        {state === 'sent' ? (
          <p role="status">
            If this address has an eligible login, a password reset link will arrive shortly. Check
            your spam folder too. The link works once and expires after 30 minutes.
          </p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void request();
            }}
          >
            <div className="field">
              <label className="field__label" htmlFor="reset-email">
                Email
              </label>
              <input
                id="reset-email"
                className="tf"
                type="email"
                autoComplete="username"
                maxLength={254}
                required
                disabled={state === 'sending'}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            {PROBLEMS[state] === undefined ? null : <p role="alert">{PROBLEMS[state]}</p>}
            <button className="btn btn--primary" type="submit" disabled={state === 'sending'}>
              {state === 'sending' ? 'Requesting…' : 'Send reset link'}
            </button>
          </form>
        )}
        <p>
          If you use an authenticator, contact your administrator for support. A password reset link
          cannot reset that login.
        </p>
        <a href={pathTo('agency:sign-in')}>Back to sign in</a>
      </Card>
    </div>
  );
}
