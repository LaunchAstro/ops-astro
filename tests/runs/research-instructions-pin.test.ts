// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { researchDigest, type ResearchParts } from '../../packages/core-agent/src/research-pin.ts';

const parts: ResearchParts = {
  upstream: readFileSync(
    new URL('../../packages/core-agent/research/upstream.txt', import.meta.url),
  ),
  prompt: readFileSync(new URL('../../packages/core-agent/research/run.txt', import.meta.url)),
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

it('changing any instruction byte refuses the reviewed release pin', async () => {
  const { checkResearchInstructions, RESEARCH_INSTRUCTION_PIN } =
    await import('../../packages/core-agent/src/research-instructions.ts');
  expect(checkResearchInstructions(parts, RESEARCH_INSTRUCTION_PIN).ok).toBe(true);
  for (const key of ['upstream', 'prompt', 'tools'] as const) {
    expect(
      checkResearchInstructions(
        { ...parts, [key]: Buffer.concat([parts[key], Buffer.from('\n')]) },
        RESEARCH_INSTRUCTION_PIN,
      ),
    ).toEqual({ ok: false, code: 'RESEARCH_PIN_MISMATCH' });
  }
});
it('an extra tool refuses even if a different release pins its bytes', async () => {
  const { checkResearchInstructions } =
    await import('../../packages/core-agent/src/research-instructions.ts');
  const extra = { ...parts, tools: Buffer.from('["search","read","post_summary","shell"]') };
  expect(checkResearchInstructions(extra, researchDigest(extra))).toEqual({
    ok: false,
    code: 'RESEARCH_TOOLS_INVALID',
  });
});
it('the fixed loader returns the reviewed tools and instruction digest', async () => {
  const { loadResearchInstructions, RESEARCH_INSTRUCTION_PIN } =
    await import('../../packages/core-agent/src/research-instructions.ts');
  expect(loadResearchInstructions()).toMatchObject({
    ok: true,
    instructions: { digest: RESEARCH_INSTRUCTION_PIN, tools: ['search', 'read', 'post_summary'] },
  });
  const lock = JSON.parse(readFileSync(new URL('../../skills-lock.json', import.meta.url), 'utf8'));
  expect(RESEARCH_INSTRUCTION_PIN).not.toBe(`sha256:${String(lock.skills.research.computedHash)}`);
});
