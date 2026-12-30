// SPDX-License-Identifier: AGPL-3.0-only
//
// A CLIENT'S WEBSITE ANSWERS ON THEIR RECORD, read only, below their brand voice (#3911). It reads
// `questionnaire.get` for the client's `website_onboarding` form with each answer's history and
// draws, in the form's own words: no answers yet; or the progress by section, the submitted
// dates, and the answers by section (`questionnaire-parts.tsx`). The client answers; nothing here
// writes, so it draws no box, button or link that could, and a link the client gave is text.
//
// Who may read it is the server's word alone. A reader it refuses sees no section and no sign of
// one, and none is drawn while the first read is in flight, so its heading never comes and goes.
// The app says nothing in its place, and once refused it does not ask again: each refusal is
// audited, so a reader given the right later sees the section on opening the record again. A
// read that did not arrive says so and offers to read again. Keyed on the grant like the record
// above it, so nothing of this client stays after a business or person switch.
//
// An answer to a question the form no longer shows (a stand-in for a link since given) is kept
// by the server and drawn here too, as brand voice's are; the progress counts what shows.

import type { ReactElement } from 'react';
import type { WebsiteQuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';
import { useKeptOutage } from '../../data/kept-outage.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { definitionOf } from './brand-voice-section.tsx';
import {
  QuestionnaireBody,
  drawsNothing,
  questionnaireOrUnavailable,
  refusedReader,
} from './questionnaire-parts.tsx';

/** Another form's answer is never drawn as the website's. */
function websiteOrUnavailable(
  answer: CallResult<WebsiteQuestionnaireGetResult>,
): CallResult<WebsiteQuestionnaireGetResult> {
  const read = questionnaireOrUnavailable(answer);
  if (!('ok' in read) || read.value.questionnaire.form === 'website_onboarding') return read;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

export function WebsiteSection(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}): ReactElement | null {
  const { client, clientId } = props;
  const { state, reload, refresh } = useRead<WebsiteQuestionnaireGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      websiteOrUnavailable(
        await client.read<WebsiteQuestionnaireGetResult>('questionnaire.get', {
          clientId,
          form: 'website_onboarding',
          history: true,
        }),
      ),
    deps: [client, clientId],
  });
  const asks = !refusedReader(state);
  useLiveRefresh(client, props.grantKey, `questionnaire:${clientId}`, refresh, asks);
  const drawn = useKeptOutage(state);
  if (drawsNothing(drawn)) return null;
  return (
    <section className="clbook__voice" aria-label="Website answers" data-website-answers>
      <h3 className="card__title">Website answers</h3>
      <RecordState state={drawn} subject="website answers" onRetry={reload} keep>
        {({ questionnaire }) => (
          <QuestionnaireBody
            form="website"
            questionnaire={questionnaire}
            definition={definitionOf('website', questionnaire)}
            none="No website answers yet."
          />
        )}
      </RecordState>
    </section>
  );
}
