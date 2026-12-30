// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A client's enquiries on its card (#3342): each message as plain text, whatever a stranger typed;
// a match marked as unchecked; a guarded answer named and never shown; and a client with none
// draws no section.

import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { EnquiryView } from '../../packages/core-wire/src/index.ts';
import { settle } from '../surfaces/mount.tsx';
import { HARBOUR } from '../visual/made-up-access.ts';
import { CLIENT_BOARD } from '../visual/made-up-client-board.ts';
import { CLIENT_READS } from '../visual/made-up-client-record.ts';
import { json, open, silent } from './mp-2-1-support.tsx';

const ONE: EnquiryView = {
  id: '00000000-0000-4000-8000-0000000000e1',
  receivedAt: '2026-12-28T01:00:00Z',
  matchedBy: 'new',
  name: 'Mae Made-Up',
  email: 'mae@example.invalid',
  phone: 'Call after 5',
  businessName: 'Made Up Co',
  interest: 'Web design',
  howHeard: 'Google ad',
  message: 'Line one.\n<img src=x onerror=alert(1)>',
  page: '/contact',
  source: 'google-ads',
  attribution: { utmCampaign: 'made-up-campaign', utmTerm: '' },
  answers: [{ question: 'How many people work in the business?', answer: '5 to 19' }],
  withheld: ['Yearly turnover'],
};

async function card(enquiries: readonly EnquiryView[]) {
  const { view } = await open('/clients/', {
    fetch: (url) => {
      const path = String(url);
      if (path.endsWith('/client/board')) return Promise.resolve(json(CLIENT_BOARD));
      if (path.endsWith('/record/get')) return Promise.resolve(json(CLIENT_READS['record.get']));
      if (path.endsWith('/enquiry/list')) {
        return Promise.resolve(json({ ok: true, clientId: HARBOUR.clientId, enquiries }));
      }
      return silent(url);
    },
  });
  await act(vi.dynamicImportSettled);
  await settle();
  await view.click('tbody tr:first-child td[data-key="tags"]');
  await act(vi.dynamicImportSettled);
  await settle();
  return view;
}

it('shows each message as text, its source, and which answer is kept back', async () => {
  const other: EnquiryView = {
    ...ONE,
    id: '00000000-0000-4000-8000-0000000000e2',
    matchedBy: 'name',
  };
  const view = await card([other, ONE]);
  const rows = view.all('[data-enquiry]');
  expect(rows).toHaveLength(2);
  expect(view.all('[data-enquiry] img')).toHaveLength(0);
  const [first, second] = rows.map((row) => row.textContent);
  expect(first).toContain('by the business name alone, which was typed and not checked');
  expect(second).toContain(
    'This lead was made from it. Its email address was typed and not checked.',
  );
  for (const shown of [ONE.message, 'Google Ads', 'Call after 5', 'made-up-campaign', '5 to 19']) {
    expect(second, shown).toContain(shown);
  }
  expect(second).toContain('Yearly turnoverAnswered. Only billing managers see it.');
  expect(second).not.toContain('Search term');
});

it('draws every line of two questions with the same words, and of one worded as a label', async () => {
  const faults = vi.spyOn(console, 'error').mockImplementation(() => {});
  const answers = [
    { question: 'Name', answer: 'Made Up Trading' },
    { question: 'Anything else?', answer: 'First' },
    { question: 'Anything else?', answer: 'Second' },
  ];
  const view = await card([{ ...ONE, answers, withheld: ['Anything else?'] }]);
  const drawn = view.all('[data-enquiry] dl > div').map((line) => line.textContent);
  for (const { question, answer } of answers) expect(drawn).toContain(`${question}${answer}`);
  expect(drawn).toContain(`Name${ONE.name}`);
  expect(faults.mock.calls.filter(([said]) => String(said).includes('same key'))).toEqual([]);
  faults.mockRestore();
});

it('says of one put there by its phone that nobody checked the number', async () => {
  const view = await card([{ ...ONE, matchedBy: 'phone' }]);
  expect(view.find('[data-enquiry]')?.textContent).toContain(
    'Put here by its phone number, which was typed and not checked.',
  );
});

it('draws no section for a client with none', async () => {
  const view = await card([]);
  expect(view.find('section[aria-label="Enquiries"]')).toBeNull();
});
