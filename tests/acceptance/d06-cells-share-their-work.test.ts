// SPDX-License-Identifier: AGPL-3.0-only
//
// d06-generated runs its dear commands first, and it and d06-agent let the cells of one command on
// one surface share one piece of valid work (`d06-groups.ts`). Two things must hold for that. No cell may be
// lost: the proof that the file's parts together are the whole collects both through the same
// order, so a lost cell would be missing from both. And a fault that each cell alone would catch
// must still be caught: here a made-up command is broken one way at a time, and the first form
// and the shared form judge it side by side.

import { describe, expect, it } from 'vitest';
import {
  DEAR_COMMANDS,
  PAYLOAD_CELLS,
  TOP_LEVEL_CELLS,
  dearFirst,
  type TopCell,
} from './d06-cases.ts';
import {
  GROUP_AT_MOST,
  cellLimit,
  dealtInGroups,
  grouped,
  sharedWork,
  turnGiven,
  type Steps,
} from './d06-groups.ts';

const sameWork = (cell: TopCell): string => `${cell.operation} ${cell.surface}`;

const KEYS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'] as const;

describe('the order and the groups', () => {
  it.each([
    ['top-level', TOP_LEVEL_CELLS, dearFirst(TOP_LEVEL_CELLS)],
    ['payload', PAYLOAD_CELLS, PAYLOAD_CELLS],
  ])('lose no %s cell and double none', (_, cells, ordered) => {
    for (const turn of [0, 1, GROUP_AT_MOST - 1, 4_294_967_295]) {
      const flat = grouped(ordered, sameWork, turn).flat();
      expect(flat).toHaveLength(cells.length);
      expect(new Set(flat)).toStrictEqual(new Set(cells));
    }
  });

  it('put every command named dear before all others', () => {
    const commands = [...new Set(dearFirst(TOP_LEVEL_CELLS).map((cell) => cell.operation))];
    expect(commands.slice(0, DEAR_COMMANDS.length)).toStrictEqual([...DEAR_COMMANDS]);
  });

  it('hold one command on one surface, and never more cells than the limit', () => {
    for (const group of grouped(TOP_LEVEL_CELLS, sameWork)) {
      expect(new Set(group.map((cell) => sameWork(cell))).size).toBe(1);
      expect(group.length).toBeLessThanOrEqual(GROUP_AT_MOST);
    }
  });
});

describe('a list dealt so that each part meets its cells group by group', () => {
  it.each([1, 2, 3])('keeps every part’s cells, in %i parts', (count) => {
    const list = Array.from({ length: 5 }, (_, op) =>
      Array.from({ length: 41 }, (__, key) => ({ op: String(op), key })),
    ).flat();
    for (const turn of [0, 3, 13]) {
      const dealt = dealtInGroups(list, (cell) => cell.op, turn, count);
      expect(new Set(dealt)).toStrictEqual(new Set(list));
      expect(dealt).toHaveLength(list.length);
      for (let part = 0; part < count; part += 1) {
        const mine = <T>(all: readonly T[]) => all.filter((_, i) => i % count === part);
        expect(mine(dealt)).toStrictEqual(grouped(mine(list), (cell) => cell.op, turn).flat());
      }
    }
  });
});

describe('the turn', () => {
  it('is the count it is given, none without one, and never a guess', () => {
    expect(turnGiven('12')).toBe(12);
    expect(turnGiven('')).toBeUndefined();
    for (const bad of ['twelve', '-1', '1.5', ' 1'])
      expect(() => turnGiven(bad), bad).toThrow('D06_TURN is not a count');
  });

  it('puts every cell of a group in front once in as many turns as it has cells', () => {
    for (const from of [0, 5, 1_000]) {
      const fronts = KEYS.map((_, i) => grouped(KEYS, () => 'one', from + i)[0]?.[0]);
      expect(new Set(fronts)).toStrictEqual(new Set(KEYS));
    }
  });
});

/** What a made-up request does to the work it names, by its field. */
interface Work {
  spoiled: boolean;
  refusals: number;
}
type Fault = (key: string, work: Work) => { readonly refused: boolean; readonly wrote?: boolean };

