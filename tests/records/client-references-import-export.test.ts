// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one export reader suite with separate cases */
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openReferenceExport,
  ReferenceExportError,
  type ReferenceExportFile,
} from '../../apps/cli/reference-export.ts';

const roots: string[] = [];
const bytes = Buffer.from('Made-up reference content.');
const digest = (value: Uint8Array): string =>
  `sha256:${createHash('sha256').update(value).digest('hex')}`;

function reference(clientId = randomUUID()): ReferenceExportFile {
  return {
    voiceReferenceId: randomUUID(),
    clientId,
    originalName: 'Made-up reference.txt',
    type: 'text/plain',
    byteCount: bytes.length,
    digest: digest(bytes),
    uploadedAt: '2026-01-01T00:00:00Z',
    kind: 'writing',
    direction: 'keep',
    currentFit: 'current',
    likes: 'Made-up likes',
    dislikes: 'Made-up dislikes',
    desiredChanges: 'Made-up changes',
  };
}

function manifest(root: string, references: readonly unknown[]): void {
  writeFileSync(
    join(root, 'manifest.json'),
    JSON.stringify({
      format: 'ops-astro-reference-export-1',
      references,
    }),
  );
}

function exported(files: readonly ReferenceExportFile[]): string {
  const root = mkdtempSync(join(tmpdir(), 'references-export-'));
  roots.push(root);
  chmodSync(root, 0o700);
  manifest(root, files);
  for (const file of files) writeFileSync(join(root, file.voiceReferenceId), bytes);
  return root;
}

