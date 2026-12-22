// SPDX-License-Identifier: AGPL-3.0-only

/** Read domains carried by the existing content-free Realtime transport. */
export const LIVE_DOMAINS = [
  'clients',
  'services',
  'docs',
  'settings',
  'access',
  'people',
  'account',
  'timing',
  'secrets',
  'automation',
  'connections',
  'operations',
  'finance',
  'allowance',
  'corrections',
  'agents',
  'agent-history',
] as const;

const SCOPED_DOMAIN =
  /^(client|questionnaire|client-login|review|agent-conversation):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function isLiveDomain(topic: string): boolean {
  return LIVE_DOMAINS.some((name) => name === topic) || SCOPED_DOMAIN.test(topic);
}
