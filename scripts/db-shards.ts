// SPDX-License-Identifier: AGPL-3.0-only
// Which named suites each `database conformance` shard runs.
//
// Run one after another the named suites took 40 to 50 minutes on a hosted
// runner, so ci.yml runs them as a matrix of shards, each against its own
// Postgres, and an aggregate job keeps the required check's name. The runner
// (`--shard i/n`) and tests/ci/db-shards.test.ts both take the split from
// here, so the test proves the split the job runs: every named suite in
// exactly one shard.
//
// tests/db/shard-plan.json holds two things. `seconds` is each run item's time
// from a hosted run; an item with no timing weighs the median of those that
// have one, so a suite added to the manifest is assigned without anyone
// editing the plan, and the timings only keep the balance. `parts` names the
// suites too long for one shard: such a suite runs as k items, `<path>#i/k`,
// each with SUITE_PART=i/k, and the suite registers only the cases `inPart`
// gives that part, so every case still runs once, in one part.
//
// The isolation suites are named suites too, and the `isolation tests` shards
// run them (scripts/ci-shards.ts), so ci.yml's `database conformance` shards
// split the rest (`databaseItems`, the runner's --without-isolation) and a
// merge group runs every item once. The `database conformance` aggregate waits
// on both matrices. A run with no isolation shards beside it (the nightly
// look-ahead) splits every item.
//
// `together` lists groups of suites that must not run beside each other: each
// group is weighed as one unit and placed whole in one shard, where the runner
// takes its items one after another. The eight staging-reset suites, which each
// run a full staging reset, are the first (they failed together under load
// when spread across shards running side by side, and passed alone).

import { readFileSync } from 'node:fs';

export interface Part {
  readonly index: number;
  readonly count: number;
}

/** "i/n" to { index, count }, refusing anything that is not 1 <= i <= n. */
export const parseShard = (text: string | undefined, what = '--shard'): Part => {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(String(text));
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (match === null || index > count) {
    throw new Error(`${what} takes i/n with 1 <= i <= n, not "${String(text)}"`);
  }
  return { index, count };
};

/** The plan: suites run in parts, and the recorded seconds per run item. */
export const readPlan = (
  path: string | URL,
): {
  parts: Record<string, number>;
  seconds: Record<string, number>;
  together: string[][];
} => {
  const plan = JSON.parse(readFileSync(path, 'utf8')) as {
    parts?: Record<string, number>;
    seconds?: Record<string, number>;
    together?: string[][];
  };
  return { parts: plan.parts ?? {}, seconds: plan.seconds ?? {}, together: plan.together ?? [] };
};

/** The run items: each named suite, or its k parts when the plan splits it. */
export const planItems = (
  named: readonly string[],
  parts: Readonly<Record<string, number>>,
): string[] =>
  named.flatMap((suite) => {
    if (!Object.hasOwn(parts, suite)) return [suite];
    const count = parts[suite] ?? 0;
    if (!Number.isInteger(count) || count < 2) {
      throw new Error(`shard plan: ${suite} has ${String(count)} parts; a split needs 2 or more`);
    }
    return Array.from({ length: count }, (_, i) => `${suite}#${String(i + 1)}/${String(count)}`);
  });

/** The run items the `database conformance` shards split: every item but an isolation suite's. */
export const databaseItems = (items: readonly string[], isolation: readonly string[]): string[] => {
  const apart = new Set(isolation);
  return items.filter((item) => !apart.has(itemOf(item).suite));
};

/** A run item back to its suite path and, for a part, its "i/k". */
export const itemOf = (item: string): { suite: string; part: string | undefined } => {
  const [suite = '', part] = item.split('#');
  return { suite, part };
};

/** The part a suite is running as: SUITE_PART, or the whole suite when unset. */
export const suitePart = (text: string | undefined): Part =>
  text === undefined || text === '' ? { index: 1, count: 1 } : parseShard(text, 'SUITE_PART');

/** Whether the case at this index belongs to the part. */
export const inPart = (index: number, part: Part): boolean => index % part.count === part.index - 1;

/** Each run item's weight in the split: its recorded seconds, or the median of the timed items when it has none. */
export const shardWeight = (
  seconds: Readonly<Record<string, number>>,
): ((item: string) => number) => {
  const known = Object.values(seconds)
    .filter((n) => typeof n === 'number' && n > 0)
    .toSorted((a, b) => a - b);
  const fallback = known[Math.floor(known.length / 2)] ?? 1;
  return (item) => {
    const n = Object.hasOwn(seconds, item) ? seconds[item] : undefined;
    return typeof n === 'number' && n > 0 ? n : fallback;
  };
};

/**
 * The run items split into `count` shards: longest first onto the shard
 * with the least time so far, the lower shard on a tie. A `together` group's
 * items (a suite, or all its parts) are weighed as one unit and placed whole;
 * a group member that is not a run item is ignored. Each shard keeps the
 * manifest's order, and the result depends only on its inputs, so every shard
 * of a run computes the same split.
 */
export const assignShards = (
  items: readonly string[],
  seconds: Readonly<Record<string, number>>,
  count: number,
  together: readonly (readonly string[])[] = [],
): string[][] => {
  const weight = shardWeight(seconds);
  const groupOf = new Map<string, number>();
  together.forEach((group, g) => {
    for (const suite of group) groupOf.set(suite, g);
  });
  type Unit = { index: number; weight: number; members: { item: string; index: number }[] };
  const units: Unit[] = [];
  const unitOfGroup = new Map<number, Unit>();
  items.forEach((item, index) => {
    const g = groupOf.get(itemOf(item).suite);
    const held = g === undefined ? undefined : unitOfGroup.get(g);
    if (held !== undefined) {
      held.weight += weight(item);
      held.members.push({ item, index });
      return;
    }
    const unit = { index, weight: weight(item), members: [{ item, index }] };
    units.push(unit);
    if (g !== undefined) unitOfGroup.set(g, unit);
  });
  const weighed = units.toSorted((a, b) => b.weight - a.weight || a.index - b.index);
  const shards = Array.from({ length: count }, () => ({
    load: 0,
    items: [] as { item: string; index: number }[],
  }));
  for (const unit of weighed) {
    const least = shards.reduce((best, shard) => (shard.load < best.load ? shard : best));
    least.load += unit.weight;
    least.items.push(...unit.members);
  }
  return shards.map((shard) =>
    shard.items.toSorted((a, b) => a.index - b.index).map((entry) => entry.item),
  );
};
