// SPDX-License-Identifier: AGPL-3.0-only
import { conversationModelsOf } from '../../core-connectors/src/conversation-models.ts';
import { MALFORMED } from './broker-fault.ts';
import type { Settlement } from './broker-settle.ts';

/** A provider's offered choice, or its default when no model was named. */
export function offeredModel(provider: string, requested: string | undefined): string | undefined {
  const models = conversationModelsOf(provider);
  return requested === undefined
    ? models[0]?.id
    : models.find((model) => model.id === requested)?.id;
}

/** An answer from an unnamed or different model cannot settle the requested call. */
export function fromModel(settlement: Settlement, model: string): Settlement {
  return settlement.kind === 'priced' && settlement.answer.model !== model
    ? { kind: 'unknown', ...MALFORMED }
    : settlement;
}
