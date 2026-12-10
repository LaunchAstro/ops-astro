// SPDX-License-Identifier: AGPL-3.0-only
import type { Custody } from './custody.ts';
import type { ModelRoute } from '../../core-connectors/src/data-class.ts';

export interface ResearchRequest {
  readonly operation: 'research.search' | 'research.context';
  readonly query: string;
  readonly tokenBudget?: number;
}
export interface ResearchResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly results?: readonly {
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly text: string;
  }[];
  readonly source?: 'outside';
}
export interface ResearchBroker {
  readonly custody: Pick<Custody, 'dispatch' | 'describe'>;
  readonly routes: readonly ModelRoute[];
  readonly reserve: (amount: {
    readonly currency: 'USD';
    readonly microUsd: number;
  }) => Promise<boolean>;
  readonly record: (code: string) => void;
}
export function callResearch(
  _request: ResearchRequest,
  _broker: ResearchBroker,
): Promise<ResearchResult> {
  return Promise.resolve({ ok: false, code: 'OPERATION_NOT_CATALOGUED' });
}