/** Refuses every field and touches nothing. */
const sound: Fault = () => ({ refused: true });

interface Verdict {
  readonly red: readonly string[];
  readonly proved: readonly string[];
  readonly words: string;
}

const open = async (): Promise<Work> => await Promise.resolve({ spoiled: false, refusals: 0 });
const close = async (_: string, work: Work): Promise<void> => {
  if (work.spoiled) throw new Error('the good request was refused');
  await Promise.resolve();
};

function stepsFor(fault: Fault, proved: string[], said: string[] = []): Steps<string, Work> {
  const refuse = async (key: string, work: Work): Promise<void> => {
    const answer = fault(key, work);
    work.refusals += 1;
    if (!answer.refused) throw new Error(`${key} was accepted`);
    if (answer.wrote === true) throw new Error(`${key} wrote`);
    await Promise.resolve();
  };
  return {
    open,
    refuse,
    close,
    alone: async (key) => {
      const work = await open();
      await refuse(key, work);
      await close(key, work);
    },
    proved: (key) => {
      if (!proved.includes(key)) proved.push(key);
    },
    nameOf: (key) => key,
    say: (words) => said.push(words),
  };
}

/** The cells one after another, as vitest runs them, in the first form or the shared one. */
async function judge(form: 'alone' | 'shared', fault: Fault, turn = 0): Promise<Verdict> {
  const proved: string[] = [];
  const red: string[] = [];
  const words: string[] = [];
  const steps = stepsFor(fault, proved);
  const groups = grouped(KEYS, () => 'one', turn);
  const shared = sharedWork(groups, steps);
  for (const key of groups.flat()) {
    try {
      // eslint-disable-next-line no-await-in-loop -- in order, as the cells run
      await (form === 'alone' ? steps.alone(key) : shared.run(key));
    } catch (error) {
      red.push(key);
      words.push(String(error));
    }
  }
  return { red, proved, words: words.join('\n') };
}

const spoilsAt =
  (...at: readonly string[]): Fault =>
  (key, work) => {
    // Refused as it should be, no table moved, and the work is no good afterwards.
    if (at.includes(key)) work.spoiled = true;
    return { refused: true };
  };

/** The third refusal on one work uses it up: no single field does. */
const usedUp: Fault = (_, work) => {
  if (work.refusals === 3) work.spoiled = true;
  return { refused: true };
};

/** Accepted, but only on work nobody was refused on yet. */
const takenFresh: Fault = (key, work) => ({ refused: !(key === 'k5' && work.refusals === 0) });

/** One field spoils the work, and the next refusal puts it right. */
const healed: Fault = (key, work) => {
  work.spoiled = key === 'k3';
  return { refused: true };
};

describe('planted faults, the first form and the shared one side by side', () => {
  it('a sound command is green in both, and every cell is proved', async () => {
    expect(await judge('alone', sound)).toMatchObject({ red: [] });
    expect(await judge('shared', sound)).toStrictEqual({ red: [], proved: [...KEYS], words: '' });
  });

  it.each([
    ['accepts a field', 'k4', ((key) => ({ refused: key !== 'k4' })) satisfies Fault],
    [
      'writes though it refuses',
      'k4',
      ((key) => ({ refused: true, wrote: key === 'k4' })) satisfies Fault,
    ],
    ['spoils the work without a word, the first field', 'k1', spoilsAt('k1')],
    ['spoils the work without a word, a middle field', 'k4', spoilsAt('k4')],
    ['spoils the work without a word, the last field', 'k7', spoilsAt('k7')],
  ])('%s: both are red, and both name the field', async (_, culprit, fault) => {
    expect((await judge('alone', fault)).red).toStrictEqual([culprit]);
    const shared = await judge('shared', fault);
    expect(shared.red).not.toStrictEqual([]);
    expect(shared.words).toContain(`at fault alone:\n${culprit}: `);
    for (const key of KEYS.filter((one) => one !== culprit))
      expect(shared.words).not.toContain(`\n${key}: `);
  });

  it('two faults in one group: the second does not hide behind the first', async () => {
    const fault = spoilsAt('k2', 'k5');
    expect((await judge('alone', fault)).red).toStrictEqual(['k2', 'k5']);
    const shared = await judge('shared', fault);
    expect(shared.words).toContain('\nk2: ');
    expect(shared.words).toContain('\nk5: ');
  });

  it('a harm only one field after another does is red, though no cell is at fault alone', async () => {
    expect((await judge('alone', usedUp)).red).toStrictEqual([]);
    expect((await judge('shared', usedUp)).words).toContain('none is at fault alone');
  });
});

