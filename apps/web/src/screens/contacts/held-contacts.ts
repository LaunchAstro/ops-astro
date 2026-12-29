// SPDX-License-Identifier: AGPL-3.0-only
//
// What a person has open and typed in one client's contacts, and their write. The client record
// holds it above its read (#4197): a read again that fails takes the cards away, and a good one
// draws them from here, with the words, the revision opened on and the unanswered ids as they
// were. It is state and not a copy, so a save that lands after the cards were drawn again still
// closes its own boxes.

import { useCallback, useEffect, useState } from 'react';
import type { ContactCard, Draft } from './contact-boxes.tsx';
import { useContactWrite, type ContactSend, type ContactWrite } from './contact-write.ts';

export interface HeldEdit {
  /** The contact as its boxes opened on it: what the changed lines are measured from. */
  readonly opened: ContactCard;
  readonly draft: Draft;
  /** The revision Done saves against: the one opened on, until the server calls it stale. */
  readonly against: number;
  readonly stale: boolean;
}

interface HeldContacts {
  /** The chip chosen, a contact's id or the login holder's. */
  readonly selected: string | null;
  readonly expanded: boolean;
  /** Add contact's words, or null while its boxes are closed. */
  readonly added: Draft | null;
  readonly edit: HeldEdit | null;
}

const NOTHING: HeldContacts = { selected: null, expanded: false, added: null, edit: null };

export interface ContactsHold {
  readonly held: HeldContacts;
  readonly change: (next: (held: HeldContacts) => Partial<HeldContacts>) => void;
  readonly write: ContactWrite;
}

export function useContactsHold(send: ContactSend, newOperationId: () => string): ContactsHold {
  const write = useContactWrite(send, newOperationId);
  const [held, setHeld] = useState(NOTHING);
  const change = useCallback<ContactsHold['change']>((next) => {
    setHeld((before) => ({ ...before, ...next(before) }));
  }, []);
  return { held, change, write };
}

/** Change the edit of this contact alone: an answer that comes after another was opened is not its. */
export function changeEdit(
  hold: ContactsHold,
  personId: string,
  next: (edit: HeldEdit) => HeldEdit | null,
): void {
  hold.change(({ edit }) =>
    edit === null || edit.opened.personId !== personId ? {} : { edit: next(edit) },
  );
}

/** Archiving the client closes every box for good, and an unlinked contact takes its own with it. */
export function useWithdrawn(
  { held, change }: ContactsHold,
  contacts: readonly ContactCard[],
  archived: boolean,
): void {
  const editing = held.edit?.opened.personId;
  const unlinked = editing !== undefined && !contacts.some((card) => card.personId === editing);
  const closed = archived && (editing !== undefined || held.added !== null);
  useEffect(() => {
    if (closed) change(() => ({ edit: null, added: null }));
    else if (unlinked) change(() => ({ edit: null }));
  }, [closed, unlinked, change]);
}
