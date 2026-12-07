// SPDX-License-Identifier: AGPL-3.0-only
//
// `record.get`'s answer (#2642): one client's record in its type's layout, as
// it crosses the wire. Each field carries its label and format, so the screen
// draws whatever fields the business's client type has, not a fixed list
// (RC-1). Types only.

/** How a field is drawn and edited. */
export type RecordFieldFormat =
  | 'text'
  | 'long_text'
  | 'abn'
  | 'email'
  | 'url'
  | 'phone'
  | 'date'
  | 'money'
  | 'person'
  | 'number'
  | 'flag';

/** One earlier change of a field, newest first: from, to, by whom (null for an agent) and when. */
export interface RecordFieldChangeView {
  readonly from: unknown;
  readonly to: unknown;
  readonly by: string | null;
  readonly byKind: string;
  readonly at: string;
}

export interface RecordFieldView {
  readonly key: string;
  readonly label: string;
  readonly format: RecordFieldFormat;
  /** Null when the field is not set. */
  readonly value: unknown;
  /** Present on a field whose history the record shows. */
  readonly history?: readonly RecordFieldChangeView[];
}

/** An outside system's id for the client (#2643), saved unverified until that system can check it. */
export interface RecordExternalIdView {
  readonly system: 'xero';
  readonly sourceId: string;
  readonly verified: boolean;
  readonly setAt: string;
}

export interface ClientRecordView {
  readonly recordId: string;
  readonly name: string;
  /** What `record.update` sends back as `expectedRevision`. */
  readonly revision: number;
  /** An archived client's record reads and does not change. */
  readonly archived: boolean;
  readonly fields: readonly RecordFieldView[];
  readonly externalIds: readonly RecordExternalIdView[];
}

/**
 * #2644: one live contact of the client, the main one first: their card's
 * lines in the person type's order, and the revision `record.update` of the
 * person sends back as `expectedRevision`.
 */
export interface RecordContactView {
  readonly personId: string;
  readonly name: string;
  readonly role: string | null;
  readonly isMain: boolean;
  readonly email: string | null;
  readonly phone: string | null;
  readonly lines: readonly {
    readonly key: string;
    readonly label: string;
    readonly value: string | null;
  }[];
  readonly revision: number;
  readonly startedAt: string;
}

/** #2646: one service the client takes, by name. */
export interface RecordServiceView {
  readonly recordId: string;
  readonly name: string;
}

/** #2703: `service.list`'s answer, the business's live services by name. */
export interface ServiceListResult {
  readonly ok: true;
  readonly services: readonly RecordServiceView[];
}

export interface RecordGetResult {
  readonly ok: true;
  readonly record: ClientRecordView;
  readonly contacts: readonly RecordContactView[];
  readonly services: readonly RecordServiceView[];
}
