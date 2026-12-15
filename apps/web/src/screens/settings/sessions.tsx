// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ General's "Your sessions" (C58): a person sees their own
// live sessions and can end every one but this.
//
// Both calls are the person's own account routes with an empty body
// (`account/sessions/list` and `account/sessions/end-others`, served by
// `core-commands/src/commands/account-sessions.ts`). The server takes the
// person and this session from the credential, so this panel has nothing to
// name another person, another session or an agent with, and this session is
// never among those ended. A session is drawn by when it started and when it
// was last seen; its id is never on the page. Ending is
// confirmed first, as End access is on Settings ▸ Access; then the list is read
// again. A refusal is shown in the server's words, code first, and the list
// stays as it was.

import { useState, type ReactElement } from 'react';
import { Button, Card, Table } from '@launchastro/ui';
import { ownerOf, useDesk, type Tag } from '../../data/owned.ts';
import { useRead } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { RecordState } from '../../views/record-state.tsx';

/** `SessionView` as `listOwnSessions` answers it. */
interface SessionView {
  readonly sessionId: string;
  readonly current: boolean;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
}

interface SessionsList {
  readonly sessions: readonly SessionView[];
}

/** `SessionsEnded` as `endOtherSessions` answers it. */
interface SessionsEnded {
  readonly ended: number;
  readonly signedOutAtProvider: boolean;
}

const COLUMNS = [
  { key: 'which', label: 'Session' },
  { key: 'started', label: 'Started' },
  { key: 'seen', label: 'Last seen' },
];

function SessionsTable(props: { readonly sessions: readonly SessionView[] }): ReactElement {
  const rows = props.sessions.map((session) => ({
    which: session.current ? 'This session' : 'Another session',
    started: session.firstSeenAt,
    seen: session.lastSeenAt,
  }));
  return (
    <div data-sessions="list">
      <Table caption="Your sessions" columns={COLUMNS} rows={rows} />
    </div>
  );
}

function ConfirmEndOthers(props: {
  readonly onEnd: () => void;
  readonly onKeep: () => void;
}): ReactElement {
  return (
    <div data-confirm="end-others">
      <Card
        title="Sign out your other sessions?"
        sub="Every session of yours but this one ends now, on every device. This one stays signed in."
      >
        <span data-act="end">
          <Button variant="primary" onClick={props.onEnd}>
            Sign out other sessions now
          </Button>
        </span>
        <span data-act="keep">
          <Button variant="ghost" onClick={props.onKeep}>
            Keep them
          </Button>
        </span>
      </Card>
    </div>
  );
}

const endedInWords = (result: SessionsEnded): string =>
  `Signed out ${String(result.ended)} other session${result.ended === 1 ? '' : 's'}.` +
  (result.signedOutAtProvider ? '' : ' The sign-in provider has not confirmed it yet.');

/**
 * "Sign out other sessions": confirmed first, then one end-others, then the
 * list again. The press is tagged for its business and person
 * (`data/owned.ts`): an answer for an owner the screen has since left is that
 * owner's alone, and reloads nothing here (#547).
 */
function useEndOthers(client: OperationsClient, grantKey: string, reload: () => void) {
  const [confirming, setConfirming] = useState(false);
  // The press in flight and the last outcome, each for the owner it was made for.
  const [pressed, setPressed] = useState<Tag | null>(null);
  const [told, setTold] = useState<{ readonly tag: Tag; readonly text: string | null } | null>(
    null,
  );
  const desk = useDesk(ownerOf(client, grantKey));
  const endOthers = (): void => {
    setConfirming(false);
    const tag = desk.save();
    setPressed(tag);
    void (async () => {
      const result = await client.account<SessionsEnded>('sessions/end-others');
      setPressed((now) => (now === tag ? null : now));
      if (!desk.owns(tag)) return;
      setTold({ tag, text: 'ok' in result ? endedInWords(result.value) : describeFailure(result) });
      if ('ok' in result) reload();
    })();
  };
  const busy = pressed !== null && desk.owns(pressed);
  const outcome = told !== null && desk.owns(told.tag) ? told.text : null;
  return { confirming, setConfirming, busy, outcome, endOthers };
}

export function OwnSessions(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
}): ReactElement {
  const { client, grantKey } = props;
  const { state, reload } = useRead<SessionsList>({
    live: { hub: hubOf(client), floor: false, topic: () => 'account' },
    rollup: tabRollupFloor(),
    grantKey,
    run: () => client.account<SessionsList>('sessions/list'),
    deps: [client],
  });
  const { confirming, setConfirming, busy, outcome, endOthers } = useEndOthers(
    client,
    grantKey,
    reload,
  );
  return (
    <section className="sb__sect" data-sessions="panel">
      <Card title="Your sessions" sub="Where you are signed in now, newest first.">
        <RecordState state={state} subject="sessions" onRetry={reload} keep>
          {(list) => (
            <div className="stack">
              {outcome === null ? null : (
                <p className="card__sub" role="status" data-sessions-outcome>
                  {outcome}
                </p>
              )}
              <SessionsTable sessions={list.sessions} />
              {confirming ? (
                <ConfirmEndOthers onEnd={endOthers} onKeep={() => setConfirming(false)} />
              ) : null}
              <span data-sessions="end-others">
                <Button
                  busy={busy ? 'Signing out…' : undefined}
                  disabled={!list.sessions.some((session) => !session.current)}
                  reason="You have no other session."
                  onClick={() => setConfirming(true)}
                >
                  Sign out other sessions
                </Button>
              </span>
            </div>
          )}
        </RecordState>
      </Card>
    </section>
  );
}
