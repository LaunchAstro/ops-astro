// SPDX-License-Identifier: AGPL-3.0-only

import type { PresetField } from '../../../core-records/src/index.ts';
import { isFieldMap } from '../commands/operands.ts';
import { COMMAND_SURFACE } from '../../../core-wire/src/index.ts';

/** The writes a preset field may name as its owning operations (#142). */
export const PRESET_OWNERS: ReadonlySet<string> = new Set(
  COMMAND_SURFACE.filter((row) => row.kind === 'write').map((row) => row.name),
);

/**
 * An array of field maps. That is all a read checks of a preset's fields: the
 * keys each one carries are the planner's to refuse, in its own words, so the
 * narrowing to `PresetField` is the wire's promise and not this check's. It is
 * made once, here, so `serve` hands the planner its own type without a cast.
 */
export function isFieldList(value: unknown): value is readonly PresetField[] {
  return Array.isArray(value) && value.every(isFieldMap);
}

/** The planner reads each preset field as an object; which keys it needs is its own question. */
export const PRESET_FIELDS_FIX = 'Send fields as an array of field objects, which may be empty.';
