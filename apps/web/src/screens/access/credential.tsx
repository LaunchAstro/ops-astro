// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's agent credential (API-2, owner check U18): a person
// makes one for themselves with task access only, `task:read` and
// `task:write` over the whole business, through `credential.issue`, and
// revokes it with `credential.revoke` by its id. It is drawn only when
// `session.capabilities` says the session holds `credential:write`; the
// server still refuses anyone else, and any key the person does not hold.
//
// The secret is in the issue answer alone. It is drawn once, in a read-only
// field, until the person hides it or the page goes; it is in no outcome
// line, no storage and no log. The credentials themselves are listed from
// `credential.list` (`credential-list.tsx`, #1837), read again after each
// issue or revocation, so one made earlier is revoked here too.
//
// One operation id and one body per intent, held until an answer arrives, so
// a retry after a lost answer replays the first issue (which derives the same
// secret again) instead of making a second credential. A revocation holds its
// operation id the same way, so its retry replays the revocation made; an
// answer that it is revoked already (`CREDENTIAL_ALREADY_REVOKED`) shows it
// revoked too and reads the list again, and either drops the secret. A
// business or person switch answers the capabilities read loading, so the
// section unmounts and the secret, the list and any answer still out go with it.

import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button, Card, Select, TextField } from '@launchastro/ui';
import type { ReadState } from '../../data/authorised-read.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import type { SubmitResult } from '../../records/submit.ts';
import type {
  AgentCredentialView,
  CapabilitiesResult,
} from '../../../../../packages/core-wire/src/index.ts';
import { CredentialRows, useCredentialList } from './credential-list.tsx';
import { useAct } from './use-act.tsx';

/** Task access only: never decide, share, manage or a money key (`credential-write.ts`). */
const TASK_ONLY = [
  { collection: 'task', action: 'read' },
  { collection: 'task', action: 'write' },
] as const;

/** How long it lives; the server's limit is 90 days (`CREDENTIAL_MAX_DAYS`). */
const LIVES = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Who the section is for: a holder of `credential:write`, who makes one, or of
 * `access:manage`, who lists and revokes every person's (S2561-2). Null for
 * anyone else. The server judges both again (`credential.list`, `.revoke`).
 */
function holderOf(
  state: ReadState<CapabilitiesResult>,
): { readonly personId: string; readonly makes: boolean } | null {
  const held =
    state.outcome === 'loading' ? state.previous : state.outcome === 'ready' ? state.value : null;
  if (held === null) return null;
  const holds = (collection: string, action: string): boolean =>
    held.grants.some((grant) => grant.collection === collection && grant.action === action);
  const makes = holds('credential', 'write');
  return makes || holds('access', 'manage') ? { personId: held.personId, makes } : null;
}

type Issue = {
  readonly scope: typeof TASK_ONLY;
  readonly purpose: string;
  readonly expiresAt: string;
};

/** The issue answer's secret, or null when it names no credential and secret. */
function secretOf(result: SubmitResult): string | null {
  if (!('ok' in result)) return null;
  const { credentialId, credential } = result.value.detail ?? {};
  if (typeof credentialId !== 'string' || typeof credential !== 'string') return null;
  return credential;
}

/** One operation id and body per intent, kept until an answer arrives. */
function useIssue(client: OperationsClient) {
  const intent = useRef<{ readonly key: string; readonly id: string; readonly body: Issue }>(null);
  return (purpose: string, days: string) => {
    const key = `${purpose}\n${days}`;
    if (intent.current?.key !== key) {
      const expiresAt = new Date(Date.now() + Number(days) * DAY_MS).toISOString();
      const body = { scope: TASK_ONLY, purpose, expiresAt };
      intent.current = { key, id: client.newOperationId(), body };
    }
    const { id, body } = intent.current;
    return async (): Promise<SubmitResult> => {
      const answer = await client.mutate('credential.issue', body, { operationId: id });
      if (!isUnavailable(answer)) intent.current = null;
      return answer;
    };
  };
}

/** One operation id per credential's revocation, kept until an answer arrives. */
function useRevoke(client: OperationsClient) {
  const intents = useRef(new Map<string, string>());
  return (credentialId: string) => {
    const id = intents.current.get(credentialId) ?? client.newOperationId();
    intents.current.set(credentialId, id);
    return async (): Promise<SubmitResult> => {
      const answer = await client.mutate(
        'credential.revoke',
        { credentialId },
        { operationId: id },
      );
      if (!isUnavailable(answer)) intents.current.delete(credentialId);
      return answer;
    };
  };
}

