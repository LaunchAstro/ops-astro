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

/** One client tag, by name. */
export interface RecordTagView {
  readonly recordId: string;
  readonly name: string;
}

/** `client_tag.list`'s answer, the business's client tags by name. */
export interface ClientTagListResult {
  readonly ok: true;
  readonly tags: readonly (RecordTagView & { readonly revision: number })[];
  readonly canManage: boolean;
}

export interface RecordGetResult {
  readonly ok: true;
  readonly record: ClientRecordView;
  readonly contacts: readonly RecordContactView[];
  readonly services: readonly RecordServiceView[];
  /** The client's tags, by name. */
  readonly tags: readonly RecordTagView[];
  /** #2715: the client's brand voice record, through its link; null before the first answer. */
  readonly brandVoiceRecordId: string | null;
  readonly referenceCount?: number;
}

/** #2715: one brand voice answer, in the voice app's shape. */
export interface VoiceAnswerView {
  readonly main: string | readonly string[];
  readonly followup: string;
  readonly note: string;
}

/** #2715: answered of total, per section and overall, as the voice app counts it. */
export interface VoiceProgressView {
  readonly sections: readonly {
    readonly section: string;
    readonly answered: number;
    readonly total: number;
  }[];
  readonly answered: number;
  readonly total: number;
  /** Answers needed to submit (80 percent, rounded up) and how many are still to give. */
  readonly required: number;
  readonly remaining: number;
  readonly ready: boolean;
}

/** #2715: `questionnaire.get`'s answer, one client's brand voice questionnaire as it stands. */
export interface QuestionnaireGetResult {
  readonly ok: true;
  readonly questionnaire: {
    readonly clientId: string;
    readonly version: string;
    /** An archived client's answers read and do not change. */
    readonly archived: boolean;
    /** The brand voice record, or null before the first answer. */
    readonly recordId: string | null;
    readonly answers: Readonly<Record<string, VoiceAnswerView>>;
    /** The question codes that show now, in the definition's order; a hidden answer is kept. */
    readonly shows: readonly string[];
    /** The question codes whose follow-up box shows now. */
    readonly followups: readonly string[];
    readonly progress: VoiceProgressView;
    /** #2716: the client's submissions, newest first. */
    readonly submissions: readonly VoiceSubmissionView[];
    /**
     * Each held answer's earlier values, newest first, keyed by question code, only when the read
     * sends `history: true`: what the client record's Brand voice section shows.
     */
    readonly history?: Readonly<Record<string, readonly RecordFieldChangeView[]>>;
    /** The answers given on earlier releases before an upgrade, read only, latest first. */
    readonly earlier: readonly VoiceEarlierView[];
    /** Voice app answers copied with no question here: read only, empty for none. */
    readonly unmapped: readonly VoiceUnmappedView[];
    /**
     * The client's consent receipts copied from the voice app, latest revision first: history
     * only, never the client's AI permission here. Empty for none.
     */
    readonly consentHistory: readonly VoiceConsentView[];
  };
}

/** A client's answers on an earlier questionnaire release, kept as they were when moved on. */
export interface VoiceEarlierView {
  readonly version: string;
  readonly recordId: string;
  readonly answers: Readonly<Record<string, VoiceAnswerView>>;
}

/** #2716: one submit of a client's brand voice answers; never changed afterwards. */
export interface VoiceSubmissionView {
  readonly submissionId: string;
  readonly version: string;
  /** The actor who submitted. */
  readonly submittedBy: string;
  readonly submittedAt: string;
  /** `voice_app` for a submission copied from the voice app, with when it was copied; else null. */
  readonly copiedFrom: string | null;
  readonly copiedAt: string | null;
  /** The answers as they stood at the submit, only when the read sends `snapshots: true`. */
  readonly answers?: Readonly<Record<string, VoiceAnswerView>>;
}

/** A consent receipt the client's voice account recorded, copied read only. */
export interface VoiceConsentView {
  /** The receipt's revision in the voice app. */
  readonly revision: number;
  readonly noticeVersion: string;
  readonly termsAgreed: boolean;
  readonly privacyAcknowledged: boolean;
  /** The AI choice made in the voice app. */
  readonly allowExternalAi: boolean;
  readonly acceptedAt: string;
  readonly recordedAt: string;
  readonly privacyVersion: string;
  readonly privacySourceUrl: string;
  readonly privacySourceSha256: string;
  readonly termsSourceUrl: string;
  readonly termsPolicyId: string;
  readonly termsSnapshotSha256: string;
  readonly copiedFrom: 'voice_app';
  readonly copiedAt: string;
}

/** A voice app answer copied with no question here: its old code, its question and the answer. */
export interface VoiceUnmappedView {
  readonly code: string;
  readonly question: string;
  readonly answer: string;
}
