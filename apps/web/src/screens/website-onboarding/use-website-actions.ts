// SPDX-License-Identifier: AGPL-3.0-only
//
// Submit and download wait for every answer save. A failed save or departed owner stops them. A
// submit keeps its operation id until the page can say what became of it (`holding`): a lost
// answer keeps it, a refusal ends it, and one that landed keeps it until a read asked for since
// is drawn, so pressing again before then is the same submission. One that landed, or may have,
// lets go of the older ids, so answers changed back since are a new submission. A submit takes
// the answers the server holds, so while a question waits for the person to choose between two
// answers, neither goes: the page shows one and the server holds the other. The question is
// named instead.

import { useRef, useState } from 'react';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import { websiteReadiness } from '../../../../../packages/core-records/src/voice/website-rules.ts';
import { isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { letOlderGo } from '../brand-voice/use-submit.ts';
import { moment } from '../brand-voice/use-voice-saves.ts';
import { holding, type Held } from '../task/held-operations.ts';
import { websiteExport } from './model.ts';
import { endsId } from './use-website-saves.ts';

interface Options {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly version: string;
  readonly answers: VoiceAnswers;
  /** When the read drawn now was asked for (`moment`); undefined while none is drawn. */
  readonly asked?: number | undefined;
  readonly writable: boolean;
  readonly current: () => boolean;
  readonly flush: () => Promise<boolean>;
  /** The questions where the person has still to choose between two answers. */
  readonly undecided: () => readonly string[];
  readonly reload: () => void;
}

/** The questions to choose at, by their words and section; null when there are none. */
function chooseWords(codes: readonly string[]): string | null {
  if (codes.length === 0) return null;
  const named = codes.map((code) => {
    const prompt = WEBSITE_V1.questions.find((each) => each.code === code)?.prompt ?? code;
    const section = WEBSITE_V1.sections.find((each) => each.questionCodes.includes(code));
    return `“${prompt}”${section === undefined ? '' : ` in ${section.title}`}`;
  });
  return `Choose which answer to keep for ${named.join('; ')}. Then try again.`;
}

function download(version: string, answers: VoiceAnswers): void {
  const blob = new Blob(
    [JSON.stringify(websiteExport(version, new Date().toISOString(), answers), null, 2)],
    { type: 'application/json' },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'website-answers.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
// oxlint-disable-next-line max-lines-per-function -- one guarded action lifecycle, including its cleanup
export function useWebsiteActions(options: Options) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The last press stopped at an open choice: said until the last one is made.
  const [stopped, setStopped] = useState(false);
  const held = useRef<Held>({});
  const landed = useRef<number | null>(null);
  if (landed.current !== null && (options.asked ?? 0) > landed.current) {
    held.current = {};
    landed.current = null;
  }
  const allowed = useRef(options.writable);
  allowed.current = options.writable;
  const run = async (submit: boolean): Promise<void> => {
    if (running.current || !options.current() || (submit && !allowed.current)) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    setStopped(false);
    try {
      if (allowed.current && !(await options.flush())) {
        if (!options.current()) return;
        if (options.undecided().length > 0) setStopped(true);
        else
          setFailure(
            'Some answers are not saved. Open their sections and retry before continuing.',
          );
        return;
      }
      if (!options.current() || (submit && !allowed.current)) return;
      if (submit) {
        if (!websiteReadiness(WEBSITE_V1, options.answers).ready) return;
        const words = Object.entries(options.answers)
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([code, answer]) => [code, answer.main, answer.followup, answer.note]);
        const ids = held.current;
        const hold = holding(ids, 'questionnaire.submit', words, () =>
          options.client.newOperationId(),
        );
        const earlier = { ...ids };
        const result = await options.client.mutate(
          'questionnaire.submit',
          {
            clientId: options.clientId,
            form: 'website_onboarding',
          },
          { operationId: hold.id },
        );
        const why = describeFailure(result);
        if (why === null) landed.current = moment();
        if (why === null || isUnavailable(result)) letOlderGo(ids, earlier, hold.id);
        if (endsId(result)) hold.settle('refused');
        if (!options.current() || !allowed.current) return;
        setFailure(why);
        if (why === null) options.reload();
      } else download(options.version, options.answers);
    } finally {
      running.current = false;
      if (options.current()) setBusy(false);
    }
  };
  return {
    busy,
    failure: failure ?? (stopped ? chooseWords(options.undecided()) : null),
    submit: () => void run(true),
    download: () => void run(false),
  };
}