const snapshot = (root: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(root)
      .toSorted()
      .map((name) => [name, digest(readFileSync(join(root, name)))]),
  );

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('the private References export reader', () => {
  it('reads five files over two clients with all six notes and leaves every source digest unchanged', () => {
    const clients = [randomUUID(), randomUUID()];
    const files = Array.from({ length: 5 }, (_, i) => reference(clients[i % 2]));
    const root = exported(files);
    const before = snapshot(root);
    const source = openReferenceExport(root);
    expect(source.entries).toEqual(files.map((file) => ({ kind: 'file', file })));
    for (const file of files)
      expect(digest(source.readFile(file.voiceReferenceId))).toBe(file.digest);
    expect(snapshot(root)).toEqual(before);
  });

  it('reads metadata without opening bytes, leaving missing files to individual refusals', () => {
    const file = reference();
    const root = exported([file]);
    rmSync(join(root, file.voiceReferenceId));
    const source = openReferenceExport(root);
    expect(source.entries).toHaveLength(1);
    expect(() => source.readFile(file.voiceReferenceId)).toThrow('FILE_UNREADABLE');
  });

  it('refuses a changed file by digest while another file remains readable', () => {
    const one = reference();
    const two = reference();
    const root = exported([one, two]);
    writeFileSync(join(root, one.voiceReferenceId), Buffer.alloc(bytes.length, 65));
    const source = openReferenceExport(root);
    expect(() => source.readFile(one.voiceReferenceId)).toThrow('FILE_MISMATCH');
    expect(digest(source.readFile(two.voiceReferenceId))).toBe(two.digest);
  });

  it.each([
    { originalName: '   ' },
    { originalName: '\t\n' },
    { byteCount: 0 },
    { byteCount: 25 * 1024 * 1024 + 1 },
    { byteCount: 1.5 },
    { digest: 'not-a-digest' },
    { uploadedAt: '2026-02-30T00:00:00Z' },
    { clientId: '../outside' },
    { originalName: 'a\u0000b' },
    { likes: 'x'.repeat(10001) },
    { kind: 'unknown' },
    { direction: 'unknown' },
    { currentFit: 'unknown' },
    { path: '../outside' },
    { apply: true },
  ])('refuses invalid metadata without dropping a valid neighbour (%j)', (changes) => {
    const bad = reference();
    const good = reference();
    const root = exported([bad, good]);
    manifest(root, [{ ...bad, ...changes }, good]);
    expect(openReferenceExport(root).entries).toEqual([
      { kind: 'refused', voiceReferenceId: bad.voiceReferenceId, code: 'INVALID_REFERENCE' },
      { kind: 'file', file: good },
    ]);
  });

  it('refuses every duplicate source id, including a copy mapped to another client', () => {
    const file = reference();
    const good = reference();
    const root = exported([file, good]);
    manifest(root, [file, { ...file, clientId: randomUUID() }, good]);
    const source = openReferenceExport(root);
    expect(source.entries.slice(0, 2)).toEqual(
      Array.from({ length: 2 }, () => ({
        kind: 'refused',
        voiceReferenceId: file.voiceReferenceId,
        code: 'DUPLICATE_REFERENCE',
      })),
    );
    expect(() => source.readFile(file.voiceReferenceId)).toThrow('FILE_UNREADABLE');
    expect(digest(source.readFile(good.voiceReferenceId))).toBe(good.digest);
  });

  it.each(['symlink', 'hardlink', 'directory'])('refuses a %s in place of a file', (kind) => {
    const file = reference();
    const root = exported([file]);
    const target = join(root, file.voiceReferenceId);
    const saved = join(root, 'saved');
    renameSync(target, saved);
    if (kind === 'symlink') symlinkSync(saved, target);
    else if (kind === 'hardlink') linkSync(saved, target);
    else mkdirSync(target);
    const source = openReferenceExport(root);
    expect(() => source.readFile(file.voiceReferenceId)).toThrow('FILE_UNREADABLE');
  });

  it('refuses an oversized file before reading its contents', () => {
    const file = reference();
    const root = exported([file]);
    truncateSync(join(root, file.voiceReferenceId), 26 * 1024 * 1024);
    expect(() => openReferenceExport(root).readFile(file.voiceReferenceId)).toThrow(
      'FILE_MISMATCH',
    );
  });

  it('refuses linked, public or replaced export directories', () => {
    const file = reference();
    const root = exported([file]);
    const alias = `${root}-link`;
    roots.push(alias);
    symlinkSync(root, alias);
    expect(() => openReferenceExport(alias)).toThrow('EXPORT_UNREADABLE');
    chmodSync(root, 0o755);
    expect(() => openReferenceExport(root)).toThrow('EXPORT_UNREADABLE');
    chmodSync(root, 0o700);
    const source = openReferenceExport(root);
    const moved = `${root}-moved`;
    roots.push(moved);
    renameSync(root, moved);
    mkdirSync(root, { mode: 0o700 });
    writeFileSync(join(root, file.voiceReferenceId), bytes);
    expect(() => source.readFile(file.voiceReferenceId)).toThrow('FILE_UNREADABLE');
  });

  it('refuses linked and oversized manifests', () => {
    const root = exported([]);
    const path = join(root, 'manifest.json');
    renameSync(path, join(root, 'saved'));
    symlinkSync(join(root, 'saved'), path);
    expect(() => openReferenceExport(root)).toThrow('EXPORT_UNREADABLE');
    rmSync(path);
    writeFileSync(path, '');
    truncateSync(path, 16 * 1024 * 1024 + 1);
    expect(() => openReferenceExport(root)).toThrow('EXPORT_UNREADABLE');
  });

  it('withholds source names, notes, paths and raw JSON errors from every refusal', () => {
    const canary = 'PRIVATE_REFERENCE_CANARY';
    const file = { ...reference(), originalName: canary, likes: canary };
    const root = exported([file]);
    manifest(root, [{ ...file, voiceReferenceId: `../${canary}` }]);
    expect(JSON.stringify(openReferenceExport(root).entries)).not.toContain(canary);
    writeFileSync(join(root, 'manifest.json'), `{"${canary}":`);
    try {
      openReferenceExport(root);
      throw new Error('accepted malformed JSON');
    } catch (error) {
      expect(error).toBeInstanceOf(ReferenceExportError);
      expect(String(error)).toBe('ReferenceExportError: INVALID_MANIFEST');
      expect(JSON.stringify(error)).not.toContain(canary);
      expect(String(error)).not.toContain(root);
    }
  });
});
