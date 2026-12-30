// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's voice pack page (#4234): an edit here reaches the client only when a person publishes
// it as the next round. Someone who may publish sees each changed part, as the client reads it now
// and as it would read, before the button; anyone else is told how it works and no more. The server
// judges the page and the person again on the publish, against the version and the pack shown here;
// a refusal reads what changed again, so the next press is on what stands.

import { useState, type ReactElement } from 'react';
import { Banner, RichTextView } from '@launchastro/ui';
import type {
  VoicePackChange,
  VoicePackPageResult,
} from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { describeRefusal } from '../../records/submit.ts';
import type { DocsSend } from './docs-write.ts';

/** Refusals that say the reader is not one who publishes: nothing to tell them of. */
const NOT_THEIRS: ReadonlySet<string> = new Set(['SCOPE_NOT_GRANTED', 'NOT_FOUND']);

function Change(props: { readonly change: VoicePackChange }): ReactElement {
  const { title, before, after } = props.change;
  return (
    <details data-pack-change={props.change.part}>
      <summary>{title}</summary>
      <div className="stack">
        <h4>What the client reads now</h4>
        {before === '' ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <RichTextView source={before} audience="team" />
        )}
        <h4>What this page says</h4>
        {after === '' ? (
          <p className="muted">Nothing.</p>
        ) : (
          <RichTextView source={after} audience="team" />
        )}
      </div>
    </details>
  );
}

function Changes(props: {
  readonly preview: VoicePackPageResult;
  readonly send: DocsSend | null;
  readonly onPublished: (round: number) => void;
  readonly onRefused: (words: string) => void;
}): ReactElement {
  const { preview, send } = props;
  const [busy, setBusy] = useState(false);
  const { changes, round, pageId, version, packId } = preview;
  if (preview.finished)
    return <p>This voice pack is finished, so edits here are no longer published.</p>;
  if (changes.length === 0) return <p>This page says what the client reads now.</p>;
  const publish = async () => {
    if (send === null || busy) return;
    setBusy(true);
    const answer = await send(`publish:${pageId}`, 'voice_pack.publish_page', {
      pageId,
      expectedVersion: version,
      packId,
    });
    if (answer.kind === 'left') return;
    setBusy(false);
    if (answer.kind === 'refused') props.onRefused(answer.words);
    else props.onPublished(round);
  };
  return (
    <>
      <h3>{changes.length === 1 ? '1 part changed' : `${changes.length} parts changed`}</h3>
      {changes.map((change) => (
        <Change key={change.part} change={change} />
      ))}
      {send === null ? null : (
        <div className="row">
          <button
            type="button"
            className="btn btn--primary"
            data-docs-act="publish-pack"
            disabled={busy}
            onClick={() => void publish()}
          >
            {busy ? 'Sending…' : `Publish to the client as round ${round}`}
          </button>
        </div>
      )}
    </>
  );
}

/** What came of the presses here: the round published last, and why the last was refused. */
function Said(props: {
  readonly published: number | null;
  readonly refused: string | null;
}): ReactElement {
  const { published, refused } = props;
  return (
    <>
      {published === null ? null : (
        <p role="status" data-pack-published={published}>
          Published as round {published}. The client can read it now, and it has a page of its own.
        </p>
      )}
      {refused === null ? null : (
        <p className="field__error" role="alert" data-docs-refusal="">
          {refused}
        </p>
      )}
    </>
  );
}

export function PublishPack(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly pageId: string;
  readonly version: number;
  /** Null without `docs:write`, which a publish asks too. */
  readonly send: DocsSend | null;
}): ReactElement {
  const { client, grantKey, pageId, version } = props;
  const [published, setPublished] = useState<number | null>(null);
  /** The last refusal's words, and how many there were: each reads what changed again. */
  const [refused, setRefused] = useState<{ readonly words: string | null; readonly times: number }>(
    { words: null, times: 0 },
  );
  const { state } = useRead<VoicePackPageResult>({
    grantKey,
    run: () => client.read<VoicePackPageResult>('voice_pack.page', { pageId }),
    deps: [client, pageId, version, published, refused.times],
  });
  const preview = state.outcome === 'ready' ? state.value : null;
  return (
    <section className="stack" aria-label="Publish this voice pack" data-docs-pack={pageId}>
      <Banner tone="info" lead="A client’s voice pack.">
        The client sees an edit made here only once it is published as their next round.
      </Banner>
      <Said published={published} refused={refused.words} />
      {preview === null ? null : (
        <Changes
          key={`${preview.version}:${preview.packId}`}
          preview={preview}
          send={props.send}
          onPublished={(round) => {
            setRefused(({ times }) => ({ words: null, times }));
            setPublished(round);
          }}
          onRefused={(words) => setRefused(({ times }) => ({ words, times: times + 1 }))}
        />
      )}
      {state.outcome === 'denied' && !NOT_THEIRS.has(state.refusal.code) ? (
        <p className="field__error" data-pack-problem={state.refusal.code}>
          {describeRefusal(state.refusal)}
        </p>
      ) : null}
      {state.outcome === 'unavailable' ? <p className="muted">{state.because}</p> : null}
    </section>
  );
}
