// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Three places in the CRM where typed words went when something around them
// changed (#3815): a contact somebody else saved, another tab looked at, and an
// offered answer taken over a note.

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import {
  EMPTY_LEAD_FACETS,
  LeadFilters,
} from '../../apps/web/src/screens/clients/lead-filters.tsx';
import { useNewLead } from '../../apps/web/src/screens/clients/NewLead.tsx';
import {
  ClientContacts,
  type ContactCard,
  type ContactSend,
} from '../../apps/web/src/screens/contacts/ClientContacts.tsx';
import { WebsiteQuestionCard } from '../../apps/web/src/screens/website-onboarding/question-card.tsx';
import type { VoiceAnswer } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import {
  card,
  CLIENT,
  CONTACTS,
  newOperationId,
  rowOf,
  RUTH,
  server,
} from './client-contacts-world.tsx';
import { json } from './mp-2-1-support.tsx';

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});
const valueOf = (selector: string) => view?.host.querySelector<HTMLInputElement>(selector)?.value;

const contacts = (send: ContactSend, cards: readonly ContactCard[]) => (
  <ClientContacts
    clientId={CLIENT}
    contacts={cards}
    archived={false}
    send={send}
    newOperationId={newOperationId}
    onChanged={() => null}
  />
);
const STALE = {
  refused: true,
  code: 'VERSION_STALE',
  names: ['expectedRevision'],
  fixes: ['Somebody else saved this contact first.'],
} as unknown as CallResult<unknown>;

describe('a contact being edited when somebody else saves it', () => {
  const EMAIL = `#contact-${RUTH}-email`;
  const [ruth, lee] = CONTACTS as readonly [ContactCard, ContactCard];
  const changed: ContactCard = { ...ruth, role: 'Finance lead', revision: 4 };

  it('keeps the edit, shows the contact as it now reads, and saves over it only when asked again', async () => {
    const { send, sent } = server([STALE]);
    view = await mount(contacts(send, [ruth, lee]));
    await view.click(`[data-contact-chip="${RUTH}"]`);
    await view.click('[data-contact-edit]');
    await view.type(EMAIL, 'ruth.new@example.test');
    await view.render(contacts(send, [changed, lee]));
    expect(valueOf(EMAIL)).toBe('ruth.new@example.test');
    expect(view.find('[data-contact-changed]')?.textContent).toContain('Finance lead');

    await view.click('[data-contact-done]');
    expect(view.text()).toContain('Somebody else saved this contact first.');
    expect(valueOf(EMAIL)).toBe('ruth.new@example.test');
    await view.click('[data-contact-done]');
    // Only the line typed is sent, each time: the colleague's role is left as it is.
    const fields = { email: 'ruth.new@example.test' };
    expect(sent).toMatchObject([
      { body: { fields }, expectedRevision: 3 },
      { body: { fields }, expectedRevision: 4 },
    ]);
    expect(sent.map((one) => one.body['fields'])).toStrictEqual([fields, fields]);
    expect(valueOf(EMAIL)).toBeUndefined();
  });

  it('stays open when new contacts move it out of the first three', async () => {
    const { send } = server();
    view = await mount(contacts(send, [ruth, lee]));
    await view.click(`[data-contact-chip="${RUTH}"]`);
    await view.click('[data-contact-edit]');
    await view.type(EMAIL, 'ruth.new@example.test');
    const added = ['b1', 'b2', 'b3'].map((end) =>
      card(`00000000-0000-4000-8000-0000000000${end}`, `New ${end}`),
    );
    await view.render(contacts(send, [...added, ruth, lee]));
    expect(view.host.querySelector(rowOf(RUTH))).not.toBeNull();
    expect(valueOf(EMAIL)).toBe('ruth.new@example.test');
  });
});

const NAME = '[aria-label="New lead\'s name"]';
const SUBMIT = '.leads__new button[type="submit"]';

