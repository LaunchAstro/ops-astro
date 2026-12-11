// SPDX-License-Identifier: AGPL-3.0-only
import { officeCompound, officeZip } from './document-containers.ts';

export const DOCUMENT_TYPES = [
  'text/plain',
  'text/markdown',
  'application/msword',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const;

type Read = (from: number, length: number) => Promise<Uint8Array>;

async function plainText(read: Read, size: number): Promise<boolean> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let from = 0; from < size; from += 64 * 1024) {
    // oxlint-disable-next-line no-await-in-loop -- decoder carries split UTF-8 characters
    const bytes = await read(from, Math.min(64 * 1024, size - from));
    if (bytes.some((byte) => byte < 32 && ![9, 10, 12, 13].includes(byte))) return false;
    decoder.decode(bytes, { stream: true });
  }
  decoder.decode();
  return true;
}

export async function sniffDocument(type: string, read: Read, size: number): Promise<boolean> {
  try {
    switch (type) {
      case 'text/plain':
      case 'text/markdown':
        return await plainText(read, size);
      case 'application/msword':
        return await officeCompound(read, size, 'WordDocument');
      case 'application/vnd.ms-powerpoint':
        return await officeCompound(read, size, 'PowerPoint Document');
      case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        return await officeZip(read, size, 'word/document.xml');
      case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
        return await officeZip(read, size, 'ppt/presentation.xml');
      default:
        return false;
    }
  } catch {
    return false;
  }
}
