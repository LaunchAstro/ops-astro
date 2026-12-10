// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up client, contacts and stand-in server the contacts screen's
// web tests share. No API and no data: every write is recorded and
// answered with what a case queues.

import {
  ClientContacts,
  type ContactCard,
  type ContactSend,
} from '../../apps/web/src/screens/contacts/ClientContacts.tsx';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';

export const CLIENT = '00000000-0000-4000-8000-0000000000c1';
export const RUTH = '00000000-0000-4000-8000-0000000000a1';
export const LEE = '00000000-0000-4000-8000-0000000000a2';

export const card = (
  personId: string,
  name: string,
  extra: Partial<ContactCard> = {},
): ContactCard => ({
  personId,
  name,
  role: null,
  isMain: false,
  email: null,
  phone: null,
  revision: 1,
  lines: [
    { key: 'job_title', label: 'Job title', value: null },
    { key: 'how_to_reach', label: 'How to reach them', value: null },
    { key: 'photo', label: 'Photo', value: null },
  ],
  ...extra,
});

export const CONTACTS: readonly ContactCard[] = [
  card(RUTH, 'Ruth Park', {
    role: 'Accounts',
    isMain: true,
    email: 'ruth@example.test',
    phone: '07 4771 1234',
    revision: 3,
    lines: [
      { key: 'job_title', label: 'Job title', value: 'Office manager' },
      { key: 'how_to_reach', label: 'How to reach them', value: 'Mornings' },
      { key: 'photo', label: 'Photo', value: null },
    ],
  }),
  card(LEE, 'Lee Wong', { role: 'Buyer' }),
];

export interface Sent {
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly operationId: string;
  readonly expectedRevision: number | undefined;
}

/** A server that records each write and answers with what the case queues, else applied. */
export function server(answers: CallResult<unknown>[] = []): { sent: Sent[]; send: ContactSend } {
  const sent: Sent[] = [];
  const send: ContactSend = async (name, body, options) => {
    sent.push({
      name,
      body,
      operationId: options.operationId,
      expectedRevision: options.expectedRevision,
    });
    return await Promise.resolve(answers.shift() ?? { ok: true, value: { recordId: null } });
  };
  return { sent, send };
}

let ids = 0;
export const newOperationId = (): string => `op-${String((ids += 1))}`;

const live: Mounted[] = [];

/** Unmounts every view a case showed; each file calls it after each case. */
export async function unmountAll(): Promise<void> {
  for (const view of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await view.unmount();
  }
}

export async function show(
  send: ContactSend,
  options: {
    readonly archived?: boolean;
    readonly changed?: () => void;
    readonly contacts?: readonly ContactCard[];
  } = {},
): Promise<Mounted> {
  const view = await mount(
    <ClientContacts
      clientId={CLIENT}
      contacts={options.contacts ?? CONTACTS}
      archived={options.archived ?? false}
      send={send}
      newOperationId={newOperationId}
      onChanged={options.changed ?? (() => null)}
    />,
  );
  live.push(view);
  return view;
}

export const rowOf = (personId: string): string => `[data-contact="${personId}"]`;

/** The first element matching, or null. */
export const pick = (view: Mounted, selector: string): Element | null =>
  view.host.querySelector(selector);

/** A server whose one answer waits until the case lets it go. */
export function heldServer(): { sent: Sent[]; send: ContactSend; answer: () => void } {
  const sent: Sent[] = [];
  let release: (() => void) | null = null;
  const send: ContactSend = async (name, body, options) => {
    sent.push({
      name,
      body,
      operationId: options.operationId,
      expectedRevision: options.expectedRevision,
    });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ok: true, value: { recordId: null } };
  };
  return { sent, send, answer: () => release?.() };
}

export const boxesLocked = (view: Mounted, scope: string): boolean[] =>
  view
    .all(`[id^="contact-${scope}-"]`)
    .filter((box) => box instanceof HTMLInputElement)
    .map((box) => (box as HTMLInputElement).disabled);
