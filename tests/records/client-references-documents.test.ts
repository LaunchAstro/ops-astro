// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { sniffDocument } from '../../packages/core-records/src/review/document-kinds.ts';
import { referenceAdmission } from '../../packages/core-records/src/voice/reference-uploads.ts';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const read = (bytes: Uint8Array) => (from: number, length: number) =>
  Promise.resolve(bytes.slice(from, from + length));
const sniff = (type: string, bytes: Uint8Array) => sniffDocument(type, read(bytes), bytes.length);

/** Stored ZIP entries with matching local and central headers, made entirely for this test. */
function zip(names: readonly string[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const word = Buffer.from(name);
    const local = Buffer.alloc(30 + word.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(word.length, 26);
    word.copy(local, 30);
    const entry = Buffer.alloc(46 + word.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(word.length, 28);
    entry.writeUInt32LE(offset, 42);
    word.copy(entry, 46);
    locals.push(local);
    central.push(entry);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function compound(stream: string): Uint8Array {
  const bytes = Buffer.alloc(1536);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(bytes);
  bytes.writeUInt16LE(3, 26);
  bytes.writeUInt16LE(0xfffe, 28);
  bytes.writeUInt16LE(9, 30);
  bytes.writeUInt32LE(1, 44);
  bytes.writeUInt32LE(1, 48);
  bytes.writeUInt32LE(0xfffffffe, 68);
  for (let at = 76; at < 512; at += 4) bytes.writeUInt32LE(0xffffffff, at);
  bytes.writeUInt32LE(0, 76);
  bytes.writeUInt32LE(0xfffffffd, 512);
  bytes.writeUInt32LE(0xfffffffe, 516);
  Buffer.from(stream + '\0', 'utf16le').copy(bytes, 1024);
  bytes.writeUInt16LE((stream.length + 1) * 2, 1088);
  bytes[1090] = 2;
  return bytes;
}

it('admits the exact 25 MiB boundary and refuses one byte beyond it for every reference class', () => {
  for (const type of [
    'application/pdf',
    'image/png',
    'text/plain',
    'text/markdown',
    DOCX,
    PPTX,
    'application/msword',
    'application/vnd.ms-powerpoint',
  ]) {
    const declaration = {
      originalName: 'Made up',
      type,
      byteCount: 25 * 1024 * 1024,
      digest: `sha256:${'0'.repeat(64)}`,
    };
    expect(referenceAdmission(declaration)).toBeUndefined();
    expect(referenceAdmission({ ...declaration, byteCount: declaration.byteCount + 1 })?.code).toBe(
      'TOO_LARGE_FOR_CLASS',
    );
  }
});

it('accepts UTF-8 text across range boundaries and refuses binary controls and invalid UTF-8', async () => {
  const text = new TextEncoder().encode('a'.repeat(65535) + 'é\n# Made-up markdown');
  expect(await sniff('text/plain', text)).toBe(true);
  expect(await sniff('text/markdown', text)).toBe(true);
  expect(await sniff('text/plain', new Uint8Array([77, 90, 0, 1]))).toBe(false);
  expect(await sniff('text/plain', new Uint8Array([0xff, 0xfe, 65]))).toBe(false);
});

it('distinguishes Word and PowerPoint ZIP containers and rejects unrelated, duplicate and truncated directories', async () => {
  const word = zip(['[Content_Types].xml', 'word/document.xml']);
  const slides = zip(['[Content_Types].xml', 'ppt/presentation.xml']);
  expect(await sniff(DOCX, word)).toBe(true);
  expect(await sniff(PPTX, slides)).toBe(true);
  expect(await sniff(DOCX, slides)).toBe(false);
  expect(await sniff(PPTX, word)).toBe(false);
  expect(await sniff(DOCX, zip(['[Content_Types].xml', 'made-up.exe']))).toBe(false);
  expect(
    await sniff(DOCX, zip(['[Content_Types].xml', 'word/document.xml', 'word/document.xml'])),
  ).toBe(false);
  expect(await sniff(DOCX, word.slice(0, -1))).toBe(false);
});

it('distinguishes legacy compound document streams and refuses cycles and out-of-bounds sectors', async () => {
  const word = compound('WordDocument');
  const slides = compound('PowerPoint Document');
  expect(await sniff('application/msword', word)).toBe(true);
  expect(await sniff('application/vnd.ms-powerpoint', slides)).toBe(true);
  expect(await sniff('application/msword', slides)).toBe(false);
  const cyclic = Buffer.from(word);
  cyclic.writeUInt32LE(1, 516);
  expect(await sniff('application/msword', cyclic)).toBe(false);
  const outside = Buffer.from(word);
  outside.writeUInt32LE(500, 48);
  expect(await sniff('application/msword', outside)).toBe(false);
});
