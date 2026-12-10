// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { researchDigest, type ResearchParts } from '../../packages/core-agent/src/research-pin.ts';

const parts: ResearchParts = {
  upstream: readFileSync(
    new URL('../../packages/core-agent/research/upstream.md', import.meta.url),
  ),
  prompt: readFileSync(new URL('../../packages/core-agent/research/run.md', import.meta.url)),
  tools: readFileSync(new URL('../../packages/core-agent/research/tools.json', import.meta.url)),
};
it('the pinned upstream research file is byte for byte the vendored skill', () => {
  expect(
    Buffer.from(parts.upstream).equals(
      readFileSync(new URL('../../.claude/skills/research/SKILL.md', import.meta.url)),
    ),
  ).toBe(true);
});
it('the research digest commits to all three length-framed byte sequences', () => {
  expect(researchDigest(parts)).toMatch(/^sha256:[0-9a-f]{64}$/u);
  for (const key of ['upstream', 'prompt', 'tools'] as const) {
    expect(
      researchDigest({ ...parts, [key]: Buffer.concat([parts[key], Buffer.from('\n')]) }),
    ).not.toBe(researchDigest(parts));
  }
  expect(
    researchDigest({
      upstream: Buffer.from('ab'),
      prompt: Buffer.from('c'),
      tools: Buffer.from('[]'),
    }),
  ).not.toBe(
    researchDigest({
      upstream: Buffer.from('a'),
      prompt: Buffer.from('bc'),
      tools: Buffer.from('[]'),
    }),
  );
});
