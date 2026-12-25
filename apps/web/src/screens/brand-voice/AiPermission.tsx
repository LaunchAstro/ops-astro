// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Button, Switch } from '@launchastro/ui';
import type { ClientAiPermissionResult } from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';

interface Props {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly grantKey: string;
  readonly readOnly?: boolean;
  /** One quiet line that opens to the whole choice, as on the client card. */
  readonly compact?: boolean;
}

type Permission = ClientAiPermissionResult['permission'];
const LABEL = "Let Agency Astro's AI agents work with my answers, files and voice pack";

interface Intent {
  readonly enabled: boolean;
  readonly operationId: string;
}

/** True while the control is on screen; an answer after that is not shown. */
function useMounted(): { readonly current: boolean } {
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  return live;
}

function useChoice(
  props: Props & {
    readonly value: Permission;
    readonly reload: () => void;
    readonly notice: (message: string) => void;
    readonly held: { current: Intent | null };
  },
) {
  const { value, client, held } = props;
  const [pending, setShown] = useState<Intent | null>(held.current);
  // The intent is held above the read, so a read again that redraws the choice keeps its id.
  const setPending = (intent: Intent | null): void => {
    held.current = intent;
    setShown(intent);
  };
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const live = useMounted();
  const owner = useRef(client);
  owner.current = client;
  const send = async (intent: Intent): Promise<void> => {
    if (inFlight.current || !value.canChange || props.readOnly) return;
    inFlight.current = true;
    setBusy(true);
    setPending(intent);
    const result = await client.mutate(
      'client.set_ai_permission',
      {
        clientId: props.clientId,
        enabled: intent.enabled,
      },
      { operationId: intent.operationId },
    );
    if (!live.current) return;
    inFlight.current = false;
    setBusy(false);
    // Another transport in the same session (a changed grant or client remounts the reader): the
    // old answer is not shown, and the intent stays with its id, so Retry replays it (#2986).
    if (owner.current !== client) return;
    if (isUnavailable(result)) {
      props.notice(result.because);
      return;
    }
    const message = isRefusal(result) ? result.fixes?.join(' ') : 'Your choice is saved.';
    props.notice(message?.trim() ? message : 'We could not apply your choice.');
    setPending(null);
    props.reload();
  };
  return { pending, busy, send };
}

function Choice(
  props: Props & {
    readonly value: Permission;
    readonly reload: () => void;
    readonly notice: (message: string) => void;
    readonly held: { current: Intent | null };
  },
): ReactElement {
  const { value, client } = props;
  const { pending, busy, send } = useChoice(props);
  const writable = value.canChange && !props.readOnly;
  const body = (
    <>
      <p>{LABEL}</p>
      {writable ? (
        <Switch
          label={LABEL}
          on={value.modelEgress}
          disabled={busy || pending !== null || (value.archived && !value.modelEgress)}
          reason={
            value.archived ? 'This client is archived. AI use can still be turned off.' : undefined
          }
          onChange={(enabled) => void send({ enabled, operationId: client.newOperationId() })}
        />
      ) : null}
      <p className="card__sub">
        {value.modelEgress ? 'AI use is on.' : 'AI use is off.'} Named services: Anthropic and
        OpenAI.
      </p>
      <PolicyLink />
      {writable && pending !== null && !busy ? (
        <Button onClick={() => void send(pending)}>Retry saving choice</Button>
      ) : null}
      <RequestHistory value={value} />
    </>
  );
  return (
    <ChoiceFrame compact={props.compact === true} on={value.modelEgress}>
      {body}
    </ChoiceFrame>
  );
}

/** The choice as its own card, or folded to one line that opens to it. */
function ChoiceFrame(props: {
  readonly compact: boolean;
  readonly on: boolean;
  readonly children: ReactNode;
}): ReactElement {
  if (props.compact) {
    return (
      <details className="clcard__ai" aria-label="AI permission" data-ai-permission>
        <summary>AI permission · {props.on ? 'on' : 'off'}</summary>
        <div className="stack">{props.children}</div>
      </details>
    );
  }
  return (
    <section className="card stack" aria-label="AI permission" data-ai-permission>
      <h3 className="card__title">AI permission</h3>
      {props.children}
    </section>
  );
}

function PolicyLink(): ReactElement {
  return (
    <a
      href="https://voice.agencyastro.com/ai-services-policy"
      target="_blank"
      rel="noopener noreferrer"
    >
      AI services policy
    </a>
  );
}

function RequestHistory({ value }: { readonly value: Permission }): ReactElement {
  return (
    <details>
      <summary>Client requests</summary>
      {value.requests.length === 0 ? (
        <p>No requests yet.</p>
      ) : (
        <ul>
          {value.requests.map((request) => (
            <li key={request.id} id={`ai-request-${request.id}`}>
              <time dateTime={request.requestedOn}>{request.requestedOn}</time>
              {` · AI ${request.enabled ? 'on' : 'off'} requested · ${request.outcome === 'applied' ? 'applied' : 'not applied'}`}
              {request.requestedByName === undefined ? null : ` · ${request.requestedByName}`}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function PermissionReader(props: Props): ReactElement | null {
  const { client, clientId, grantKey } = props;
  const [notice, setNotice] = useState<{
    readonly client: OperationsClient;
    readonly message: string;
  } | null>(null);
  const held = useRef<Intent | null>(null);
  const { state, reload, own } = useRead<ClientAiPermissionResult>({
    grantKey,
    run: async () =>
      await client.read<ClientAiPermissionResult>('client.ai_permission', { clientId }),
    deps: [client, clientId],
  });
  if (state.outcome === 'denied') return null;
  return (
    <>
      {own && notice?.client === client ? <p role="status">{notice.message}</p> : null}
      <RecordState state={state} subject="AI permission" onRetry={reload}>
        {({ permission }) => (
          <Choice
            {...props}
            value={permission}
            reload={reload}
            held={held}
            notice={(message) => setNotice({ client, message })}
          />
        )}
      </RecordState>
    </>
  );
}

export function AiPermission(props: Props): ReactElement {
  return <PermissionReader key={`${props.grantKey}:${props.clientId}`} {...props} />;
}
