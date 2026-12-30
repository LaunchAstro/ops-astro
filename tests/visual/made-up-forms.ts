// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up forms for the width-and-theme harness (#4206) and the page's own tests: one
// published with a change waiting, and one still a draft that lacks its notice. Typed against
// the wire contract, like made-up-api.ts, and test side only. Every name is made up.

import type {
  FormContent,
  FormGetResult,
  FormListResult,
  FormView,
} from '../../packages/core-wire/src/index.ts';

const CONTENT: FormContent = {
  extras: { phone: 'optional', business: 'off', interest: 'off' },
  questions: [
    {
      key: 'q_team',
      label: 'How many people work there?',
      kind: 'choice',
      required: true,
      private: true,
      choices: ['1 to 4', '5 to 19'],
    },
  ],
  notice: {
    collector: 'Made Up Studio collects your details.',
    purpose: 'To answer your message.',
    sharedWith: 'Nobody else sees them.',
    overseas: 'They stay in Australia.',
    access: 'Write to us to see or correct them.',
    policyUrl: 'https://studio.example/privacy',
  },
  websites: ['https://studio.example', 'https://www.studio.example'],
  contact: 'hello@example.com',
  thanks: 'Thank you. We answer within a day.',
};

export const MADE_UP_FORM: FormView = {
  id: '6a0c1f5e-3b1d-4d38-9a53-0d8f0b3f4a11',
  key: 'embed-contact-us-1a2b3c4d',
  name: 'Contact us',
  state: 'published',
  revision: 3,
  unpublished: true,
  websites: CONTENT.websites,
  lastEnquiryAt: '2026-12-20T02:15:00.000Z',
  draft: { ...CONTENT, thanks: 'Thank you.' },
  missing: [],
  versions: [
    {
      id: '6a0c1f5e-3b1d-4d38-9a53-0d8f0b3f4a12',
      number: 1,
      name: 'Contact us',
      publishedAt: '2026-12-18T02:15:00.000Z',
      content: CONTENT,
    },
  ],
};

const { draft: _draft, missing: _missing, versions: _versions, ...SUMMARY } = MADE_UP_FORM;

export const FORM_READS: {
  readonly 'form.list': FormListResult;
  readonly 'form.get': FormGetResult;
} = {
  'form.list': {
    ok: true,
    forms: [
      SUMMARY,
      {
        ...SUMMARY,
        id: '6a0c1f5e-3b1d-4d38-9a53-0d8f0b3f4a13',
        key: 'embed-book-a-visit-5e6f7a8b',
        name: 'Book a visit',
        state: 'draft',
        revision: 1,
        websites: [],
        lastEnquiryAt: null,
      },
    ],
  },
  'form.get': { ok: true, form: MADE_UP_FORM },
};
