// SPDX-License-Identifier: AGPL-3.0-only
//
// Which project a database address belongs to, asked of the check itself
// (`databaseProject`): production's first set-up and logins, the agent logins
// and the security scan's login refuse another project's address by it. A login
// naming a project is no pass. Only a project's own direct host, or Supabase's
// pooler in Sydney with a one-dot login, names one; every other address is
// refused by setting name, with nothing of the address in the refusal.
//
// And the other thing the agent logins ask of that file: which sign-in the
// provider already holds for an address, read from its list page by page
// (`listedId`), to the end, and no further than a short page or one that
// repeats the page before.

import { describe, expect, it } from 'vitest';
import {
  databaseProject,
  listedId,
  projectRefs,
  Refusal,
} from '../../scripts/ops/staging-reset.ts';

const STAGING = 'abcdefghijklmnopqrst';
const PRODUCTION = 'zyxwvutsrqponmlkjihg';
const POOLER = 'aws-0-ap-southeast-2.pooler.supabase.com';
const at = (user: string, host: string): string =>
  `postgres://${user}:example@${host}:5432/postgres`;
const project = (address: string): string => databaseProject('DATABASE_ADMIN_URL', address);

/** The refusal of one address: named by setting, and carrying nothing of the address. */
function refusalOf(address: string): string {
  try {
    project(address);
  } catch (error) {
    expect(error, address).toBeInstanceOf(Refusal);
    const { message } = error as Refusal;
    for (const part of [STAGING, PRODUCTION, 'supabase.co', 'example'])
      expect(message, address).not.toContain(part);
    return message;
  }
  return 'accepted';
}

describe('the project a database address belongs to', () => {
  it("is read from a project's direct host and from its pooler login in Sydney", () => {
    for (const ref of [STAGING, PRODUCTION]) {
      expect(project(at('postgres', `db.${ref}.supabase.co`))).toBe(ref);
      expect(project(at(`postgres.${ref}`, `db.${ref}.supabase.co`))).toBe(ref);
      expect(project(at(`postgres.${ref}`, POOLER))).toBe(ref);
      expect(project(at(`postgres.${ref}`, 'aws-1-ap-southeast-2.pooler.supabase.com'))).toBe(ref);
    }
  });

  it('is refused for another host, another region, a look-alike or a two-dot login, whatever the login says', () => {
    for (const [user, host] of [
      [`postgres.${STAGING}`, 'db.example.test'],
      [`postgres.${STAGING}`, '127.0.0.1'],
      [`postgres.${STAGING}`, 'aws-0-us-east-1.pooler.supabase.com'],
      [`postgres.${STAGING}`, `${POOLER}.`],
      [`postgres.${STAGING}`, `${POOLER}.example.test`],
      [`postgres.${STAGING}`, `db.${STAGING}.supabase.co.example.test`],
      [`postgres.${STAGING}`, `${STAGING}.supabase.co`],
      [`x.${PRODUCTION}.${STAGING}`, POOLER],
      [`postgres.${PRODUCTION}`, `db.${STAGING}.supabase.co`],
      ['postgres', POOLER],
    ])
      expect(refusalOf(at(user!, host!)), host).toMatch(/^DATABASE_ADMIN_URL /u);
  });

  it('is refused for no host, a list of hosts, a host or login named again, and a login no decoder reads', () => {
    const own = at(`postgres.${STAGING}`, POOLER);
    const other = `db.${PRODUCTION}.supabase.co`;
    for (const address of [
      own.replace(/@[^/]+\//u, '@/'),
      own.replace(/@([^/]+)\//u, `@${other},$1/`),
      `${own}?host=${other}`,
      `${own}?hostaddr=127.0.0.1`,
      `${own}?port=5433`,
      `${own}?user=postgres.${PRODUCTION}`,
      `${own}?%75ser=postgres.${PRODUCTION}`,
      at(`%zz.${STAGING}`, POOLER),
      own.replace('postgres://', 'https://'),
      '',
    ])
      expect(refusalOf(address), address).toMatch(/^DATABASE_ADMIN_URL /u);
  });
});

it("a run refuses a malformed project reference, and one that is the other environment's", () => {
  expect(() => projectRefs({ STAGING_PROJECT_REF: 'Not-A-Ref' }, false)).toThrow(
    'STAGING_PROJECT_REF is not a project reference',
  );
  const same = { STAGING_PROJECT_REF: STAGING, PRODUCTION_PROJECT_REF: STAGING };
  expect(() => projectRefs(same, false)).toThrow("STAGING_PROJECT_REF is production's");
  expect(() => projectRefs(same, true)).toThrow("PRODUCTION_PROJECT_REF is staging's");
});

interface User {
  readonly id: string;
  readonly email: string;
}

const WANTED: User = { id: 'wanted', email: 'wanted@example.test' };
const others = (count: number): User[] =>
  Array.from({ length: count }, (_, n) => ({
    id: `other-${String(n)}`,
    email: `other-${String(n)}@example.test`,
  }));

/** The provider's list, `per_page` at a time, and the pages it was asked for. */
function provider(users: readonly User[], pageShown = (page: number): number => page) {
  const asked: number[] = [];
  const call = (path: string, method: string): Promise<{ body: unknown }> => {
    const { pathname, searchParams } = new URL(path, 'http://provider.invalid');
    expect(`${method} ${pathname}`).toBe('GET /admin/users');
    const page = Number(searchParams.get('page'));
    const size = Number(searchParams.get('per_page'));
    asked.push(page);
    if (asked.length > 100) throw new Error('the search does not end');
    const start = (pageShown(page) - 1) * size;
    return Promise.resolve({ body: { users: users.slice(start, start + size) } });
  };
  return { call, asked };
}

it('a sign-in after fifty full pages is found, on the fifty-first', async () => {
  const { call, asked } = provider([...others(10_000), WANTED]);
  expect(await listedId(call, WANTED.email)).toBe(WANTED.id);
  expect(asked).toHaveLength(51);
});

it('a sign-in the list does not hold is searched for to the short page, and no further', async () => {
  const { call, asked } = provider(others(401));
  expect(await listedId(call, WANTED.email)).toBeUndefined();
  expect(asked).toEqual([1, 2, 3]);
});

it('a list that answers every page with the first ends the search', async () => {
  const { call, asked } = provider(others(400), () => 1);
  expect(await listedId(call, WANTED.email)).toBeUndefined();
  expect(asked).toEqual([1, 2]);
});
