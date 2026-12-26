// SPDX-License-Identifier: AGPL-3.0-only
export const REFERENCE_KINDS = ['writing', 'visual', 'brand_asset', 'other'] as const;
export const REFERENCE_DIRECTIONS = ['keep', 'partly', 'move_away', 'unsure'] as const;
export const REFERENCE_CURRENT_FITS = ['current', 'dated', 'moved_on', 'unsure'] as const;
export const MOST_REFERENCE_BYTES: number = 25 * 1024 * 1024;
export const MOST_REFERENCE_NOTE = 10_000;
/** `waiting` is whole and being checked; only `ready` is ever handed out (#4004). */
export const REFERENCE_STATES = ['pending', 'waiting', 'ready', 'refused', 'removing'] as const;
export type ReferenceState = (typeof REFERENCE_STATES)[number];
/** Why a checked file was refused, in the database's own words. */
export const REFERENCE_REFUSALS = ['virus', 'unreadable', 'mismatch', 'missing'] as const;
export type ReferenceRefusal = (typeof REFERENCE_REFUSALS)[number];

export interface ReferenceNotes {
  readonly kind: (typeof REFERENCE_KINDS)[number];
  readonly direction: (typeof REFERENCE_DIRECTIONS)[number];
  readonly currentFit: (typeof REFERENCE_CURRENT_FITS)[number];
  readonly likes: string;
  readonly dislikes: string;
  readonly desiredChanges: string;
}

export interface ReferenceSummary extends ReferenceNotes {
  readonly copiedFromVoice?: {
    readonly voiceReferenceId: string;
    readonly uploadedAt: string;
    readonly copiedAt: string;
  };
  readonly referenceId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
  readonly status: ReferenceState;
  /** Set exactly while the state is `refused`. */
  readonly refusal?: ReferenceRefusal;
  /** Since when the file is being checked; set exactly while the state is `waiting`. */
  readonly waitingSince?: string;
  readonly uploadedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReferenceDeclaration {
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
}

export type ReferenceField = keyof ReferenceNotes;
export interface ReferenceNote {
  readonly field: ReferenceField;
  readonly value: string;
}

const OPTIONS = {
  kind: REFERENCE_KINDS,
  direction: REFERENCE_DIRECTIONS,
  currentFit: REFERENCE_CURRENT_FITS,
  likes: undefined,
  dislikes: undefined,
  desiredChanges: undefined,
} as const;

export function referenceText(value: unknown, most: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= most &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    !value.includes('\0')
  );
}

export function referenceNote(field: unknown, value: unknown): ReferenceNote | undefined {
  if (
    typeof field !== 'string' ||
    !Object.hasOwn(OPTIONS, field) ||
    !referenceText(value, MOST_REFERENCE_NOTE)
  )
    return undefined;
  const key = field as ReferenceField;
  const options: readonly string[] | undefined = OPTIONS[key];
  return options === undefined || options.includes(value) ? { field: key, value } : undefined;
}
