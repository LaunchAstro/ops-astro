// SPDX-License-Identifier: AGPL-3.0-only
//
// A new pin on the spot marked on the revision under review (C35, #2105): its words, sent
// as `review.pin_comment` with the spot as a media fragment on that width's capture. Client
// review is switched off (DECISIONS 43), so every pin is the team's. One attempt id per pin the
// person means, kept until that attempt is answered, so a retry after a lost answer pins once.
// The server's refusal is shown in its own words. An answer settles the draft, its words and
// its marked spot together, only while the draft is still the pin it sent; a draft changed in
// the meantime, other words or another spot, stays whole for its own send.

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button, FormLayout, TextField } from '@launchastro/ui';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { isUndecided } from '../../records/undecided.ts';
import { useCommand } from '../../records/use-command.ts';
import { xywh, type Spot } from './review-geometry.ts';

const MEDIA_FRAGMENTS = 'http://www.w3.org/TR/media-frags/';

/** Who sees a pin: the team alone while client review is off. */
const AUDIENCE = 'internal';

export interface PinFormProps {
  readonly client: OperationsClient;
  readonly revisionId: string;
  readonly width: number;
  readonly spot: Spot;
  /**
   * Told a pin went in, and whether that settled the draft on screen: true when the words and
   * spot shown were still the ones sent, so the marked spot goes with the words.
   */
  readonly onPinned: (settled: boolean) => void;
  readonly onCancel: () => void;
}

/** The pin a draft would send: its revision, width, spot and trimmed words. */
function pinOf(props: PinFormProps, words: string) {
  return {
    revisionId: props.revisionId,
    width: props.width,
    selector: [{ type: 'FragmentSelector', conformsTo: MEDIA_FRAGMENTS, value: xywh(props.spot) }],
    body: words,
    audience: AUDIENCE,
  };
}

/** The pin's words and its send: one attempt id per meant pin. */
function usePin(props: PinFormProps) {
  const [body, setBody] = useState('');
  const { busy, because, run } = useCommand();
  // Each meant pin's attempt id, kept until that attempt is answered.
  const held = useRef(new Map<string, string>());
  // The pin the draft on screen would send now: the one thing an answer is compared with.
  const showing = useRef('');
  showing.current = JSON.stringify(pinOf(props, body.trim()));
  // A form taken away (cancelled, or the spot moved to another width) shows no draft, so an
  // answer it outlived settles nothing: the spot marked by then is another form's.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const submit = (): void => {
    const words = body.trim();
    if (words === '' || busy) return;
    const command = pinOf(props, words);
    const intent = JSON.stringify(command);
    const operationId = held.current.get(intent) ?? props.client.newOperationId();
    held.current.set(intent, operationId);
    run(
      async () => {
        const answer = await props.client.mutate('review.pin_comment', command, { operationId });
        // A refusal that says nothing of the pin leaves a lost one possibly stored.
        const open = isUnavailable(answer) || (isRefusal(answer) && isUndecided(answer));
        if (!open) held.current.delete(intent);
        return answer;
      },
      (settlement) => {
        if (settlement.kind !== 'ok') return;
        const settled = shown.current && showing.current === intent;
        if (settled) setBody('');
        props.onPinned(settled);
      },
    );
  };
  return { body, setBody, busy, because, submit };
}

export function PinForm(props: PinFormProps): ReactElement {
  const { body, setBody, busy, because, submit } = usePin(props);
  return (
    <FormLayout
      label="Pin a comment on the marked spot"
      onSubmit={submit}
      actions={
        <>
          <Button variant="primary" type="submit" {...(busy ? { busy: 'Pinning…' } : {})}>
            Pin comment
          </Button>
          <Button variant="text" onClick={props.onCancel}>
            Cancel
          </Button>
        </>
      }
    >
      <TextField
        label={`Comment on the spot at ${String(props.width)} wide`}
        multiline
        value={body}
        onChange={setBody}
        error={because ?? undefined}
      />
    </FormLayout>
  );
}
