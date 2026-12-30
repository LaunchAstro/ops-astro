// SPDX-License-Identifier: AGPL-3.0-only
//
// The request shapes of the privacy records (C55), the legal documents and
// their registers (C81), the agent credential (API-2), the first-client gate's
// own acts (S0-5), and the client record and access (C32, C58), split from
// `requests.ts` to keep it under the line limit. `E` is that file's envelope, passed in rather than imported, so the
// two files do not import each other.

import type { AccessRequest } from './requests-access.ts';

export type PrivacyRequest<E> =
  | ({
      readonly command: 'client.import';
      readonly row: Readonly<Record<string, unknown>>;
      readonly apply?: boolean;
    } & E)
  // C55: a privacy incident record's day-0 facts, each checked by the handler
  // in its own words (`privacy-write.ts`), so every field is `unknown` here.
  | ({
      readonly command: 'privacy.record_incident';
      readonly whatHappened: unknown;
      readonly foundAt: unknown;
      readonly foundBy: unknown;
      readonly affected: unknown;
      readonly informationKinds: unknown;
    } & E)
  // C81: a legal document's version. The draft's fields and the approval's
  // digest are checked by the handler in its own words (`legal-write.ts`).
  | ({
      readonly command: 'legal.draft_version';
      readonly document: unknown;
      readonly version: unknown;
      readonly body: unknown;
    } & E)
  | ({
      readonly command: 'legal.approve_version';
      readonly versionId: string;
      readonly digest: unknown;
    } & E)
  | ({ readonly command: 'legal.publish_version'; readonly versionId: string } & E)
  // API-2: an agent credential. The scope, the expiry and the purpose are
  // checked by the handler in its own words (`credential-write.ts`).
  | ({
      readonly command: 'credential.issue';
      readonly scope: unknown;
      readonly expiresAt: unknown;
      readonly purpose: unknown;
    } & E)
  | ({ readonly command: 'credential.revoke'; readonly credentialId: string } & E)
  // C81: one row of the overseas-services register, every field checked by the
  // handler in its own words (`overseas-write.ts`).
  | ({
      readonly command: 'privacy.set_overseas_service';
      readonly service: unknown;
      readonly receives: unknown;
      readonly where: unknown;
      readonly trainsOnIt: unknown;
      readonly contract: unknown;
      readonly toConfirm: unknown;
      readonly inUse: unknown;
    } & E)
  // C81: one row of the data-class register, every field checked by the
  // handler in its own words (`data-class-write.ts`).
  | ({
      readonly command: 'privacy.set_data_class';
      readonly dataClass: unknown;
      readonly purpose: unknown;
      readonly disclosures: unknown;
      readonly retention: unknown;
      readonly deletion: unknown;
      readonly inUse: unknown;
    } & E)
  // S0-5: the first-client gate's own acts, every field checked by the
  // handler in its own words (`gate-write.ts`).
  | ({
      readonly command: 'operations.record_gate_item';
      readonly item: unknown;
      readonly evidence: unknown;
      readonly statement?: unknown;
    } & E)
  | ({ readonly command: 'operations.change_installation_mode'; readonly mode: unknown } & E)
  // C35 (#2018): a closed review of the capture pool (`pool-review-write.ts`).
  | ({
      readonly command: 'operations.record_capture_pool_review';
      readonly review: unknown;
      readonly poolVersion: unknown;
      readonly evidence: unknown;
      readonly company: unknown;
    } & E)
  // C32: the client record and Settings ▸ Access, each field checked by the
  // handler in its own words (`access-write.ts`).
  | ({
      readonly command: 'client.create';
      readonly name: unknown;
      readonly lifecycle?: unknown;
    } & E)
  | ({ readonly command: 'client.archive' | 'client.unarchive'; readonly clientId: string } & E)
  // #2644: a client's contact links, the client record as `recordId`; #2646: or its service
  // links; or its tags.
  | ({
      readonly command: 'record.link' | 'record.unlink';
      readonly recordId: string;
      readonly contactRecordId?: string;
      readonly serviceRecordId?: string;
      readonly tagRecordId?: string;
      readonly role?: unknown;
    } & E)
  | ({
      readonly command: 'record.set_main_contact';
      readonly recordId: string;
      readonly contactRecordId: string;
    } & E)
  // #2715: one brand voice answer, its version, code and value checked by the store.
  | ({
      readonly command: 'questionnaire.answer';
      readonly clientId: string;
      readonly form?: unknown;
      readonly version: unknown;
      readonly questionCode: unknown;
      readonly value: unknown;
    } & E)
  // #2716: the client's brand voice answers submitted, the readiness checked by the store.
  | ({
      readonly command: 'questionnaire.submit';
      readonly clientId: string;
      readonly form?: unknown;
    } & E)
  // The client's answers moved to a later release; the version is checked by the store.
  | ({
      readonly command: 'questionnaire.upgrade';
      readonly clientId: string;
      readonly toVersion: unknown;
    } & E)
  // #2739: a client's voice pack, every field checked by the handler.
  | ({
      readonly command: 'voice_pack.publish';
      readonly clientId: string;
      readonly round: unknown;
      readonly fingerprint: unknown;
      readonly parts: unknown;
      readonly samples: unknown;
    } & E)
  // #2740: the client's own review of its voice pack, every field checked by the handler.
  | ({
      readonly command: 'voice_review.verdict';
      readonly clientId: string;
      readonly packId: unknown;
      readonly sampleId: unknown;
      readonly verdict: unknown;
      readonly note: unknown;
      readonly expectedRevision: unknown;
    } & E)
  | ({
      readonly command: 'voice_review.feedback';
      readonly clientId: string;
      readonly packId: unknown;
      readonly whatWorks: unknown;
      readonly whatToChange: unknown;
      readonly otherNotes: unknown;
      readonly expectedRevision: unknown;
    } & E)
  // #4209: a refined round asked for, or the review finished by the client or by the team.
  | ({
      readonly command:
        'voice_review.request_refinement' | 'voice_review.finish' | 'voice_pack.mark_ready';
      readonly clientId: string;
      readonly packId: unknown;
    } & E)
  // #4234: a voice pack's edited page published as the client's next round.
  | ({
      readonly command: 'voice_pack.publish_page';
      readonly pageId: string;
      readonly expectedVersion: unknown;
      readonly packId: unknown;
    } & E)
  // #4210: a finished voice pack's portrait, its shape checked by the store.
  | ({
      readonly command: 'voice_pack.portrait';
      readonly clientId: string;
      readonly packId: unknown;
      readonly portrait: unknown;
    } & E)
  // One space of the voice app's export copied onto its client, its brand voice answers or its
  // other sections (roadmap, consents), its shape checked by the handler.
  | ({
      readonly command: 'questionnaire.import';
      readonly clientId: string;
      readonly spaceCode: unknown;
      readonly version: unknown;
      readonly answers: unknown;
      readonly unmapped?: unknown;
      readonly submittedAt: unknown;
      readonly referenceCount: unknown;
      readonly apply?: unknown;
      readonly website?: unknown;
      readonly roadmap?: unknown;
      readonly consents?: unknown;
      readonly brandVoiceCodes?: unknown;
    } & E)
  // #2642: a client's facts, each value checked against its field by the store.
  | ({
      readonly command: 'record.update';
      readonly recordId: string;
      readonly clientRecordId?: string;
      readonly expectedRevision?: unknown;
      readonly fields: Readonly<Record<string, unknown>>;
    } & E)
  // #2643: a client's Xero ContactID, checked as a GUID by the handler; null clears it.
  | ({
      readonly command: 'record.set_external_id';
      readonly recordId: string;
      readonly sourceSystem: unknown;
      readonly sourceId: unknown;
    } & E)
  | ({
      readonly command: 'access.grant';
      readonly holderId: unknown;
      readonly collection: unknown;
      readonly action: unknown;
      readonly clientId?: unknown;
    } & E)
  // #2559: Give staff access, checked by the handler (`access-write.ts`).
  | ({
      readonly command: 'access.grant_preset';
      readonly holderId: unknown;
      readonly preset: unknown;
    } & E)
  | ({ readonly command: 'access.revoke'; readonly grantId: string } & E)
  // C59 (ORCH65-Q3): the owner resets a member's factor (`factor-reset.ts`).
  | ({ readonly command: 'access.reset_factor'; readonly holderId: unknown } & E)
  // C60: a client's privacy settings, every field checked by the handler in
  // its own words (`client-privacy-write.ts`).
  | ({
      readonly command: 'client.set_ai_permission';
      readonly clientId: string;
      readonly enabled: boolean;
    } & E)
  | ({
      readonly command: 'client.set_privacy';
      readonly clientId: string;
      readonly modelEgress: unknown;
      readonly providers: unknown;
      readonly handlesHealth: unknown;
      readonly noAgentEdits: unknown;
      readonly requestedBy?: unknown;
      readonly requestedOn?: unknown;
      readonly requestLink?: unknown;
    } & E)
  // #2316: a client's site and pages, every field checked by the handler
  // (`site-bind-write.ts`).
  | ({
      readonly command: 'client.bind_site';
      readonly clientId: string;
      readonly repository: unknown;
      readonly defaultBranch: unknown;
      readonly project: unknown;
      readonly pages: unknown;
    } & E)
  // C58: end a person's access in one act (`access-end.ts`).
  | ({ readonly command: 'access.end'; readonly holderId: unknown } & E)
  // C39-T: a team invitation's three acts (`invitations.ts`).
  | AccessRequest<E>;
