// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's voice pack, read (#4207): where it stands, its thirteen guidance parts as cards,
// each opened on this page, and its sixteen writing samples. Until a pack is published the page
// says what happens next. A finished pack (#4210) opens with its portrait, when the team has written
// one, and downloads as one file. Nothing here writes. A teammate who opens the address sees the same
// page, labelled as a preview of what the client sees.

import { Fragment, useEffect, useRef, useState, type ReactElement } from 'react';
import { Banner, Button, Card, RichTextView } from '@launchastro/ui';
import type {
  VoicePackGetResult,
  VoicePackSampleView,
  VoicePackView,
} from '../../../../../packages/core-wire/src/index.ts';
import { VOICE_PACK_PARTS } from '../../../../../packages/core-records/src/voice/rules.ts';
import { useHeldKeys } from '../../data/held-keys.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { submittedOn } from '../brand-voice/labels.ts';
import { PackPart } from './PackPart.tsx';
import { savePackFile } from './pack-file.ts';

export interface VoicePackScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}

/** What each part is for, in the client's words. */
const PART_NOTES: Readonly<Record<(typeof VOICE_PACK_PARTS)[number]['key'], string>> = {
  guide: 'Who you are and how you sound, in one read.',
  tone: 'How warm, plain or playful your writing is.',
  pillars: 'The themes everything you say comes back to.',
  vocab: 'The words your customers use.',
  objections: 'What people ask before they say yes.',
  proof: 'What you can point to, and what may be quoted.',
  personas: 'The people you write for.',
  donts: 'What to say, and what never to say.',
  compliance: 'The rules your writing keeps to.',
  followup: 'Questions still open for you.',
  channels: 'How your voice changes from place to place.',
  storybrand: 'The order a page of yours follows.',
  overrides: 'Corrections from your reviews.',
};

const NOT_YET: Readonly<Partial<Record<VoicePackGetResult['standing'], string>>> = {
  not_submitted: 'We write it from your brand voice answers. Submit those first.',
  awaiting_preparation: 'We have your answers and are writing it. It will show here.',
};

/** `social-organic` as a reader sees it. */
const jobName = (job: string): string => {
  if (job === 'faq') return 'FAQ';
  const words = job.replaceAll('-', ' ');
  return words.slice(0, 1).toUpperCase() + words.slice(1);
};

/** Plain writing as it was written, its line breaks kept: a sample is copy, never Markdown. */
function Written(props: { readonly text: string }): ReactElement {
  return (
    <p>
      {props.text.split(/\r?\n/u).map((line, place) => (
        <Fragment key={place}>
          {place === 0 ? null : <br />}
          {line}
        </Fragment>
      ))}
    </p>
  );
}

function Samples(props: { readonly samples: readonly VoicePackSampleView[] }): ReactElement {
  return (
    <section className="stack" data-voice-samples={props.samples.length}>
      <h2 className="sec__head">Your voice in use</h2>
      {props.samples.map((sample) => (
        <Card
          key={sample.id}
          title={jobName(sample.job)}
          sub={`${sample.channel} · ${sample.audience}`}
        >
          <div className="stack">
            <Written text={sample.text} />
            <details>
              <summary>Why it is written this way</summary>
              <Written text={sample.why} />
            </details>
          </div>
        </Card>
      ))}
    </section>
  );
}

function OpenPart(props: {
  readonly pack: VoicePackView;
  readonly place: number;
  readonly onOpen: (place: number | null) => void;
}): ReactElement | null {
  const { place, onOpen } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  // The reader pressed a card or Next, which is gone now: the part's own heading takes the focus.
  useEffect(() => {
    heading.current?.focus();
  }, [place]);
  const part = VOICE_PACK_PARTS[place];
  if (part === undefined) return null;
  return (
    <article className="stack" data-voice-part={part.key}>
      <div className="form__actions">
        <Button onClick={() => onOpen(null)}>All parts</Button>
      </div>
      <h2 className="sec__head" tabIndex={-1} ref={heading}>
        {part.title}
      </h2>
      <PackPart title={part.title} source={props.pack.parts[part.key] ?? ''} />
      <div className="form__actions">
        <Button disabled={place === 0} onClick={() => onOpen(place - 1)}>
          Previous part
        </Button>
        <Button disabled={place === VOICE_PACK_PARTS.length - 1} onClick={() => onOpen(place + 1)}>
          Next part
        </Button>
      </div>
    </article>
  );
}

