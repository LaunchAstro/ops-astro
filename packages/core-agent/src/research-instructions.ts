// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import pin from '../research/pin.json' with { type: 'json' };
import { researchDigest, type ResearchParts } from './research-pin.ts';

export const RESEARCH_INSTRUCTION_PIN: string = pin.digest;
export const RESEARCH_TOOL_NAMES: readonly string[] = Object.freeze([
  'search',
  'read',
  'post_summary',
]);
export interface ResearchInstructions {
  readonly digest: string;
  readonly system: string;
  readonly tools: readonly string[];
}
export type ResearchInstructionResult =
  | { readonly ok: true; readonly instructions: ResearchInstructions }
  | { readonly ok: false; readonly code: 'RESEARCH_PIN_MISMATCH' | 'RESEARCH_TOOLS_INVALID' };

const MISMATCH = { ok: false, code: 'RESEARCH_PIN_MISMATCH' } as const;

/** Expected is the reviewed release pin, supplied by the server, never an agent operand. */
export function checkResearchInstructions(
  parts: ResearchParts,
  expected: string,
): ResearchInstructionResult {
  if (
    parts.upstream.byteLength > 65536 ||
    parts.prompt.byteLength > 65536 ||
    parts.tools.byteLength > 1024 ||
    researchDigest(parts) !== expected
  )
    return MISMATCH;
  try {
    const decode = new TextDecoder('utf8', { fatal: true });
    const upstream = decode.decode(parts.upstream);
    const prompt = decode.decode(parts.prompt);
    const tools: unknown = JSON.parse(decode.decode(parts.tools));
    if (
      !Array.isArray(tools) ||
      tools.length !== RESEARCH_TOOL_NAMES.length ||
      !tools.every((tool, at) => tool === RESEARCH_TOOL_NAMES[at])
    )
      return { ok: false, code: 'RESEARCH_TOOLS_INVALID' };
    return {
      ok: true,
      instructions: Object.freeze({
        digest: expected,
        system: `${upstream}\n${prompt}`,
        tools: Object.freeze([...RESEARCH_TOOL_NAMES]),
      }),
    };
  } catch {
    return MISMATCH;
  }
}

/** Fixed release assets only. A missing or changed byte refuses the whole bundle. */
export function loadResearchInstructions(): ResearchInstructionResult {
  try {
    if (pin.version !== 1) return MISMATCH;
    return checkResearchInstructions(
      {
        upstream: readFileSync(new URL('../research/upstream.txt', import.meta.url)),
        prompt: readFileSync(new URL('../research/run.txt', import.meta.url)),
        tools: readFileSync(new URL('../research/tools.json', import.meta.url)),
      },
      RESEARCH_INSTRUCTION_PIN,
    );
  } catch {
    return MISMATCH;
  }
}
