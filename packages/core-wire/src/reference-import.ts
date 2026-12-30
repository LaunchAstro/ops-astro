// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';

export interface ReferenceExportFile {
  readonly voiceReferenceId: string;
  readonly clientId: string;
  readonly originalName: string;
  readonly type: string;
  readonly byteCount: number;
  readonly digest: string;
  readonly uploadedAt: string;
  readonly kind: 'writing' | 'visual' | 'brand_asset' | 'other';
  readonly direction: 'keep' | 'partly' | 'move_away' | 'unsure';
  readonly currentFit: 'current' | 'dated' | 'moved_on' | 'unsure';
  readonly likes: string;
  readonly dislikes: string;
  readonly desiredChanges: string;
}

const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
const text = (maximum: number): z.ZodString =>
  z
    .string()
    .max(maximum)
    .refine((value) => !value.includes('\u0000'))
    .regex(/^[^\uD800-\uDFFF]*$/u);

export const referenceExportFileSchema: z.ZodType<ReferenceExportFile> = z.strictObject({
  voiceReferenceId: uuid,
  clientId: uuid,
  originalName: text(255)
    .min(1)
    .refine((name) => name.trim() !== ''),
  type: z
    .string()
    .max(127)
    .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u),
  byteCount: z
    .number()
    .int()
    .min(1)
    .max(25 * 1024 * 1024),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
  uploadedAt: z.iso.datetime().refine((value) => Date.parse(value) <= Date.now()),
  kind: z.enum(['writing', 'visual', 'brand_asset', 'other']),
  direction: z.enum(['keep', 'partly', 'move_away', 'unsure']),
  currentFit: z.enum(['current', 'dated', 'moved_on', 'unsure']),
  likes: text(10_000),
  dislikes: text(10_000),
  desiredChanges: text(10_000),
});

export const referenceExportIdSchema: z.ZodString = uuid;

export interface ReferenceImportUpload {
  readonly voiceReferenceId: string;
  readonly referenceId: string;
  readonly partBytes: number;
  readonly parts: readonly {
    readonly partNumber: number;
    readonly url: string;
    readonly method: 'PUT';
  }[];
}
export interface ReferenceImportDetail {
  /** Whole, checked and ready. */
  readonly copied: readonly string[];
  /** Whole and still being checked: a later run names each as skipped once it is ready. */
  readonly waiting: readonly string[];
  readonly skipped: readonly string[];
  readonly planned: readonly string[];
  readonly refused: readonly { readonly voiceReferenceId: string | null; readonly code: string }[];
  readonly uploads: readonly ReferenceImportUpload[];
}
export const referenceImportUploadSchema: z.ZodType<ReferenceImportUpload> = z.object({
  voiceReferenceId: uuid,
  referenceId: uuid,
  partBytes: z.number().int().positive(),
  parts: z.array(
    z.object({
      partNumber: z.number().int().positive(),
      url: z.string().url(),
      method: z.literal('PUT'),
    }),
  ),
});
export const referenceImportDetailSchema: z.ZodType<ReferenceImportDetail> = z.object({
  copied: z.array(uuid),
  waiting: z.array(uuid),
  skipped: z.array(uuid),
  planned: z.array(uuid),
  refused: z.array(
    z.object({ voiceReferenceId: uuid.nullable(), code: z.string().regex(/^[A-Z][A-Z_]{0,63}$/u) }),
  ),
  uploads: z.array(referenceImportUploadSchema),
});

export type ReferenceImportPayload =
  | {
      readonly phase: 'prepare';
      readonly clientId: string;
      readonly files: readonly ReferenceExportFile[];
      readonly apply: boolean;
    }
  | {
      readonly phase: 'complete';
      readonly clientId: string;
      readonly voiceReferenceIds: readonly string[];
      readonly apply: true;
    };
export const referenceImportPayloadSchema: z.ZodType<ReferenceImportPayload> = z.union([
  z.object({
    phase: z.literal('prepare').default('prepare'),
    clientId: referenceExportIdSchema,
    files: z.array(referenceExportFileSchema).min(1).max(20),
    apply: z.boolean().default(false),
  }),
  z.object({
    phase: z.literal('complete'),
    clientId: referenceExportIdSchema,
    voiceReferenceIds: z.array(referenceExportIdSchema).min(1).max(10_000),
    apply: z.literal(true),
  }),
]);
