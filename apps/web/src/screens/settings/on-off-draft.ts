// SPDX-License-Identifier: AGPL-3.0-only
//
// An on/off row's control: what `settings.read` answered until a person
// changes it, then their change until a read shows the save written, the
// priority row's draft rule (`priority-stages-row.tsx`). A change belongs to
// the business and person it was made for, so another owner starts from what
// their own read answered.

import { useState } from 'react';
import type { Which } from './confirmed.ts';
import type { SettingsModel } from './settings-model.ts';

interface Proposed {
  readonly owner: string;
  readonly since: number | undefined;
  readonly on: boolean;
  readonly base: number | undefined;
}

export function useOnOffDraft(
  model: SettingsModel,
  which: Which,
): {
  readonly on: boolean;
  readonly base: number | undefined;
  readonly set: (on: boolean) => void;
} {
  const row = model.rowFor(which);
  const held = row?.value === true;
  const owner = model.ownerKey;
  const wrote = model.wrote(which);
  const shown = wrote !== undefined && row?.revision !== undefined && row.revision >= wrote;
  const [proposed, setProposed] = useState<Proposed | null>(null);
  const kept =
    proposed !== null && proposed.owner === owner && (proposed.since === wrote || !shown);
  if (proposed !== null && !kept) setProposed(null);
  const on = kept ? proposed.on : held;
  const base = kept ? (proposed.since === wrote ? proposed.base : wrote) : row?.revision;
  const set = (next: boolean): void => {
    setProposed({ owner, since: wrote, on: next, base });
  };
  return { on, base, set };
}
