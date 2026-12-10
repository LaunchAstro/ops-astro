// SPDX-License-Identifier: AGPL-3.0-only
import {
  connectorRelease,
  registerOperation,
  type OperationRegistration,
  type ConnectorDefinition,
} from './catalogue.ts';

export const BRAVE_HOST = 'api.search.brave.com';
export const RESEARCH_PRICE: { readonly currency: 'USD'; readonly microUsd: number } =
  Object.freeze({ currency: 'USD' as const, microUsd: 5000 });
export type ResearchOperation = 'research.search' | 'research.context';
function declaration(name: ResearchOperation): OperationRegistration {
  const connector: ConnectorDefinition = {
    host: BRAVE_HOST,
    method: 'GET',
    pathTemplate: name === 'research.search' ? '/res/v1/web/search' : '/res/v1/llm/context',
    bodyParams:
      name === 'research.search'
        ? ['q', 'count', 'text_decorations', 'extra_snippets']
        : ['q', 'maximum_number_of_tokens', 'maximum_number_of_urls', 'enable_local'],
    answerShape: name === 'research.search' ? 'brave_web' : 'brave_context',
    redirects: 'none',
    responseSchema: {},
    refusalProofs: {},
    maxResponseBytes: 262_144,
    timeoutMs: 30_000,
    credential: 'brave',
  };
  return {
    connector,
    declaration: {
      operation_name: name,
      connector_release: connectorRelease(connector),
      effect_class: 'transitory',
      reversibility_strategy: 'R1',
      acknowledgement_semantics: 'completed',
      reconcile_mode: 'naturally_idempotent',
      reconcile_seam: { read_operation: 'none', reference: 'none' },
      nothing_happened_proof: [],
      credential_tier: 'T2',
      trust_class: 'isolated_connector',
      quota_class: {
        bucket: 'research_usd_millionths',
        scope: 'business',
        cost: RESEARCH_PRICE.microUsd,
      },
      data_flow_labels: ['web_text'],
    },
  };
}
export const RESEARCH_OPERATIONS: readonly OperationRegistration[] = Object.freeze([
  declaration('research.search'),
  declaration('research.context'),
]);
export function researchOperation(name: unknown): OperationRegistration | undefined {
  const found = RESEARCH_OPERATIONS.find((one) => one.declaration.operation_name === name);
  return found !== undefined && registerOperation(found).ok ? found : undefined;
}
