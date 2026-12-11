// SPDX-License-Identifier: AGPL-3.0-only
import { canonicaliseRichText } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';
import type { FieldValues } from './requests.ts';

/** An omitted description and the raw agent brief remain byte-for-byte unchanged. */
export function taskDescription(
  fields: FieldValues,
): { readonly fields: FieldValues; readonly normalised: boolean } | CommandRefusal {
  const value = fields['description'];
  if (typeof value !== 'string') return { fields, normalised: false };
  const checked = canonicaliseRichText(value, 'description');
  return checked.ok
    ? {
        fields: { ...fields, description: checked.markdown },
        normalised: checked.markdown !== value,
      }
    : refuseCommand('FIELD_VALUE_INVALID', ['description'], [checked.reason]);
}
