// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// The client card in the side panel, in the Hub mockup's shape (DOCK.md
// section 3): the identity row, the website chip, three route cards with
// Portal and Docs drawn but not pressable, Next up from the client's open task
// due soonest, and Engagement, Industry, Client since and the tags. Package and
// the services are not drawn, and a save never sends them. More details holds
// every other fact, and the Xero contact id for a reader holding
// billing:manage. Every fact is edited in place with the pencil, one version
// per save, and a stale save is refused in a clear sentence. Industry offers
// the industries the book already has. Every name is made up.

import { afterEach, describe, expect, it } from 'vitest';
import { LEAD_SOURCES } from '../../packages/core-wire/src/index.ts';
import { settle, type Mounted } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import {
  CLIENT,
  MERIDIAN,
  XERO_ID,
  openCard,
  recordAt,
  standIn,
  updatesOf,
} from './client-card-world.tsx';

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

const textOf = (page: Mounted, selector: string): string | undefined =>
  page.find(`${selector}`)?.textContent?.replaceAll(/\s+/gu, ' ').trim();

const EDIT = `[aria-label="Edit ${CLIENT.name}'s facts"]`;
const MORE = '.clcard__more > button';

describe('the client card on the Clients panel', () => {
  it('shows the identity row, the website chip, three route cards, Next up and the facts', async () => {
    const page = await openCard(standIn({ record: () => recordAt(3, MERIDIAN) }), live);
    expect(textOf(page, '.clcard__av')).toBe('MD');
    expect(textOf(page, '.clcard__nm')).toBe(CLIENT.name);
    expect(textOf(page, '.clcard__ind')).toBe('Dental');
    const site = page.find('[data-field="website"] a');
    expect(site?.getAttribute('href')).toBe(MERIDIAN.website);
    expect(site?.getAttribute('target')).toBe('_blank');
    expect(site?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(textOf(page, '.clcard__site')).toBe('meridiandental.example.com.au');
    const routes = page.all('.clcard__go > .clcard__route');
    expect(routes.map((route) => route.querySelector('.clcard__rl')?.textContent)).toEqual([
      'Portal',
      'Tasks',
      'Docs',
    ]);
    const [portal, tasks, docs] = routes;
    expect(portal?.matches('button:disabled')).toBe(true);
    expect(portal?.getAttribute('title')).toBe('Coming with the full client view');
    expect(docs?.matches('a')).toBe(true);
    expect(docs?.getAttribute('href')).toBe(`/docs/?client=${CLIENT.clientId}`);
    expect((docs as HTMLElement | undefined)?.dataset['dockOpen']).toBe('docs');
    expect((docs as HTMLElement | undefined)?.dataset['dockPlace']).toBe(
      `/docs/?client=${CLIENT.clientId}`,
    );
    expect((tasks as HTMLElement | undefined)?.dataset['dockOpen']).toBe('todos');
    expect(textOf(page, '[data-open-count]')).toBe('3');
    expect(textOf(page, '.clcard__nextv')).toBe('Fix the booking form — Tue 15 Dec');
    expect(page.find('[data-next-up] a')?.getAttribute('href')).toContain('T-9');
    expect(textOf(page, '[data-field="client_type"] .clcard__fk')).toBe('Engagement');
    expect(textOf(page, '[data-field="client_type"] .clcard__fv')).toBe('Retainer');
    expect(textOf(page, '[data-field="industry"] .clcard__fv')).toBe('Dental');
    expect(textOf(page, '[data-field="client_since"] .clcard__fv')).toBe('March 2025');
    expect(textOf(page, '[data-field="tags"] .clcard__fv')).toBe('none tagged');
    expect(page.find('[data-field="package"]')).toBeNull();
    expect(page.find('[data-field="services"]')).toBeNull();
    expect(page.find('[data-client-services]')).toBeNull();
    expect(page.all('.clcard__pair')).toHaveLength(2);
  });

  it('a reader refused the client’s tasks sees no open count and no Next up, never a made-up zero', async () => {
    const page = await openCard(
      standIn({ record: () => recordAt(3, MERIDIAN), todos: null }),
      live,
    );
    expect(page.find('[data-open-count]')).toBeNull();
    expect(page.find('[data-next-up]')).toBeNull();
    expect(page.find('.clcard__go a.clcard__route')).not.toBeNull();
  });

  it('the activity kind bar shows disabled with its tooltip, and nothing in it can be pressed', async () => {
    const page = await openCard(standIn({ record: () => recordAt(3, MERIDIAN) }), live);
    const kinds = page.all('[data-activity-kinds] button');
    expect(kinds.map((kind) => kind.textContent)).toEqual(['Email', 'Call', 'Meeting', 'SMS']);
    for (const kind of kinds) {
      expect(kind.matches(':disabled')).toBe(true);
      expect(kind.getAttribute('title')).toBe('Coming with the activity log');
    }
    expect(
      page.all(
        '[data-activity-kinds] a, [data-activity-kinds] input, [data-activity-kinds] [tabindex]',
      ),
    ).toEqual([]);
  });

  it('the activity kind bar sits below the facts, and the contacts below it', async () => {
    const page = await openCard(standIn({ record: () => recordAt(3, MERIDIAN) }), live);
    const facts = page.find('[data-client-facts]');
    const kinds = page.find('[data-activity-kinds]');
    const contacts = page.find('[data-client-contacts]');
    expect(facts?.compareDocumentPosition(kinds as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(kinds?.compareDocumentPosition(contacts as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(page.text()).not.toContain('No contacts yet');
    expect(textOf(page, '[data-client-contacts] [data-contact-add]')).toBe('+ Add contact');
  });

  it('the client’s tags read as a fact, and become the tag box while the pencil is on', async () => {
    const tags = [{ recordId: '7a3c1f0e-0000-4000-8000-0000000000a1', name: 'Dental' }];
    const page = await openCard(
      standIn({ record: () => recordAt(3, { ...MERIDIAN, tags }) }),
      live,
    );
    expect(page.find('[data-client-facts] [data-client-tags]')).not.toBeNull();
    expect(textOf(page, '[data-client-tags] .chip--tag')).toContain('Dental');
    expect(page.find('#client-tag-input')).toBeNull();
    await page.click(EDIT);
    expect(page.find('[data-client-facts] #client-tag-input')).not.toBeNull();
  });

  it('More details shows the remaining facts; the Xero id shows only to billing:manage', async () => {
    const values = { ...MERIDIAN, xero: true, referral_partner: 'Northside GP' };
    const plain = await openCard(standIn({ record: () => recordAt(3, values) }), live);
    expect(plain.find('[data-more-details]')).toBeNull();
    await plain.click(MORE);
    const keys = plain
      .all('[data-more-details] [data-field]')
      .map((row) => (row as HTMLElement).dataset['field']);
    expect(keys).toEqual([
      'trading_name',
      'legal_name',
      'abn',
      'address',
      'phone',
      'billing_email',
      'onboarded',
      'owner',
      'tier',
      'lifecycle',
      'source',
      'referral_partner',
    ]);
    expect(textOf(plain, '[data-field="abn"] dd')).toBe('12 100 000 691');
    expect(plain.text()).not.toContain(XERO_ID);
    const billing = await openCard(
      standIn({ record: () => recordAt(3, values), keys: ['record:read', 'billing:manage'] }),
      live,
    );
    await billing.click(MORE);
    expect(textOf(billing, '[data-field="xero_contact_id"] dd')).toContain(XERO_ID);
    await billing.click(EDIT);
    expect(billing.find('[data-field="xero_contact_id"] input')).toBeNull();
  });

  it('each fact saves in place: the changed lines as one record.update at the revision read', async () => {
    let revision = 3;
    const stand = standIn({
      record: () =>
        recordAt(revision, revision === 3 ? MERIDIAN : { ...MERIDIAN, industry: 'Physiotherapy' }),
      onUpdate: () => {
        revision = 4;
        return json({ ok: true, recordId: CLIENT.clientId, revision: 4 });
      },
    });
    const page = await openCard(stand, live);
    await page.click(EDIT);
    expect(page.find('form[data-client-edit]')).not.toBeNull();
    // No box for Package or the monthly value: the save cannot send them.
    expect(page.find('#client-field-package')).toBeNull();
    expect(page.find('#client-field-monthly_value')).toBeNull();
    await page.type('#client-field-industry', 'Physiotherapy');
    await page.click(MORE);
    await page.type('#client-field-abn', '');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    expect(updatesOf(stand).map((each) => each.body)).toEqual([
      expect.objectContaining({
        recordId: CLIENT.clientId,
        expectedRevision: 3,
        fields: { industry: 'Physiotherapy', abn: null },
      }),
    ]);
    expect(page.find('[data-client-edit]')).toBeNull();
    expect(textOf(page, '[data-field="industry"] .clcard__fv')).toBe('Physiotherapy');
  });

  it('the Source box offers the names a website’s enquiry gets, and only it does', async () => {
    const page = await openCard(standIn({ record: () => recordAt(3, MERIDIAN) }), live);
    await page.click(EDIT);
    await page.click(MORE);
    const list = page.find('#client-field-source')?.getAttribute('list') ?? '';
    const offered = page.all(`[id="${list}"] option`);
    expect(offered.map((one) => one.getAttribute('value'))).toEqual([...LEAD_SOURCES]);
    expect(LEAD_SOURCES).toContain('Google Ads');
    expect(page.find('#client-field-abn')?.hasAttribute('list')).toBe(false);
  });

  it('every box says what goes in it, and Engagement offers the engagements', async () => {
    const page = await openCard(standIn({ record: () => recordAt(3, MERIDIAN) }), live);
    await page.click(EDIT);
    const hint = (key: string) =>
      page.find(`#client-field-${key}`)?.getAttribute('placeholder') ?? null;
    expect(hint('industry')).toBe('Industry (e.g. Fitness)');
    expect(hint('website')).toBe('Website address (e.g. example.com.au)');
    await page.click(MORE);
    expect(hint('abn')).toBe('ABN (11 digits)');
    const offered = page
      .all('#client-field-client_type option')
      .map((option) => (option as HTMLOptionElement).value);
    expect(offered).toEqual(['', 'Retainer', 'Hosting & maintenance', 'Ad hoc']);
    expect((page.find('#client-field-client_type') as HTMLSelectElement | null)?.value).toBe(
      'Retainer',
    );
  });

  it('a stored engagement outside the list stays offered, so the pencil never changes it', async () => {
    const stand = standIn({ record: () => recordAt(3, { ...MERIDIAN, client_type: 'Project' }) });
    const page = await openCard(stand, live);
    await page.click(EDIT);
    expect((page.find('#client-field-client_type') as HTMLSelectElement | null)?.value).toBe(
      'Project',
    );
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    expect(updatesOf(stand)).toEqual([]);
  });

  it('a stale save is refused with a clear message, nothing is written and the boxes stay', async () => {
    const stand = standIn({
      record: () => recordAt(3, MERIDIAN),
      onUpdate: () =>
        json(
          {
            refused: true,
            code: 'VERSION_STALE',
            names: ['revision=4'],
            fixes: [
              'Someone saved this record since you opened it. Read it again, then make your change.',
            ],
          },
          409,
        ),
    });
    const page = await openCard(stand, live);
    await page.click(EDIT);
    await page.choose('#client-field-client_type', 'Ad hoc');
    await page.click('[data-client-edit] button[type="submit"]');
    await settle();
    expect(page.find('[role="alert"]')?.textContent).toContain(
      'Someone saved this record since you opened it',
    );
    expect((page.find('#client-field-client_type') as HTMLSelectElement | null)?.value).toBe(
      'Ad hoc',
    );
  });

  it('industry offers the industries the book already has as it is typed', async () => {
    const page = await openCard(
      standIn({
        record: () => recordAt(3, MERIDIAN),
        book: [
          { name: 'Harbour Physio', industry: 'Physiotherapy' },
          { name: 'Northside Smiles', industry: 'dental' },
          { name: 'Bluewater Marine', industry: null },
        ],
      }),
      live,
    );
    await page.click(EDIT);
    const box = page.find('#client-field-industry');
    const list = box?.getAttribute('list') ?? '';
    expect(list).not.toBe('');
    const offered = page
      .all(`datalist[id="${list}"] option`)
      .map((option) => option.getAttribute('value'));
    expect(offered).toEqual(['Dental', 'Physiotherapy']);
  });

  it('an archived client reads and offers no pencil', async () => {
    const page = await openCard(
      standIn({ record: () => recordAt(3, { ...MERIDIAN, archived: true }) }),
      live,
    );
    expect(page.text()).toContain('This client is archived');
    expect(page.find(`${EDIT}`)).toBeNull();
  });
});