/** A client whose first create is sent and its answer lost; `sent` is what each one asked. */
function losesTheFirstAnswer() {
  const sent: Record<string, unknown>[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (sent.length === 1) throw new TypeError('answer lost');
      return await Promise.resolve(json({ recordId: 'new-lead', revision: 1 }));
    },
  });
  return { client, sent };
}

/** The page's title row, outside the screen, and a person's hands on what is drawn in it. */
function titleRow() {
  const toolbar = document.createElement('div');
  document.body.append(toolbar);
  const input = () => toolbar.querySelector<HTMLInputElement>(NAME);
  const press = async (selector: string) =>
    await act(async () => {
      toolbar.querySelector<HTMLElement>(selector)?.click();
      await Promise.resolve();
    });
  const type = async (text: string) =>
    await act(() => {
      const box = input();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, text);
      box?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  return { toolbar, press, type, name: () => input()?.value, end: () => toolbar.remove() };
}

/** The Leads filter row, drawing New lead in the page's title row while its tab shows. */
async function leads() {
  const { client, sent } = losesTheFirstAnswer();
  const onCreated = vi.fn();
  const title = titleRow();
  const Row = ({ showing }: { readonly showing: boolean }) => (
    <LeadFilters
      rows={[]}
      value={EMPTY_LEAD_FACETS}
      change={() => {}}
      filtered={false}
      lead={useNewLead(client)}
      onCreated={onCreated}
      toolbar={showing ? title.toolbar : null}
      inline={false}
    />
  );
  const mounted = await mount(<Row showing />);
  view = mounted;
  const elsewhereAndBack = async () => {
    await mounted.render(<Row showing={false} />);
    expect(title.name()).toBeUndefined();
    await mounted.render(<Row showing />);
  };
  await title.press('.leads__action > button');
  return { ...title, sent, onCreated, elsewhereAndBack };
}

describe('a new lead being typed when another tab is opened', () => {
  it('is still there on coming back', async () => {
    const at = await leads();
    await at.type('Harbour Clinic');
    await at.elsewhereAndBack();
    expect(at.name()).toBe('Harbour Clinic');
    at.end();
  });

  it('a create that never answered is sent again as the same one', async () => {
    const at = await leads();
    await at.type('Harbour Clinic');
    await at.press(SUBMIT);
    await at.elsewhereAndBack();
    await at.press(SUBMIT);
    expect(at.sent).toHaveLength(2);
    expect(at.sent[1]).toStrictEqual(at.sent[0]);
    expect(at.onCreated).toHaveBeenCalledExactlyOnceWith('new-lead');
    at.end();
  });
});

const said = (main: string, followup: string, note: string): VoiceAnswer => ({
  main,
  followup,
  note,
});

describe('an offered website answer', () => {
  const question = WEBSITE_V1.questions.find((each) => each.sourceId === 'w-facts-phone')!;

  it.each([
    {
      name: 'fills the answer and leaves the note and follow-up typed',
      typed: said('', 'After hours too', 'Ask for Jo'),
      taken: said('07 5555 0101', 'After hours too', 'Ask for Jo'),
    },
    {
      name: 'comes whole where nothing was typed',
      typed: said('', '', ''),
      taken: said('07 5555 0101', 'From the offer', 'Offered note'),
    },
  ])('Use this $name', async ({ typed, taken }) => {
    const changes: unknown[] = [];
    view = await mount(
      <WebsiteQuestionCard
        definition={WEBSITE_V1}
        question={question}
        answers={{ [question.code]: typed }}
        offer={{
          code: question.code,
          value: said('07 5555 0101', 'From the offer', 'Offered note'),
          text: '07 5555 0101',
          from: ['brand_voice'],
        }}
        disabled={false}
        failure={undefined}
        onRetry={() => {}}
        onChange={(answer) => changes.push(answer)}
      />,
    );
    await view.click('[data-website-offer] button');
    expect(changes).toStrictEqual([taken]);
  });
});
