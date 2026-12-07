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

export interface ClientRecordView {
  readonly recordId: string;
  readonly name: string;
  /** What `record.update` sends back as `expectedRevision`. */
  readonly revision: number;
  /** An archived client's record reads and does not change. */
  readonly archived: boolean;
  readonly fields: readonly RecordFieldView[];
}

export interface RecordGetResult {
  readonly ok: true;
  readonly record: ClientRecordView;
}
