// SPDX-License-Identifier: AGPL-3.0-only
//
// What a person has typed or sent on a client's card, held above the record's read, so a read
// again that fails loses none of it (#3780, #4197). The record is keyed by client and grant, so a
// change of either starts empty.

import { useRef } from 'react';
import type { OperationsClient } from '../../operations/client.ts';
import type { Unanswered } from '../contacts/contact-write.ts';
import { useContactsHold, type ContactsHold } from '../contacts/held-contacts.ts';
import { useLoginIds, type LoginIds } from './client-login-acts.ts';
import { useFactHold, type FactHold } from './edit-facts.tsx';

export interface CardHolds {
  readonly loginIds: LoginIds;
  readonly factHold: FactHold;
  readonly contactsHold: ContactsHold;
  /** The tag changes still unanswered; the tags' box closes with the pencil, and they go with it. */
  readonly tagIds: Unanswered;
}

export function useCardHolds(client: OperationsClient): CardHolds {
  return {
    loginIds: useLoginIds(),
    factHold: useFactHold(),
    contactsHold: useContactsHold(
      async (name, body, options) => await client.mutate(name, body, options),
      () => client.newOperationId(),
    ),
    tagIds: useRef(new Map()),
  };
}