/** A finished pack's portrait and its file. */
function Finished(props: { readonly answer: VoicePackGetResult }): ReactElement {
  const { portrait } = props.answer;
  return (
    <>
      {portrait === null ? null : (
        <Card title="Your brand portrait">
          <div data-voice-portrait="">
            <RichTextView source={portrait} audience="client" />
          </div>
        </Card>
      )}
      <Card
        title="Take it with you"
        actions={
          <Button onClick={() => savePackFile(props.answer)}>Download your voice pack</Button>
        }
      >
        <p>One file with every part, for a writer or an AI assistant.</p>
      </Card>
    </>
  );
}

function Contents(props: {
  readonly pack: VoicePackView;
  readonly onOpen: (place: number) => void;
}): ReactElement {
  return (
    <>
      <Card title="Your voice pack" sub={`Published ${submittedOn(props.pack.publishedAt)}`}>
        <p>How your business sounds, written from your answers. Use it whenever you write.</p>
      </Card>
      <ol className="packparts" aria-label="Parts of your voice pack">
        {VOICE_PACK_PARTS.map((part, place) => (
          <li key={part.key} data-voice-part-card={part.key}>
            <Card title={part.title}>
              <p className="packparts__note">{PART_NOTES[part.key]}</p>
              <div className="packparts__foot">
                <Button onClick={() => props.onOpen(place)}>
                  Read<span className="visually-hidden"> {part.title}</span>
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ol>
      <Samples samples={props.pack.samples} />
    </>
  );
}

function Pack(props: {
  readonly answer: VoicePackGetResult;
  /** True for a reader who does not answer (a teammate); null while the keys are being asked. */
  readonly preview: boolean | null;
}): ReactElement {
  const { pack, standing } = props.answer;
  const [open, setOpen] = useState<number | null>(null);
  const mode = props.preview === null ? undefined : props.preview ? 'preview' : 'client';
  return (
    <section
      className="page stack"
      data-screen="voice-pack"
      data-voice-standing={standing}
      data-voice-mode={mode}
    >
      {props.preview === true ? (
        <Banner tone="info" lead="Preview.">
          The client sees this page.
        </Banner>
      ) : null}
      {pack === null ? (
        <Card title="Your voice pack is not here yet">
          <p>{NOT_YET[standing] ?? ''}</p>
        </Card>
      ) : open === null ? (
        <>
          {standing === 'finished' ? <Finished answer={props.answer} /> : null}
          <Contents pack={pack} onOpen={setOpen} />
        </>
      ) : (
        <OpenPart pack={pack} place={open} onOpen={setOpen} />
      )}
    </section>
  );
}

export function VoicePackScreen(props: VoicePackScreenProps): ReactElement {
  const { client, clientId } = props;
  const keys = useHeldKeys(client, true);
  const { state, reload } = useRead<VoicePackGetResult>({
    grantKey: props.grantKey,
    run: async () => await client.read<VoicePackGetResult>('voice_pack.get', { clientId }),
    deps: [clientId],
  });
  return (
    <RecordState state={state} subject="voice pack" onRetry={reload} keep>
      {(answer) => (
        <Pack
          key={answer.pack?.packId ?? answer.standing}
          answer={answer}
          preview={keys === null ? null : !keys.has('questionnaire:write')}
        />
      )}
    </RecordState>
  );
}
