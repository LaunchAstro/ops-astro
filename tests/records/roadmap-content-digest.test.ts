// SPDX-License-Identifier: AGPL-3.0-only
//
// The Scaling Roadmap's words (stages, categories, tiers and advice) are the voice app's, copied
// byte for byte, proved by digest. The voice app is LaunchAstro/voice-generator at
// 0cef403e2d448a08a369d94f7f50aa1dd387d3fb. The expected digest was computed from that commit,
// not from this copy:
//
//   git -C voice-generator show 0cef403:content/roadmap-content.json | shasum -a 256
//     -> SOURCE_FILE_SHA256
//
// A wording change is a new copy with a new digest, never an edit to the file.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ROADMAP_CONTENT,
  ROADMAP_SOURCE_COMMIT,
} from '../../packages/core-records/src/voice/roadmap-score.ts';

const SOURCE_COMMIT = '0cef403e2d448a08a369d94f7f50aa1dd387d3fb';
const SOURCE_FILE_SHA256 = '1b9ab202fca1c580e4b05b118bb44184aab7d9a3cd8dee26f2462842e54b772a';
const FILE = join(
  import.meta.dirname,
  '../../packages/core-records/src/voice/roadmap-content.json',
);

describe('the copied Scaling Roadmap words match the voice app at 0cef403 (digest)', () => {
  it('names the source commit', () => {
    expect(ROADMAP_SOURCE_COMMIT).toBe(SOURCE_COMMIT);
  });

  it('the file is the source file byte for byte', () => {
    const digest = createHash('sha256').update(readFileSync(FILE)).digest('hex');
    expect(digest).toBe(SOURCE_FILE_SHA256);
  });

  it('the module reads that file: eight stages in loop order, four categories of two, three tiers', () => {
    expect(ROADMAP_CONTENT.stages.map((stage) => stage.key)).toEqual([
      'awareness',
      'trust',
      'enquiries',
      'sales',
      'retention',
      'advocacy',
      'tracking',
      'systems',
    ]);
    expect(ROADMAP_CONTENT.categories.map((category) => category.stages)).toEqual([
      ['awareness', 'trust'],
      ['enquiries', 'sales'],
      ['retention', 'advocacy'],
      ['tracking', 'systems'],
    ]);
    expect(ROADMAP_CONTENT.tiers.map((tier) => [tier.key, tier.from, tier.to])).toEqual([
      ['low', 0, 39],
      ['medium', 40, 79],
      ['high', 80, 100],
    ]);
  });
});
