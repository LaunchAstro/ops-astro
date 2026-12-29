// SPDX-License-Identifier: AGPL-3.0-only
//
// Cells of one command on one surface share one piece of valid work. Making that work is
// most of what a D06 cell costs, and a refused request writes nothing, so the same work
// serves the next field: the good request goes once in front of the group and once behind
// it, on the very work every field of the group was refused on.
//
// A group that goes red runs again cell by cell, each on work of its own, so the field at
// fault has a name. The second run never turns the red green.

// One run can miss two kinds of fault behind a neighbour: a field accepted only on work nobody
// was refused on yet shows in front of its group, and a field whose harm the next refusal puts
// right shows at the end of it. So each group begins one cell further on at each whole run, by
// the number the runner counts, and every cell stands first once and last once.

/** At most this many cells lean on one good request. */
export const GROUP_AT_MOST = 7;

/**
 * A cell's time limit, given what one cell alone may take: the last cell of a red group runs
 * every cell of the group again within its own time.
 */
export const cellLimit = (alone: number, turn: number | undefined): number =>
  turn === undefined ? alone : alone * (GROUP_AT_MOST + 1);

/**
 * The turn `D06_TURN` gives, or undefined without one. The runner counts its whole runs and
 * hands the next number on, so in as many whole runs as a group has cells each stands in front
 * once. Without a number nobody knows whose turn it is, and the suite runs its first form.
 */
export function turnGiven(text: string | undefined = process.env['D06_TURN']): number | undefined {
  if (text === undefined || text === '') return undefined;
  if (!/^\d{1,9}$/u.test(text)) throw new Error(`D06_TURN is not a count: ${text}`);
  return Number(text);
}

/**
 * The cells in groups of one key, first seen first; every cell once, in one group. Each group
 * begins `turn` cells further on and goes round.
 */
export function grouped<C>(
  cells: readonly C[],
  keyOf: (cell: C) => string,
  turn = 0,
  atMost: number = GROUP_AT_MOST,
): readonly (readonly C[])[] {
  const byKey = new Map<string, C[]>();
  for (const cell of cells) {
    const key = keyOf(cell);
    const same = byKey.get(key);
    if (same === undefined) byKey.set(key, [cell]);
    else same.push(cell);
  }
  return [...byKey.values()].flatMap((same) =>
    Array.from({ length: Math.ceil(same.length / atMost) }, (_, i) => {
      const group = same.slice(i * atMost, (i + 1) * atMost);
      const front = turn % group.length;
      return [...group.slice(front), ...group.slice(0, front)];
    }),
  );
}

/**
 * `list` in an order whose every `count`-th cell, from the first, is one part's share group by
 * group: each part keeps the very cells it had, for a suite that takes its share by index.
 */
export function dealtInGroups<C>(
  list: readonly C[],
  keyOf: (cell: C) => string,
  turn: number,
  count: number,
): readonly C[] {
  const shares = Array.from({ length: count }, (_, part) =>
    grouped(
      list.filter((__, i) => i % count === part),
      keyOf,
      turn,
    ).flat(),
  );
  return list.map((_, i) => shares[i % count]?.[Math.floor(i / count)] as C);
}

/** What a suite lends: each step throws when what it proves does not hold. */
export interface Steps<C, W> {
  /** The good request succeeds; answers fresh work, prepared the same way, for the group. */
  open(cell: C): Promise<W>;
  /** The field is refused on that work, and nothing is written. */
  refuse(cell: C, work: W): Promise<void>;
  /** The good request succeeds on the work every field was refused on. */
  close(cell: C, work: W): Promise<void>;
  /** The whole proof for one cell, on work of its own. */
  alone(cell: C): Promise<void>;
  /** The cell stands between two good requests that succeeded. */
  proved(cell: C): void;
  nameOf(cell: C): string;
  /** Prints the first fault before the group runs again, so a run cut off then still has it. */
  say(words: string): void;
}

interface Group<C, W> {
  readonly cells: readonly C[];
  readonly refused: C[];
  work?: { readonly value: W };
  /** True while a cell runs, so a cell cut off by its time limit leaves it true. */
  running: boolean;
  red: boolean;
}

const wordsOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The good request behind the group; nothing when no cell of it was refused or it is closed. */
async function closeGroup<C, W>(group: Group<C, W>, steps: Steps<C, W>): Promise<void> {
  const last = group.refused.at(-1);
  if (group.work === undefined || last === undefined) return;
  await steps.close(last, group.work.value);
  delete group.work;
  for (const cell of group.refused) steps.proved(cell);
}

/** The red group's cells so far, each alone: the error that names the ones at fault. */
async function namedFault<C, W>(
  cells: readonly C[],
  steps: Steps<C, W>,
  first: unknown,
): Promise<Error> {
  const names = cells.map((cell) => steps.nameOf(cell)).join(', ');
  steps.say(`red group, running again one by one: ${names}\nfirst fault: ${wordsOf(first)}`);
  const atFault: string[] = [];
  for (const cell of cells) {
    try {
      // eslint-disable-next-line no-await-in-loop -- one at a time, as each counts every table
      await steps.alone(cell);
      steps.proved(cell);
    } catch (error) {
      atFault.push(`${steps.nameOf(cell)}: ${wordsOf(error)}`);
    }
  }
  const who =
    atFault.length > 0
      ? `at fault alone:\n${atFault.join('\n')}`
      : `none is at fault alone, only after one another: ${names}`;
  return new Error(`${wordsOf(first)}\nthe group ran again cell by cell; ${who}`, {
    cause: first,
  });
}

/** Runs each cell on its group's work. `finish` closes a group whose last cell never ran. */
export function sharedWork<C, W>(
  groups: readonly (readonly C[])[],
  steps: Steps<C, W>,
): { run(cell: C): Promise<void>; finish(): Promise<void> } {
  const all = groups.map((cells): Group<C, W> => ({
    cells,
    refused: [],
    running: false,
    red: false,
  }));
  const groupOf = new Map(all.flatMap((group) => group.cells.map((cell) => [cell, group])));
  return {
    async run(cell) {
      const group = groupOf.get(cell);
      if (group === undefined) throw new Error(`${steps.nameOf(cell)} is in no group`);
      if (group.running) group.red = true;
      if (group.red) {
        await steps.alone(cell);
        steps.proved(cell);
        return;
      }
      group.running = true;
      try {
        group.work ??= { value: await steps.open(cell) };
        await steps.refuse(cell, group.work.value);
        group.refused.push(cell);
        if (cell === group.cells.at(-1)) await closeGroup(group, steps);
      } catch (error) {
        group.red = true;
        const soFar = group.refused.includes(cell) ? group.refused : [...group.refused, cell];
        throw await namedFault(soFar, steps, error);
      } finally {
        group.running = false;
      }
    },
    async finish() {
      for (const group of all) {
        // eslint-disable-next-line no-await-in-loop -- in the order the groups began
        if (!group.red) await closeGroup(group, steps);
      }
    },
  };
}
