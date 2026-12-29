// SPDX-License-Identifier: AGPL-3.0-only
//
// ENQUIRIES (#3342), on a client's card: each message a form outside the app sent about it, the
// newest first, as plain text. A stranger typed every word, so the card says why a message stands
// there and that its address was not checked. A client with none draws nothing.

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

const MATCHED: Readonly<Record<EnquiryView['matchedBy'], string>> = {
  new: 'This lead was made from it. Its email address was typed and not checked.',
  email: 'Put here by its email address, which was typed and not checked.',
  phone: 'Put here by its phone number, which was typed and not checked.',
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

interface Line {
  /** Its own in the message: a form's question may repeat another's words, or a label here. */
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

/** The lines of one message that hold something. */
function linesOf(one: EnquiryView): readonly Line[] {
  const lines: readonly (readonly [id: string, label: string, value: string])[] = [
    ['name', 'Name', one.name],
    ['email', 'Email', one.email],
    ['phone', 'Phone', one.phone],
    ['business', 'Business', one.businessName],
    ['interest', 'Interested in', one.interest],
    ['heard', 'How they heard', one.howHeard],
    ['source', 'Source', SOURCES[one.source] ?? one.source],
    ...one.answers.map(({ question, answer }, at) => [`answer-${at}`, question, answer] as const),
    ...one.withheld.map(
      (question, at) =>
        [`withheld-${at}`, question, 'Answered. Only billing managers see it.'] as const,
    ),
    ['page', 'Page', one.page],
    ...CAME_WITH.map(([key, label]) => [key, label, one.attribution[key] ?? ''] as const),
  ];
  return lines.flatMap(([id, label, value]) => (value === '' ? [] : [{ id, label, value }]));
}

function Enquiry(props: { readonly one: EnquiryView }): ReactElement {
  const { one } = props;
  return (
    <li className="card" data-enquiry={one.id}>
      <p className="card__sub">{WHEN.format(new Date(one.receivedAt))}</p>
      <p className="card__sub">{MATCHED[one.matchedBy]}</p>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{one.message}</p>
      <dl>
        {linesOf(one).map(({ id, label, value }) => (
          <div key={id}>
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
