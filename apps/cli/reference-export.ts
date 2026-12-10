// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { join } from 'node:path';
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

export type ReferenceExportEntry =
  | { readonly kind: 'file'; readonly file: ReferenceExportFile }
  | {
      readonly kind: 'refused';
      readonly voiceReferenceId: string | null;
      readonly code: 'INVALID_REFERENCE' | 'DUPLICATE_REFERENCE';
    };

export type ReferenceExportFault =
  'EXPORT_UNREADABLE' | 'INVALID_MANIFEST' | 'FILE_UNREADABLE' | 'FILE_MISMATCH';

export class ReferenceExportError extends Error {
  readonly code: ReferenceExportFault;

  constructor(code: ReferenceExportFault) {
    super(code);
    this.name = 'ReferenceExportError';
    this.code = code;
  }
}

export interface ReferenceExport {
  readonly entries: readonly ReferenceExportEntry[];
  readFile(voiceReferenceId: string): Uint8Array;
}

const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
const text = (maximum: number): z.ZodString =>
  z
    .string()
    .max(maximum)
    .refine((value) => !value.includes('\u0000'))
    .regex(/^[^\uD800-\uDFFF]*$/u);

const fileSchema: z.ZodType<ReferenceExportFile> = z.strictObject({
  voiceReferenceId: uuid,
  clientId: uuid,
  originalName: text(255).min(1),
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

const manifestSchema = z.strictObject({
  format: z.literal('ops-astro-reference-export-1'),
  references: z.array(z.unknown()).max(10_000),
});

function entriesOf(bytes: Uint8Array): readonly ReferenceExportEntry[] {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ReferenceExportError('INVALID_MANIFEST');
  }
  const manifest = manifestSchema.safeParse(value);
  if (!manifest.success) throw new ReferenceExportError('INVALID_MANIFEST');
  const named = manifest.data.references.map((entry) => {
    const identity = z.object({ voiceReferenceId: uuid }).safeParse(entry);
    return { entry, id: identity.success ? identity.data.voiceReferenceId : null };
  });
  const counts = new Map<string, number>();
  for (const { id } of named) if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
  return named.map(({ entry, id }): ReferenceExportEntry => {
    if (id !== null && counts.get(id) !== 1)
      return { kind: 'refused', voiceReferenceId: id, code: 'DUPLICATE_REFERENCE' };
    const parsed = fileSchema.safeParse(entry);
    return parsed.success
      ? { kind: 'file', file: parsed.data }
      : { kind: 'refused', voiceReferenceId: id, code: 'INVALID_REFERENCE' };
  });
}

const sameFile = (left: Stats, right: Stats): boolean =>
  left.dev === right.dev && left.ino === right.ino;

function directoryStat(directory: string): Stats {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
    throw new ReferenceExportError('EXPORT_UNREADABLE');
  return stat;
}

function boundedRead(path: string, maximum: number, expected?: number): Uint8Array {
  const descriptor = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1 || !sameFile(before, lstatSync(path)))
      throw new ReferenceExportError('FILE_UNREADABLE');
    if (before.size > maximum || (expected !== undefined && before.size !== expected))
      throw new ReferenceExportError('FILE_MISMATCH');
    const bytes = Buffer.alloc(before.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const taken = readSync(descriptor, bytes, count, bytes.length - count, null);
      if (taken === 0) break;
      count += taken;
    }
    const after = fstatSync(descriptor);
    if (
      count !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      !sameFile(after, lstatSync(path))
    )
      throw new ReferenceExportError('FILE_MISMATCH');
    return bytes.subarray(0, count);
  } finally {
    closeSync(descriptor);
  }
}

export function openReferenceExport(directory: string): ReferenceExport {
  let root: string;
  let identity: Stats;
  let manifest: Uint8Array;
  try {
    identity = directoryStat(directory);
    root = realpathSync(directory);
    if (!sameFile(identity, directoryStat(root))) throw new Error();
    manifest = boundedRead(join(root, 'manifest.json'), 16 * 1024 * 1024);
    if (!sameFile(identity, directoryStat(root))) throw new Error();
  } catch {
    throw new ReferenceExportError('EXPORT_UNREADABLE');
  }
  const entries = entriesOf(manifest);
  const files = new Map(
    entries.flatMap((entry) =>
      entry.kind === 'file' ? [[entry.file.voiceReferenceId, entry.file] as const] : [],
    ),
  );
  return {
    entries,
    readFile(voiceReferenceId) {
      const file = files.get(voiceReferenceId);
      if (file === undefined) throw new ReferenceExportError('FILE_UNREADABLE');
      try {
        if (!sameFile(identity, directoryStat(root))) throw new Error();
        const bytes = boundedRead(join(root, voiceReferenceId), file.byteCount, file.byteCount);
        if (!sameFile(identity, directoryStat(root))) throw new Error();
        if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== file.digest)
          throw new ReferenceExportError('FILE_MISMATCH');
        return bytes;
      } catch (error) {
        throw new ReferenceExportError(
          error instanceof ReferenceExportError && error.code === 'FILE_MISMATCH'
            ? 'FILE_MISMATCH'
            : 'FILE_UNREADABLE',
        );
      }
    },
  };
}
