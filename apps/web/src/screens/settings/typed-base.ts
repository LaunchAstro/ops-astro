// SPDX-License-Identifier: AGPL-3.0-only
//
// The revision a number or window row's save is written against: the one the
// row had when the person began typing, held from the first keystroke, as the
// on/off and priority rows hold theirs (`on-off-draft.ts`). A reread in
// between, a live one included, never lends the typed value a newer revision,
// so a colleague's save made meanwhile meets the save as a conflict, shown,
// and their value is kept until someone chooses to write over it. Once a read
// shows this person's own save, the next typing holds afresh.

import { useState } from 'react';
import type { Which } from './confirmed.ts';
import type { SettingsModel } from './settings-model.ts';

interface Held {
  readonly owner: string;
  readonly since: number | undefined;
  readonly base: number | undefined;
}

export function useTypedBase(
  model: SettingsModel,
  which: Which,
): { readonly base: number | undefined; readonly typed: () => void } {
  const row = model.rowFor(which);
  const owner = model.ownerKey;
  const wrote = model.wrote(which);
  const shown = wrote !== undefined && row?.revision !== undefined && row.revision >= wrote;
  const [held, setHeld] = useState<Held | null>(null);
  const kept = held !== null && held.owner === owner && (held.since === wrote || !shown);
  if (held !== null && !kept) setHeld(null);
  const base = kept ? (held.since === wrote ? held.base : wrote) : row?.revision;
  const typed = (): void => {
    if (!kept) setHeld({ owner, since: wrote, base });
  };
  return { base, typed };
}
