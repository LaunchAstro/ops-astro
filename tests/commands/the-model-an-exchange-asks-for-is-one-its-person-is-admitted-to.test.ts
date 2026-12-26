// SPDX-License-Identifier: AGPL-3.0-only
//
// The model an exchange asks for is asked again before any call (CS-7.30): the
// one chosen while this person is still admitted to it, null (refused) once
// they are not, and the default only where none was chosen, never in place of a
// choice that is refused. A plan model is asked for only by the owner, only on
// an exchange that answers on Ollama, and not once the plan refused it.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHATGPT_PLAN_PROVIDER,
  conversationModelsOf,
  CONVERSATION_ANSWER,
  HERMES_MODEL,
  OLLAMA_PROVIDER,
  OPENROUTER_PROVIDER,
} from '../../packages/core-connectors/src/index.ts';
import { askedModel } from '../../packages/core-commands/src/commands/conversation-model.ts';
import type { Session, TenantQuery } from '../../packages/core-records/src/index.ts';

const businessId = randomUUID();
const personId = randomUUID();
const conversationId = randomUUID();

const first = (provider: string): string => {
  const id = conversationModelsOf(provider)[0]?.id;
  if (id === undefined) throw new Error(`no model on ${provider}`);
  return id;
};
const PLAN = first(CHATGPT_PLAN_PROVIDER);
const PAID = first(OPENROUTER_PROVIDER);

/** The choice that stands for a conversation this person does not have. */
const NOT_THEIRS = 'no such conversation';

/** A conversation on no task holding this choice, or none. `refused` is what the plan refused. */
const tx = (model: string | null, refused: readonly string[] = []): TenantQuery =>
  ({
    businessId,
    query: async (sql: string) => {
      if (sql.includes('from conversations')) {
        return await Promise.resolve(
          model === NOT_THEIRS
            ? []
            : [{ model_id: model, scope_record_id: null, page_address: null }],
        );
      }
      if (sql.includes('public.model_calls')) {
        return await Promise.resolve(refused.map((id) => ({ model_id: id })));
      }
      return await Promise.reject(new Error(`asked the database: ${sql}`));
    },
  }) as unknown as TenantQuery;

const as = (roleKey: string): Session =>
  ({ personId, actorId: randomUUID(), roleKey }) as unknown as Session;

const asked = async (
  model: string | null,
  { role = 'owner', provider = OLLAMA_PROVIDER, refused = [] as readonly string[] } = {},
): Promise<string | undefined | null> =>
  await askedModel(tx(model, refused), as(role), conversationId, provider);

beforeEach(() => {
  vi.stubEnv('OPS_AGENT_PROVIDER', 'ollama');
  vi.stubEnv('MODEL_BROKER_CARRIER', 'carrier');
  vi.stubEnv('MODEL_BROKER_ROUTES', JSON.stringify([{ provider: CHATGPT_PLAN_PROVIDER }]));
  vi.stubEnv('OPS_OUTSIDE_PROVIDER', '');
  vi.stubEnv('OPS_OUTSIDE_MODEL_PEOPLE', '');
  vi.stubEnv('OPS_HERMES_PEOPLE', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the model an exchange asks for', () => {
  it('is the install’s default where none was chosen, and none for a conversation that is not theirs', async () => {
    expect(await asked(null)).toBe(first(OLLAMA_PROVIDER));
    expect(await asked(NOT_THEIRS)).toBeNull();
  });

  it('is a plan model for the owner on Ollama alone, and not once the plan refused it', async () => {
    expect(await asked(PLAN)).toBe(PLAN);
    expect(await asked(PLAN, { role: 'member' })).toBeNull();
    expect(await asked(PLAN, { provider: CONVERSATION_ANSWER.provider })).toBeNull();
    expect(await asked(PLAN, { refused: [PLAN] })).toBeNull();
    vi.stubEnv('MODEL_BROKER_CARRIER', '');
    expect(await asked(PLAN)).toBeNull();
  });

  it('is a paid model, or Hermes Agent, only for a person on that model’s own list', async () => {
    const listed = `${businessId}:${personId}`;
    expect(await asked(PAID)).toBeNull();
    expect(await asked(HERMES_MODEL)).toBeNull();
    vi.stubEnv('OPS_OUTSIDE_PROVIDER', OPENROUTER_PROVIDER);
    vi.stubEnv('OPS_OUTSIDE_MODEL_PEOPLE', listed);
    expect(await asked(PAID)).toBe(PAID);
    expect(await asked(HERMES_MODEL)).toBeNull();
    vi.stubEnv('OPS_OUTSIDE_PROVIDER', '');
    vi.stubEnv('OPS_HERMES_PEOPLE', listed);
    expect(await asked(HERMES_MODEL)).toBe(HERMES_MODEL);
    expect(await asked(PAID)).toBeNull();
  });
});
