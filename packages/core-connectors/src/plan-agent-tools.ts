// SPDX-License-Identifier: AGPL-3.0-only
// Connectors cannot import wire or records. Parity tests pin these schemas to the broker.
import { canonicalPayload } from '../../core-digest/src/index.ts';
import type { PlanTool } from './chatgpt-plan.ts';

type Kind = 'text' | 'uuid' | 'name' | 'title' | 'body' | 'version';
interface AgentTool {
  readonly plan: string;
  readonly description: string;
  readonly required: Readonly<Record<string, Kind>>;
  readonly optional?: Readonly<Record<string, Kind>>;
}
export const PLAN_AGENT_TOOLS: ReadonlyMap<string, AgentTool> = new Map([
  [
    'task.read',
    {
      plan: 'task_read',
      description: 'Read this task as it stands now.',
      required: { taskId: 'text' },
    },
  ],
  [
    'live_correction.request',
    {
      plan: 'live_correction_request',
      description:
        "Ask for one word on the business's own live page to be replaced by another. A person reviews it.",
      required: { taskId: 'text', page: 'text', word: 'text', replacement: 'text' },
    },
  ],
  [
    'docs.tree',
    { plan: 'docs_tree', description: 'Read the Docs folders and page titles.', required: {} },
  ],
  [
    'docs.page',
    { plan: 'docs_page', description: 'Read a Docs page.', required: { pageId: 'uuid' } },
  ],
  [
    'docs.create_folder',
    {
      plan: 'docs_create_folder',
      description: 'Create a Docs folder.',
      required: { name: 'name' },
      optional: { parentId: 'uuid' },
    },
  ],
  [
    'docs.create_page',
    {
      plan: 'docs_create_page',
      description: 'Create a Docs page.',
      required: { folderId: 'uuid', title: 'title', body: 'body' },
    },
  ],
  [
    'docs.update_page',
    {
      plan: 'docs_update_page',
      description: 'Update a Docs page at its current version.',
      required: { pageId: 'uuid', expectedVersion: 'version' },
      optional: { title: 'title', body: 'body', folderId: 'uuid' },
    },
  ],
]);

/** Strict Responses schemas require every property. Null represents an omitted optional operand. */
export function planToolOf(tool: AgentTool): PlanTool {
  const properties = Object.fromEntries([
    ...Object.entries(tool.required).map(([key, kind]) => [
      key,
      { type: kind === 'version' ? 'integer' : 'string' },
    ]),
    ...Object.keys(tool.optional ?? {}).map((key) => [key, { type: ['string', 'null'] }]),
  ]);
  return {
    name: tool.plan,
    description: tool.description,
    parameters: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// oxlint-disable-next-line no-control-regex -- Docs rejects control characters in names and titles
const CONTROL = /[\u0000-\u001F\u007F]/u;
const SPLIT = /[\uD800-\uDFFF]/u;
function kept(kind: Kind, value: unknown): boolean {
  if (kind === 'version')
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
  if (typeof value !== 'string') return false;
  switch (kind) {
    case 'uuid':
      return UUID.test(value);
    case 'text':
      return value.length > 0 && value.length <= 4096;
    case 'body':
      return value.length <= 200_000 && !value.includes('\u0000') && !SPLIT.test(value);
    case 'name':
    case 'title':
      return (
        value.trim().length > 0 &&
        value.trim().length <= (kind === 'name' ? 120 : 200) &&
        !CONTROL.test(value.trim()) &&
        !SPLIT.test(value.trim())
      );
  }
}

/** Remove nullable optional operands, then enforce the broker's canonical argument shape and byte cap. */
export function planArgumentsOf(
  text: string,
  tool: AgentTool,
): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const args: Record<string, unknown> = {};
  for (const [key, operand] of Object.entries(value)) {
    const required = Object.hasOwn(tool.required, key) ? tool.required[key] : undefined;
    const optional =
      tool.optional !== undefined && Object.hasOwn(tool.optional, key)
        ? tool.optional[key]
        : undefined;
    const kind = required ?? optional;
    if (kind === undefined) return undefined;
    if (optional !== undefined && operand === null) continue;
    if (!kept(kind, operand)) return undefined;
    args[key] = operand;
  }
  if (!Object.keys(tool.required).every((key) => Object.hasOwn(args, key))) return undefined;
  if (
    tool.plan === 'docs_update_page' &&
    !Object.keys(tool.optional ?? {}).some((key) => Object.hasOwn(args, key))
  )
    return undefined;
  return Buffer.byteLength(canonicalPayload(args), 'utf8') <= 16 * 1024 ? args : undefined;
}
