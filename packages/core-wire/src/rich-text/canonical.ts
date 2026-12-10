// SPDX-License-Identifier: AGPL-3.0-only
import type { RichTextSurface } from './format.ts';
export type CanonicalRichText = { ok: true; markdown: string } | { ok: false; reason: string };
export function canonicaliseRichText(text: string, _surface: RichTextSurface): CanonicalRichText {
  return { ok: true, markdown: text };
}
