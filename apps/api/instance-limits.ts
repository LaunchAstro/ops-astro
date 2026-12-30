// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted function's agent quota (API-2): each instance counts in its own memory, so each holds
// the installation's limits divided by the deployment's instance ceiling (`function.ts`).

import { DEFAULT_AGENT_LIMITS, type AgentLimits, type Tiers } from './auth/agent-quota.ts';

/** The most instances the limits split across with at least one of each. */
const INSTANCES_MOST = Math.min(
  ...[
    DEFAULT_AGENT_LIMITS.requests,
    DEFAULT_AGENT_LIMITS.concurrent,
    DEFAULT_AGENT_LIMITS.exports,
  ].flatMap((all) => Object.values(all)),
  DEFAULT_AGENT_LIMITS.refused,
);
const INSTANCES_UNSET = INSTANCES_MOST;

/** The default limits split across the instance ceiling, rounded down. */
export function perInstance(setting: string | undefined): AgentLimits {
  const given = setting === undefined || setting === '' ? String(INSTANCES_UNSET) : setting;
  const instances = /^\d+$/u.test(given) ? Number(given) : 0;
  if (instances < 1) throw new Error('AGENT_QUOTA_INSTANCES is not a whole number of instances.');
  if (instances > INSTANCES_MOST) {
    throw new Error(
      `AGENT_QUOTA_INSTANCES is above ${INSTANCES_MOST}, the smallest agent limit, so a share would round up.`,
    );
  }
  const share = (limit: number): number => Math.floor(limit / instances);
  const tiers = (all: Tiers): Tiers => ({
    credential: share(all.credential),
    person: share(all.person),
    business: share(all.business),
  });
  const { requests, concurrent, exports, refused } = DEFAULT_AGENT_LIMITS;
  return {
    requests: tiers(requests),
    concurrent: tiers(concurrent),
    exports: tiers(exports),
    refused: share(refused),
  };
}
