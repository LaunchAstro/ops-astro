// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { modelBindingInput } from '../../scripts/ops/agent-model-binding.ts';
import { adminAddress, PRODUCTION, STAGING } from './production-bootstrap.fixture.ts';

const env = {
  STAGING_PROJECT_REF: STAGING,
  PRODUCTION_PROJECT_REF: PRODUCTION,
  DATABASE_ADMIN_URL: adminAddress(STAGING),
  DATABASE_URL: adminAddress(STAGING),
  GOTRUE_URL: `https://${STAGING}.supabase.co/auth/v1`,
};
const agent = randomUUID();
const bind = ['bind', '--agent', agent, '--provider', 'claude'];

describe('agent model binding input', () => {
  it('accepts the two declared providers and a revocation without a provider', () => {
    expect(modelBindingInput(env, bind)).toEqual({ agentId: agent, provider: 'claude' });
    expect(modelBindingInput(env, [...bind.slice(0, -1), 'chatgpt'])).toEqual({
      agentId: agent,
      provider: 'chatgpt',
    });
    expect(modelBindingInput(env, ['revoke', '--agent', agent])).toEqual({
      agentId: agent,
      provider: null,
    });
  });

  it.each([
    [...bind.slice(0, -1), 'replay'],
    [...bind.slice(0, -1), 'openrouter'],
    [...bind, '--operator', randomUUID()],
    [...bind, '--actor-id', randomUUID()],
    ['revoke', '--agent', agent, '--provider', 'claude'],
    ['bind', '--agent', agent],
    ['bind', '--agent', 'not-an-id', '--provider', 'claude'],
  ])('refuses unsupported or caller-supplied identity operands %j', (...args) => {
    expect(() => modelBindingInput(env, args)).toThrow();
  });

  it('refuses mixed projects, plaintext and production without its explicit flag', () => {
    expect(() =>
      modelBindingInput({ ...env, DATABASE_URL: adminAddress(PRODUCTION) }, bind),
    ).toThrow();
    expect(() =>
      modelBindingInput({ ...env, DATABASE_URL: adminAddress(STAGING, '?sslmode=disable') }, bind),
    ).toThrow();
    const production = {
      ...env,
      DATABASE_ADMIN_URL: adminAddress(PRODUCTION),
      DATABASE_URL: adminAddress(PRODUCTION),
      GOTRUE_URL: `https://${PRODUCTION}.supabase.co/auth/v1`,
    };
    expect(() => modelBindingInput(production, bind)).toThrow();
    expect(modelBindingInput(production, [...bind, '--production']).provider).toBe('claude');
  });
});
