// SPDX-License-Identifier: AGPL-3.0-only
// The business's clients (C32), as the task's client field and the to-dos'
// client scope ask them, and one client's record (#2642), as the Clients
// screen opens Harbour Physio's:
// the client type's fields in its layout, some set and some not, with the
// history of billing email and lifecycle, and the services it takes, picked
// from the business's own (`service.list`), its tags, picked from the
// business's client tags (`client_tag.list`), a writing reference and separate
// brand voice and website questionnaires. Every name and address is made up.

import type { ReferenceListResult } from '../../packages/core-commands/src/reads/references-read.ts';
import { ONBOARDING } from './made-up-onboarding.ts';
import type {
  ClientListResult,
  ClientTagListResult,
  EnquiryListResult,
  QuestionnaireGetResult,
  RecordGetResult,
  ServiceListResult,
  VoicePackGetResult,
  WebsiteQuestionnaireGetResult,
} from '../../packages/core-wire/src/index.ts';
import {
  VOICE_V5,
  WEBSITE_V1,
  followupShows,
  voiceProgress,
  voiceReadiness,
  websiteOffers,
  websiteProgress,
  websiteQuestionShows,
  websiteReadiness,
} from '../../packages/core-records/src/voice/index.ts';
import { HARBOUR, MERIDIAN, MIA, NATHAN } from './made-up-access.ts';
import { HARBOUR_PACK } from './made-up-voice-pack.ts';
import { CONTACTS } from './made-up-client-contacts.ts';
import { FORM_READS } from './made-up-forms.ts';

const AT = '2026-09-24T03:00:00.000Z';

const SEO = { recordId: 's-seo', name: 'SEO' };
const WEBSITES = { recordId: 's-websites', name: 'Websites' };
const ALLIED_HEALTH = { recordId: 't-allied-health', name: 'Allied health' };
const RETAINER = { recordId: 't-retainer', name: 'Retainer' };

const HARBOUR_RECORD: RecordGetResult = {
  ok: true,
  record: {
    recordId: HARBOUR.clientId,
    name: HARBOUR.name,
    revision: 3,
    archived: false,
    // #2643: no Xero contact pasted on Harbour's record.
    externalIds: [],
    fields: [
      { key: 'trading_name', label: 'Trading name', format: 'text', value: HARBOUR.name },
      { key: 'legal_name', label: 'Legal name', format: 'text', value: 'Harbour Physio Pty Ltd' },
      { key: 'abn', label: 'ABN', format: 'abn', value: null },
      { key: 'industry', label: 'Industry', format: 'text', value: 'Physiotherapy' },
      { key: 'website', label: 'Website', format: 'url', value: 'https://harbour.example.com' },
      {
        key: 'billing_email',
        label: 'Billing email',
        format: 'email',
        value: 'accounts@example.com',
        history: [
          {
            from: 'admin@example.com',
            to: 'accounts@example.com',
            by: NATHAN.name,
            byKind: 'person',
            at: AT,
          },
        ],
      },
      { key: 'client_type', label: 'Type', format: 'text', value: 'Retainer' },
      { key: 'package', label: 'Package', format: 'text', value: 'Grow' },
      { key: 'client_since', label: 'Client since', format: 'date', value: '2025-03-01' },
      { key: 'owner', label: 'Owner', format: 'person', value: MIA.personId, history: [] },
      { key: 'lifecycle', label: 'Lifecycle', format: 'text', value: 'Active', history: [] },
      { key: 'monthly_value', label: 'Monthly value', format: 'money', value: 1500 },
    ],
  },
  contacts: CONTACTS,
  services: [SEO],
  tags: [ALLIED_HEALTH],
  brandVoiceRecordId: null,
};

const said = (main: string | readonly string[], note = '') => ({ main, followup: '', note });

/** The public name, what the client calls the people they serve, and a line about them. */
const HARBOUR_ANSWERS = {
  q_9b3091711feb: said('Harbour Physio'),
  q_218b8b512372: said('opt_8ae520644a07', 'Mostly locals and weekend athletes'),
};

const websiteQuestion = (source: string) =>
  WEBSITE_V1.questions.find((q) => q.sourceId === source)!;
const websiteAnswers = {
  [websiteQuestion('w-facts-days').code]: said(
    websiteQuestion('w-facts-days')
      .options.filter((o) => ['Monday', 'Tuesday'].includes(o.text))
      .map((o) => o.code),
  ),
  [websiteQuestion('w-facts-hours-mon').code]: said([
    'Opens: 8:30am\nCloses: 12pm',
    'Opens: 1pm\nCloses: 5pm',
  ]),
  [websiteQuestion('w-facts-hours-tue').code]: said(['Opens: 9am\nCloses: 4pm']),
  [websiteQuestion('w-link-logo').code]: said('https://harbour.sharepoint.com/website/logo'),
  [websiteQuestion('w-look-style').code]: said(websiteQuestion('w-look-style').options[0]!.code),
};
const codes = WEBSITE_V1.questions.map((q) => q.code);
const { required, remaining, ready, missingLinks } = websiteReadiness(WEBSITE_V1, websiteAnswers);

