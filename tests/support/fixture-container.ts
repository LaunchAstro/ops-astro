// SPDX-License-Identifier: AGPL-3.0-only
//
// The fixture's Postgres container, for a container suite
// (tests/ci/container-suites.json) that runs `docker exec` in it. Its name is
// FIXTURE_PG_CONTAINER, which CI's database jobs and nightly set. A suite run
// against a database without it refuses to start, in one sentence, before its
// first test; without that it ran `docker exec` on an empty name and reported
// the failure as the behaviour it tests (#2659: S0-5's lock order, twice).
// tests/ci/container-suites-name-their-container.test.ts keeps every
// container suite that uses the variable on this module.

type Environment = Readonly<Record<string, string | undefined>>;

/** What a container suite says when it will not start. */
export const CONTAINER_UNSET =
  'container suite: FIXTURE_PG_CONTAINER is unset; run it through the container step';

/** The fixture container's name; refuses when it is unset or blank. */
export function fixtureContainer(environment: Environment = process.env): string {
  const name = environment['FIXTURE_PG_CONTAINER'];
  if (name === undefined || name.trim() === '') throw new Error(CONTAINER_UNSET);
  return name;
}

/**
 * Called at a container suite's top: refuses to start when the suite will run
 * against a database (DATABASE_ADMIN_URL or DATABASE_URL, not empty: the rule
 * `databaseUrlFromEnvironment` keeps) with no container named. With no
 * database the suite skips on its own terms, as before, so a run with neither
 * is untouched.
 */
export function refuseWithoutFixtureContainer(environment: Environment = process.env): void {
  const database = environment['DATABASE_ADMIN_URL'] ?? environment['DATABASE_URL'];
  if (database !== undefined && database !== '') fixtureContainer(environment);
}
