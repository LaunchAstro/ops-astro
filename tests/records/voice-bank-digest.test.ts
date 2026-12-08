// SPDX-License-Identifier: AGPL-3.0-only
//
// #2714 criterion 1: the copied v5 bank is the voice app's, proved by digest. The voice app is
// LaunchAstro/voice-generator at e7f9870e2f287b05da1db694ca84dfe0ffb4d46c. Both expected digests
// were computed from that commit, not from this copy:
//
//   git -C voice-generator show e7f9870:content/questionnaire-v5.json | shasum -a 256
//     -> VOICE_SOURCE_FILE_SHA256
//   For each question in bank order: [code, type, control, [option codes]], where control is the
//   bank entry's own, else content/effective-controls.json's for its source_id, else "default".
//   The list as compact JSON, then SHA-256 -> VOICE_SOURCE_STRUCTURE_SHA256
//
// So the bytes matched the source when copied, and the codes, option codes, kinds and controls the
// rules read still do. A wording change is a new version (#2712), never an edit to this file.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VOICE_V5, VOICE_V5_SOURCE_COMMIT } from '../../packages/core-records/src/voice/index.ts';

const SOURCE_COMMIT = 'e7f9870e2f287b05da1db694ca84dfe0ffb4d46c';
const VOICE_SOURCE_FILE_SHA256 = 'f1c8581b6f7d10ac69d5d06a012717f1e02e03a3d75e856987e1b430face6d0e';
const VOICE_SOURCE_STRUCTURE_SHA256 =
  'c462b36bff945b32c62d391eca7fd6d3706b2600b1380d051e97fb9044d42bf8';
// The two controls the bank still took from the voice app's effective-controls.json, folded in.
const FOLDED_KEYS: Record<string, readonly string[]> = {
  'voice-0-19': ['control', 'entry_label', 'help'],
  'voice-2-3': ['control', 'url_label', 'words_label'],
};

const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

interface RawQuestion {
  readonly code: string;
  readonly source_id: string;
  readonly type: string;
  readonly control?: string;
  readonly options: readonly { readonly code: string }[];
  [key: string]: unknown;
}
const raw = JSON.parse(readFileSync(join(DIR, 'questionnaire-v5.json'), 'utf8')) as {
  version: string;
  questions: RawQuestion[];
};

describe('#2714 the copied v5 bank matches the voice app at e7f9870 (digest)', () => {
  it(`names the source commit ${SOURCE_COMMIT}`, () => {
    expect(VOICE_V5_SOURCE_COMMIT).toBe(SOURCE_COMMIT);
    expect(VOICE_V5.version).toBe('voice-2026-10-22-v5');
  });

  it('the file, with the two folded controls taken out, is the source file byte for byte', () => {
    const unfolded = {
      ...raw,
      questions: raw.questions.map((question) => {
        const keys = FOLDED_KEYS[question.source_id];
        if (keys === undefined) return question;
        return Object.fromEntries(Object.entries(question).filter(([key]) => !keys.includes(key)));
      }),
    };
    expect(sha256(`${JSON.stringify(unfolded, null, 2)}\n`)).toBe(VOICE_SOURCE_FILE_SHA256);
  });

  it('codes, option codes, kinds and controls match the source digest, as loaded and as stored', () => {
    const stored = raw.questions.map((q) => [
      q.code,
      q.type,
      q.control ?? 'default',
      q.options.map((option) => option.code),
    ]);
    const loaded = VOICE_V5.questions.map((q) => [
      q.code,
      q.bankKind,
      q.control.kind,
      q.options.map((option) => option.code),
    ]);
    expect(sha256(JSON.stringify(stored))).toBe(VOICE_SOURCE_STRUCTURE_SHA256);
    expect(sha256(JSON.stringify(loaded))).toBe(VOICE_SOURCE_STRUCTURE_SHA256);
  });
});

describe('#2714 the loaded v5 definition', () => {
  it('holds 146 questions in six sections, each code once', () => {
    expect(VOICE_V5.questions).toHaveLength(146);
    expect(new Set(VOICE_V5.questions.map((q) => q.code)).size).toBe(146);
    expect(VOICE_V5.sections.map((s) => s.title)).toEqual([
      'Your story and your shoot',
      'How you sound',
      'Your customers',
      'What you sell and what we may say',
      'Scaling Roadmap',
      'Paste and tell us',
    ]);
  });

  it("applies the voice app's display overrides for v5: voice-2-12 gains its follow-up, voice-2-3 reads Yes or No", () => {
    const bySource = new Map(VOICE_V5.questions.map((q) => [q.sourceId, q]));
    expect(bySource.get('voice-2-12')?.followupPrompt).toBe(
      'What should we steer clear of, and why?',
    );
    expect(bySource.get('voice-2-3')).toMatchObject({ kind: 'yn', bankKind: 'short' });
    expect(bySource.get('voice-2-3')?.control).toEqual({
      kind: 'website-words',
      urlLabel: 'Page URL',
      wordsLabel: 'Words to change',
    });
    expect(bySource.get('offers-0-0')?.prompt).toBe('What products or services do you offer?');
  });
});