export const HARBOUR_WEBSITE: WebsiteQuestionnaireGetResult = {
  ok: true,
  questionnaire: {
    clientId: HARBOUR.clientId,
    form: 'website_onboarding',
    version: WEBSITE_V1.version,
    archived: false,
    recordId: 'r-harbour-website',
    answers: websiteAnswers,
    shows: codes.filter((code) => websiteQuestionShows(WEBSITE_V1, websiteAnswers, code)),
    followups: codes.filter((code) => followupShows(WEBSITE_V1, websiteAnswers, code)),
    progress: {
      ...websiteProgress(WEBSITE_V1, websiteAnswers),
      required,
      remaining,
      ready,
      missingLinks,
    },
    offers: websiteOffers(WEBSITE_V1, VOICE_V5, HARBOUR_ANSWERS, websiteAnswers, {}),
    submissions: [],
  },
};

const HARBOUR_VOICE: QuestionnaireGetResult = {
  ok: true,
  questionnaire: {
    clientId: HARBOUR.clientId,
    version: VOICE_V5.version,
    archived: false,
    recordId: 'r-harbour-voice',
    answers: HARBOUR_ANSWERS,
    shows: VOICE_V5.questions.map((question) => question.code),
    followups: [],
    progress: {
      ...voiceProgress(VOICE_V5, HARBOUR_ANSWERS),
      required: voiceReadiness(VOICE_V5, HARBOUR_ANSWERS).required,
      remaining: voiceReadiness(VOICE_V5, HARBOUR_ANSWERS).remaining,
      ready: false,
    },
    submissions: [
      {
        submissionId: 'sub-harbour-1',
        version: VOICE_V5.version,
        submittedBy: 'a-harbour-mia',
        submittedAt: '2026-11-28T02:00:00.000Z',
        copiedFrom: null,
        copiedAt: null,
      },
    ],
    earlier: [],
    unmapped: [],
    consentHistory: [],
    history: {
      q_9b3091711feb: [
        { from: null, to: said('Harbour Physio'), by: 'Mia Park', byKind: 'person', at: AT },
      ],
      q_218b8b512372: [
        {
          from: said('opt_4936d42029db', 'Mostly locals and weekend athletes'),
          to: said('opt_8ae520644a07', 'Mostly locals and weekend athletes'),
          by: 'Mia Park',
          byKind: 'person',
          at: '2026-11-27T05:00:00.000Z',
        },
        {
          from: said('opt_025c77cbfeba'),
          to: said('opt_4936d42029db', 'Mostly locals and weekend athletes'),
          by: 'Mia Park',
          byKind: 'person',
          at: '2026-11-26T05:00:00.000Z',
        },
        { from: null, to: said('opt_025c77cbfeba'), by: 'Mia Park', byKind: 'person', at: AT },
      ],
    },
  },
};

export const WRITING_EXAMPLE = {
  referenceId: 'example-a',
  originalName: 'Writing examples.pdf',
  type: 'application/pdf',
  byteCount: 2048,
  status: 'ready',
  uploadedBy: 'made-up-person',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  kind: 'writing',
  direction: 'keep',
  currentFit: 'current',
  likes: 'Direct language and a welcoming tone.',
  dislikes: 'Long introductions.',
  desiredChanges: 'Use shorter headings.',
} as const;

/** The client reads the harness answers, those of Clients ▸ Forms among them. */
export const CLIENT_READS: typeof FORM_READS & {
  readonly 'client.list': ClientListResult;
  readonly 'record.get': RecordGetResult;
  readonly 'onboarding.read': typeof ONBOARDING;
  readonly 'service.list': ServiceListResult;
  readonly 'client_tag.list': ClientTagListResult;
  readonly 'questionnaire.get': QuestionnaireGetResult;
  readonly 'reference.list': ReferenceListResult;
  readonly 'enquiry.list': EnquiryListResult;
  readonly 'voice_pack.get': VoicePackGetResult;
} = {
  // A team member's book: each client's industry and its open tasks beside its name.
  'client.list': {
    ok: true,
    clients: [
      { ...HARBOUR, industry: 'Physiotherapy', open: 3 },
      { ...MERIDIAN, industry: 'Dental', open: 2 },
    ],
  },
  'record.get': HARBOUR_RECORD,
  'onboarding.read': ONBOARDING,
  'service.list': { ok: true, services: [SEO, WEBSITES] },
  'client_tag.list': {
    ok: true,
    canManage: true,
    tags: [
      { ...ALLIED_HEALTH, revision: 1 },
      { ...RETAINER, revision: 1 },
    ],
  },
  'questionnaire.get': HARBOUR_VOICE,
  'voice_pack.get': HARBOUR_PACK,
  'reference.list': {
    ok: true,
    clientId: HARBOUR.clientId,
    uploads: 'open',
    references: [
      { ...WRITING_EXAMPLE, clientId: HARBOUR.clientId, digest: `sha256:${'a'.repeat(64)}` },
    ],
  },
  // None sent, so the card draws no section; `client-enquiries.test.tsx` draws them.
  'enquiry.list': { ok: true, clientId: HARBOUR.clientId, enquiries: [] },
  ...FORM_READS,
};
