// SPDX-License-Identifier: AGPL-3.0-only
//
// A container suite run against a database without FIXTURE_PG_CONTAINER named
// refuses to start, in one plain sentence, rather than running a `docker exec`
// on an empty name and reporting that as the behaviour it tests (#2659: S0-5's
// lock order read red twice from how it was run).

import { describe, expect, it } from 'vitest';
import {
  CONTAINER_UNSET,
  fixtureContainer,
  refuseWithoutFixtureContainer,
} from './fixture-container.ts';

const DATABASE_URL = 'postgres://app@127.0.0.1:5432/ops_astro';

describe('fixtureContainer', () => {
  it('names the container when it is set', () => {
    expect(fixtureContainer({ FIXTURE_PG_CONTAINER: 'oa-pg-1' })).toBe('oa-pg-1');
  });

  it.each([
    ['unset', {}],
    ['empty', { FIXTURE_PG_CONTAINER: '' }],
    ['blank', { FIXTURE_PG_CONTAINER: '  ' }],
  ])('refuses, in the one sentence, when it is %s', (_how, env) => {
    expect(() => fixtureContainer(env)).toThrow(CONTAINER_UNSET);
  });
});

describe('refuseWithoutFixtureContainer', () => {
  it('refuses a suite that will run against a database with no container named', () => {
    expect(() => refuseWithoutFixtureContainer({ DATABASE_URL })).toThrow(CONTAINER_UNSET);
    expect(() => refuseWithoutFixtureContainer({ DATABASE_ADMIN_URL: DATABASE_URL })).toThrow(
      CONTAINER_UNSET,
    );
  });

  it('lets it start when the container is named', () => {
    expect(() =>
      refuseWithoutFixtureContainer({ DATABASE_URL, FIXTURE_PG_CONTAINER: 'oa-pg-1' }),
    ).not.toThrow();
  });

  it('leaves a suite with no database alone: it skips on its own terms, as before', () => {
    expect(() => refuseWithoutFixtureContainer({})).not.toThrow();
    expect(() => refuseWithoutFixtureContainer({ DATABASE_URL: '' })).not.toThrow();
  });

  it('says what to do', () => {
    expect(CONTAINER_UNSET).toBe(
      'container suite: FIXTURE_PG_CONTAINER is unset; run it through the container step',
    );
  });
});