/** The revocation applied, now or before: what the row and the secret follow. */
const revokedBy = (result: SubmitResult): boolean =>
  'ok' in result || (isRefusal(result) && result.code === 'CREDENTIAL_ALREADY_REVOKED');

function Secret(props: { readonly secret: string; readonly onHide: () => void }): ReactElement {
  return (
    <div className="stack" data-credential-new>
      <label className="field__label" htmlFor="agent-credential-secret">
        The credential, shown only this once: copy it now
      </label>
      <input
        id="agent-credential-secret"
        className="tf"
        readOnly
        value={props.secret}
        data-credential-secret
        onFocus={(event) => event.target.select()}
      />
      <span data-act="hide-secret">
        <Button variant="ghost" onClick={props.onHide}>
          Hide it
        </Button>
      </span>
    </div>
  );
}

/**
 * The section's acts: the issue, the secret it answered, and the revocations
 * applied here, each followed by the list read again (`reload`).
 */
function useCredentials(client: OperationsClient, reload: () => void) {
  const { act, busy, outcome } = useAct(reload);
  const issue = useIssue(client);
  const revoking = useRevoke(client);
  const [secret, setSecret] = useState<string | null>(null);
  const [revoked, setRevoked] = useState<ReadonlySet<string>>(new Set());
  /** True once the issue answered a credential, so the form may clear what was sent. */
  const make = async (purpose: string, days: string): Promise<boolean> => {
    const result = await act(issue(purpose, days), `Made an agent credential for ${purpose}.`);
    const made = result === null ? null : secretOf(result);
    if (made === null) return false;
    setSecret(made);
    return true;
  };
  const revoke = async (one: AgentCredentialView): Promise<void> => {
    const result = await act(
      revoking(one.credentialId),
      `Revoked the agent credential for ${one.purpose}. Its next command is refused.`,
    );
    if (result === null || !revokedBy(result)) return;
    // `useAct` reads the list again after a success; a revoked-already refusal asks it here.
    if (!('ok' in result)) reload();
    setSecret(null);
    setRevoked((was) => new Set([...was, one.credentialId]));
  };
  return { busy, outcome, secret, hide: () => setSecret(null), revoked, make, revoke };
}

function MakeForm(props: {
  readonly busy: boolean;
  readonly onMake: (purpose: string, days: string) => Promise<boolean>;
}): ReactElement {
  const [purpose, setPurpose] = useState('');
  const [days, setDays] = useState('30');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const typed = purpose.trim();
    if (typed === '') return;
    void (async () => {
      // Only the purpose that was sent is cleared; anything typed since stays.
      if (await props.onMake(typed, days)) setPurpose((was) => (was.trim() === typed ? '' : was));
    })();
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div data-field="purpose">
        <TextField label="What it is for" value={purpose} onChange={setPurpose} />
      </div>
      <div data-field="life">
        <Select label="Lasts" value={days} onChange={setDays} options={LIVES} />
      </div>
      <div className="btnrow" data-act="make">
        <Button
          type="submit"
          variant="primary"
          busy={props.busy ? 'Making the credential…' : undefined}
          disabled={purpose.trim() === ''}
        >
          Make agent credential
        </Button>
      </div>
    </form>
  );
}

/** Drawn only for a session whose capabilities hold `credential:write` or `access:manage`. */
export function AgentCredential(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly capabilities: ReadState<CapabilitiesResult>;
}): ReactElement | null {
  const holder = holderOf(props.capabilities);
  if (holder === null) return null;
  return (
    <Section
      client={props.client}
      grantKey={props.grantKey}
      personId={holder.personId}
      makes={holder.makes}
    />
  );
}

function Section(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** The signed-in person (`session.capabilities`), whose rows name no person. */
  readonly personId: string;
  /** Holds `credential:write`, so the form that makes one is drawn. */
  readonly makes: boolean;
}): ReactElement {
  const { state, reload } = useCredentialList(props.client, props.grantKey);
  const { busy, outcome, secret, hide, revoked, make, revoke } = useCredentials(
    props.client,
    reload,
  );
  return (
    <section className="sec" data-access-section="credential">
      {outcome}
      <div data-access="credential">
        <Card
          title="Agent credential"
          sub="For an agent of yours on the command line or the API: task:read and task:write over the whole business, nothing else"
        >
          {secret === null ? null : <Secret secret={secret} onHide={hide} />}
          <CredentialRows
            state={state}
            reload={reload}
            personId={props.personId}
            revoked={revoked}
            busy={busy}
            onRevoke={(one) => void revoke(one)}
          />
          {props.makes ? <MakeForm busy={busy} onMake={make} /> : null}
        </Card>
      </div>
    </section>
  );
}
