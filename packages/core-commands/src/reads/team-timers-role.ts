// SPDX-License-Identifier: AGPL-3.0-only
//
// Owner decision Q77: owners and admins of the business see everyone's
// running timers and who is timing what now; staff do not. One rule for the
// `time.team` read and the `timing` live topic.

const SEES_TEAM_TIMERS: ReadonlySet<string> = new Set(['owner', 'admin']);

export function seesTeamTimers(roleKey: string | null): boolean {
  return roleKey !== null && SEES_TEAM_TIMERS.has(roleKey);
}
