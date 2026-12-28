// SPDX-License-Identifier: AGPL-3.0-only
//
// ENQUIRIES (#3342), on a client's card: each message a form outside the app sent about it, the
// newest first, as plain text. A stranger typed every word, so the card says where a message was
// matched and that the match was not checked. A client with none draws nothing.

import type { ReactElement } from 'react';
import type {
  EnquiryListResult,
  EnquiryView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';

const WHEN = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

const MATCHED: Readonly<Record<EnquiryView['matchedBy'], string | null>> = {
  new: null,
  email: 'Put here by its email address, which was typed and not checked.',
  name: 'Put here by the business name alone, which was typed and not checked.',
};

const SOURCES: Readonly<Record<string, string>> = {
  'google-ads': 'Google Ads',
  'meta-ads': 'Meta Ads',
  campaign: 'Campaign',
  'organic-search': 'Google search',
  referral: 'Referral',
  direct: 'Direct',
};

const CAME_WITH: readonly (readonly [key: string, label: string])[] = [
  ['utmCampaign', 'Campaign'],
  ['utmTerm', 'Search term'],
  ['landingPage', 'Landing page'],
  ['referrer', 'Came from'],
];

function enquiriesOrUnavailable(
  answer: CallResult<EnquiryListResult>,
): CallResult<EnquiryListResult> {
  if (!('ok' in answer)) return answer;
  if (Array.isArray((answer.value as Partial<EnquiryListResult>).enquiries)) return answer;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

/** The lines of one message that hold something. */
function linesOf(one: EnquiryView): readonly (readonly [label: string, value: string])[] {
  return [
    ['Name', one.name],
    ['Email', one.email],
    ['Phone', one.phone],
    ['Business', one.businessName],
    ['Interested in', one.interest],
    ['How they heard', one.howHeard],
    ['Source', SOURCES[one.source] ?? one.source],
    ...one.answers.map(({ question, answer }) => [question, answer] as const),
    ...one.withheld.map(
      (question) => [question, 'Answered. Only billing managers see it.'] as const,
    ),
    ['Page', one.page],
    ...CAME_WITH.map(([key, label]) => [label, one.attribution[key] ?? ''] as const),
  ].filter(([, value]) => value !== '') as readonly (readonly [string, string])[];
}

function Enquiry(props: { readonly one: EnquiryView }): ReactElement {
  const { one } = props;
  const matched = MATCHED[one.matchedBy];
  return (
    <li className="card" data-enquiry={one.id}>
      <p className="card__sub">{WHEN.format(new Date(one.receivedAt))}</p>
      {matched === null ? null : <p className="card__sub">{matched}</p>}
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{one.message}</p>
      <dl>
        {linesOf(one).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd style={{ overflowWrap: 'anywhere' }}>{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

export function ClientEnquiries(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly clientId: string;
}): ReactElement {
  const { client, clientId } = props;
  const { state, reload, refresh } = useRead<EnquiryListResult>({
    grantKey: props.grantKey,
    run: async () =>
      enquiriesOrUnavailable(await client.read<EnquiryListResult>('enquiry.list', { clientId })),
    deps: [client, clientId],
  });
  useLiveRefresh(client, props.grantKey, `client:${clientId}`, refresh);
  return (
    <RecordState state={state} subject="enquiries" onRetry={reload} keep>
      {({ enquiries }) =>
        enquiries.length === 0 ? null : (
          <section aria-label="Enquiries">
            <h2 className="card__title">Enquiries</h2>
            <ul style={{ listStyle: 'none', padding: 0 }}>
              {enquiries.map((one) => (
                <Enquiry key={one.id} one={one} />
              ))}
            </ul>
          </section>
        )
      }
    </RecordState>
  );
}