// Two kinds one run of the shared form can miss behind a neighbour. Each shows in the one turn
// of seven that puts its field where it tells, and always alone.
describe('faults that hide behind a neighbour', () => {
  it.each([
    ['a field taken only on untouched work', 'k5', 'first', takenFresh, 'k5'],
    ['a harm the next refusal puts right', 'k3', 'last', healed, 'k4'],
  ] as const)('%s is caught when %s stands %s, and always alone', async (...row) => {
    const [, culprit, , fault, front] = row;
    const caughtIn: number[] = [];
    for (const turn of KEYS.keys()) {
      // eslint-disable-next-line no-await-in-loop -- one turn after another
      expect((await judge('alone', fault, turn)).red).toStrictEqual([culprit]);
      // eslint-disable-next-line no-await-in-loop
      const shared = await judge('shared', fault, turn);
      if (shared.red.length > 0) {
        caughtIn.push(turn);
        expect(shared.words).toContain(`\n${culprit}: `);
      }
    }
    expect(caughtIn).toStrictEqual([KEYS.indexOf(front)]);
  });
});

describe('a red group of slow cells', () => {
  it('a fault at the end of a slow group is printed before the group runs again', async () => {
    const said: string[] = [];
    const steps = stepsFor(spoilsAt('k2'), [], said);
    let again = 0;
    const slow = sharedWork([KEYS], {
      ...steps,
      alone: async (key) => {
        // By now the first fault and the group are out, whatever cuts this run off.
        expect(said).toHaveLength(1);
        again += 1;
        await steps.alone(key);
      },
    });
    for (const key of KEYS.slice(0, -1)) {
      // eslint-disable-next-line no-await-in-loop -- in order, as the cells run
      await slow.run(key);
    }
    await expect(slow.run('k7')).rejects.toThrow('at fault alone:\nk2: ');
    expect(said[0]).toContain('k1, k2, k3, k4, k5, k6, k7');
    expect(said[0]).toContain('first fault: the good request was refused');
    // The last cell's own work and each cell once more fit the limit a cell has with a turn.
    expect(again).toBe(GROUP_AT_MOST);
    expect(cellLimit(60_000, 0)).toBe(60_000 * (again + 1));
    expect(cellLimit(60_000, turnGiven(''))).toBe(60_000);
  });
});

describe('a group cut off or filtered', () => {
  it('a cell cut off by its time limit leaves the rest of the group to run alone', async () => {
    const proved: string[] = [];
    const steps = stepsFor(sound, proved);
    const never = new Promise<void>(() => {});
    const shared = sharedWork([KEYS], {
      ...steps,
      refuse: async (key, work) => await (key === 'k2' ? never : steps.refuse(key, work)),
    });
    await shared.run('k1');
    void shared.run('k2');
    await shared.run('k3');
    expect(proved).toStrictEqual(['k3']);
  });

  it('a filtered run still sends the good request behind the cells that ran', async () => {
    const proved: string[] = [];
    const spoiling = sharedWork([KEYS], stepsFor(spoilsAt('k2'), proved));
    await spoiling.run('k2');
    await expect(spoiling.finish()).rejects.toThrow('the good request was refused');
    const clean = sharedWork([KEYS], stepsFor(sound, proved));
    await clean.run('k3');
    await clean.finish();
    expect(proved).toStrictEqual(['k3']);
  });
});
