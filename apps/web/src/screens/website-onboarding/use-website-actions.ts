// SPDX-License-Identifier: AGPL-3.0-only
//
// Submit and download wait for every answer save. A failed save or departed owner stops them.

import { useRef, useState } from 'react';
import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../../../../packages/core-records/src/voice/website-definition.ts';
import { websiteReadiness } from '../../../../../packages/core-records/src/voice/website-rules.ts';
import { isRefusal, type OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { websiteExport } from './model.ts';

interface Options {
  readonly client: OperationsClient;
  readonly clientId: string;
  readonly version: string;
  readonly answers: VoiceAnswers;
  readonly writable: boolean;
  readonly current: () => boolean;
  readonly flush: () => Promise<boolean>;
  readonly reload: () => void;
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
  const intent = useRef<{ readonly answers: string; readonly operationId: string } | null>(null);
  const allowed = useRef(options.writable);
  allowed.current = options.writable;
  const run = async (submit: boolean): Promise<void> => {
    if (running.current || !options.current() || (submit && !allowed.current)) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      if (allowed.current && !(await options.flush())) {
        if (options.current())
          setFailure(
            'Some answers are not saved. Open their sections and retry before continuing.',
          );
        return;
      }
      if (!options.current() || (submit && !allowed.current)) return;
      if (submit) {
        if (!websiteReadiness(WEBSITE_V1, options.answers).ready) return;
        const signature = JSON.stringify(
          Object.entries(options.answers)
            .toSorted(([a], [b]) => a.localeCompare(b))
            .map(([code, answer]) => [code, answer.main, answer.followup, answer.note]),
        );
        if (intent.current?.answers !== signature)
          intent.current = { answers: signature, operationId: options.client.newOperationId() };
        const result = await options.client.mutate(
          'questionnaire.submit',
          {
            clientId: options.clientId,
            form: 'website_onboarding',
          },
          { operationId: intent.current.operationId },
        );
        if (!options.current() || !allowed.current) return;
        const why = describeFailure(result);
        setFailure(why);
        // A refusal is an answer: its id goes, so Submit again is a new attempt. A lost one keeps it.
        if (isRefusal(result)) intent.current = null;
        if (why === null) {
          intent.current = null;
          options.reload();
        }
      } else download(options.version, options.answers);
    } finally {
      running.current = false;
      if (options.current()) setBusy(false);
    }
  };
  return { busy, failure, submit: () => void run(true), download: () => void run(false) };
}
