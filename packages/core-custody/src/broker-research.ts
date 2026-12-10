// SPDX-License-Identifier: AGPL-3.0-only
import type { Custody, CustodyOutcome } from './custody.ts';
import { eligibleRoutes, type ModelRoute } from '../../core-connectors/src/data-class.ts';
import {
  researchOperation,
  RESEARCH_PRICE,
  type ResearchOperation,
} from '../../core-connectors/src/research.ts';
import type { WebResult } from './brave-answer.ts';

export interface ResearchRequest {
  readonly operation: ResearchOperation;
  readonly query: string;
  readonly tokenBudget?: number;
}
export type ResearchResult =
  | {
      readonly ok: true;
      readonly results: readonly WebResult[];
      readonly source: 'outside';
      readonly dataClass: 'web_text';
    }
  | { readonly ok: false; readonly code: ResearchRefusal };
export type ResearchRefusal =
  | 'OPERATION_NOT_CATALOGUED'
  | 'PARAMETER_INVALID'
  | 'LOCAL_MODEL_REQUIRED'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'BUDGET_UNAVAILABLE'
  | 'PROVIDER_REDIRECT_REFUSED'
  | 'PROVIDER_RESPONSE_OVERSIZED'
  | 'PROVIDER_RESPONSE_MALFORMED'
  | 'PROVIDER_CREDENTIAL_ECHOED'
  | 'PROVIDER_UNAVAILABLE';
export interface ResearchBroker {
  readonly custody: Pick<Custody, 'dispatch' | 'describe'>;
  readonly routes: readonly ModelRoute[];
  /** Bound to the calling business and run by the server, never supplied as a tool operand. */
  readonly reserve: (amount: typeof RESEARCH_PRICE) => Promise<boolean>;
  /** Fixed codes only. Neither queries nor provider text belong in durable records. */
  readonly record: (code: ResearchRefusal) => void;
}
function valid(request: ResearchRequest): boolean {
  return (
    Object.keys(request).every((key) => ['operation', 'query', 'tokenBudget'].includes(key)) &&
    typeof request.query === 'string' &&
    request.query.trim().length > 0 &&
    request.query.length <= 200 &&
    new URLSearchParams({ q: request.query }).toString().length <= 770 &&
    request.query.trim().split(/\s+/u).length <= 50 &&
    Array.from(request.query).every(
      (char) =>
        (char.codePointAt(0) ?? 0) >= 32 &&
        char.codePointAt(0) !== 127 &&
        ((char.codePointAt(0) ?? 0) < 0xd800 || (char.codePointAt(0) ?? 0) > 0xdfff),
    ) &&
    (request.operation !== 'research.context' ||
      (Number.isSafeInteger(request.tokenBudget) &&
        (request.tokenBudget ?? 0) >= 1024 &&
        (request.tokenBudget ?? 0) <= 32768))
  );
}
function fault(outcome: CustodyOutcome): ResearchRefusal | undefined {
  if (outcome.kind === 'withheld')
    return outcome.reason === 'echoed'
      ? 'PROVIDER_CREDENTIAL_ECHOED'
      : 'PROVIDER_RESPONSE_MALFORMED';
  if (outcome.kind !== 'answered') return 'PROVIDER_UNAVAILABLE';
  if (outcome.outbound.ok) return undefined;
  if (outcome.outbound.fault === 'redirect') return 'PROVIDER_REDIRECT_REFUSED';
  if (outcome.outbound.fault === 'too_large') return 'PROVIDER_RESPONSE_OVERSIZED';
  return 'PROVIDER_UNAVAILABLE';
}
/** Validates before reserving. A sent request keeps its reservation even when the answer is hostile. */
export async function callResearch(
  request: ResearchRequest,
  broker: ResearchBroker,
): Promise<ResearchResult> {
  const refuse = (code: ResearchRefusal): ResearchResult => {
    broker.record(code);
    return { ok: false, code };
  };
  const operation = researchOperation(request.operation);
  if (operation === undefined) return refuse('OPERATION_NOT_CATALOGUED');
  if (!valid(request)) return refuse('PARAMETER_INVALID');
  const route = eligibleRoutes(
    { web: 'web_text' },
    [{ name: 'web', source: 'outside' }],
    broker.routes,
  );
  if (!route.ok) return refuse('LOCAL_MODEL_REQUIRED');
  let ready: boolean;
  try {
    const held = await broker.custody.describe('brave', 'brave');
    if (held === null || held.credentialKind !== 'api_key') return refuse('CREDENTIAL_UNAVAILABLE');
    ready = await broker.reserve(RESEARCH_PRICE);
  } catch {
    return refuse('BUDGET_UNAVAILABLE');
  }
  if (!ready) return refuse('BUDGET_UNAVAILABLE');
  let outcome: CustodyOutcome;
  try {
    outcome = await broker.custody.dispatch('brave', {
      destination: 'brave',
      path: `${operation.connector.pathTemplate}?${parameters(request)}`,
      method: 'GET',
      body: '',
      timeoutMs: operation.connector.timeoutMs,
      maxResponseBytes: operation.connector.maxResponseBytes,
    });
  } catch {
    return refuse('PROVIDER_UNAVAILABLE');
  }
  const code = fault(outcome);
  if (code !== undefined) return refuse(code);
  if (outcome.kind !== 'answered' || !outcome.outbound.ok) return refuse('PROVIDER_UNAVAILABLE');
  // Custody alone validates and numbers these rows before they cross IPC.
  try {
    const results = JSON.parse(outcome.outbound.body) as WebResult[];
    return { ok: true, results, source: 'outside', dataClass: 'web_text' };
  } catch {
    return refuse('PROVIDER_RESPONSE_MALFORMED');
  }
}

function parameters(request: ResearchRequest): string {
  const params = new URLSearchParams({ q: request.query });
  if (request.operation === 'research.search') {
    params.set('count', '10');
    params.set('text_decorations', 'false');
    params.set('extra_snippets', 'false');
  } else {
    params.set('maximum_number_of_tokens', String(request.tokenBudget));
    params.set('maximum_number_of_urls', '10');
    params.set('enable_local', 'false');
  }
  return params.toString();
}
