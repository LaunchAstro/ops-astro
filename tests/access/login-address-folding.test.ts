// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: two spellings of an address that login_address_held_elsewhere treats as one (a final capital sigma, a dotted capital I) take one address lock on separate connections, as do case and surrounding spaces, and the database's folding is idempotent per character
//
// One email, one login: the address lock and the lookup that asks whether
// another business holds an address fold the address the same way, the
// database's own `lower(btrim())`. Two spellings the lookup treats as one
// address take one lock, so the acts that make or extend a hold on them run
// one after the other. The cases are spellings JavaScript's
// `trim().toLowerCase()` folds apart and the database folds together: a
// capital sigma at the end of a word, and a dotted capital I. Each case first
// shows the lookup treating the pair as one, on a client login another
// business wrote.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  heldElsewhere,
  lockLoginAddress,
} from '../../packages/core-commands/src/commands/login-address.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { holdIn } from './held-elsewhere-world.ts';

const noDatabase = databaseUrlFromEnvironment() === undefined;

const w = {} as { db: FreshDatabase; alpha: string; bravo: string; bravoActor: string };

/** How long the second act waits before it is called blocked: well past an ungated lock. */
const WAIT = '400ms';

/** Two spellings of one mailbox: the database folds them together, JavaScript apart. */
const PAIRS = [
  { name: 'a capital sigma at the end of a word', held: 'ΑΣ', asked: 'ασ' },
  { name: 'a dotted capital I', held: 'İ', asked: 'i' },
] as const;

/** A fresh domain per case, so no case meets another's lock or rows. */
const spell = (local: string, domain: string): string => `${local}@${domain}`;
const freshDomain = (): string => `fold-${randomUUID().slice(0, 8)}.example.test`;

const jsKey = (address: string): string => address.trim().toLowerCase();

async function databaseFolds(a: string, b: string): Promise<boolean> {
  const [row] = await w.db.admin.execute<{ same: boolean }>(
    'select pg_catalog.lower(pg_catalog.btrim($1::text)) = pg_catalog.lower(pg_catalog.btrim($2::text)) as same',
    [a, b],
  );
  return row?.same === true;
}

/** A promise and the call that settles it. */
function latch(): { readonly opened: Promise<void>; open: () => void } {
  const gate = { opened: Promise.resolve(), open: (): void => undefined };
  gate.opened = new Promise<void>((resolve) => {
    gate.open = resolve;
  });
  return gate;
}

/** Run `check` while alpha holds `address`'s lock on a connection of its own. */
async function whileHeld(address: string, check: () => Promise<void>): Promise<void> {
  const taken = latch();
  const release = latch();
  const holder = connect(w.db.appUrl);
  const holding = holder.withBusiness(w.alpha, async (tx) => {
    await lockLoginAddress(tx, address);
    taken.open();
    await release.opened;
  });
  try {
    await Promise.race([taken.opened, holding]);
    await check();
  } finally {
    release.open();
    await holding.finally(() => holder.close());
  }
}

/** Whether bravo can take `address`'s lock within `WAIT`: 'taken', or 'waited' on a held key. */
async function tryLock(address: string): Promise<'taken' | 'waited'> {
  try {
    await w.db.app.withBusiness(w.bravo, async (tx) => {
      await tx.query(`set local lock_timeout = '${WAIT}'`);
      await lockLoginAddress(tx, address);
    });
    return 'taken';
  } catch (cause) {
    if ((cause as { code?: unknown }).code === '55P03') return 'waited';
    throw cause;
  }
}

/** The pair is one address to the lookup, so one lock: the other spelling waits on it. */
async function oneAddress(pair: (typeof PAIRS)[number]): Promise<void> {
  const domain = freshDomain();
  const held = spell(pair.held, domain);
  const asked = spell(pair.asked, domain);
  // The case's premise: JavaScript folds the two apart, the database together.
  expect(jsKey(held)).not.toBe(jsKey(asked));
  expect(await databaseFolds(held, asked)).toBe(true);

  // The lookup treats them as one: bravo holds one spelling, alpha asks the other.
  await holdIn(w.db.app, w.bravo, held, 'client', w.bravoActor);
  expect(await w.db.app.withBusiness(w.alpha, (tx) => heldElsewhere(tx, asked))).toBe(true);

  // So the lock does too: while alpha holds one spelling's lock, the other waits.
  await whileHeld(held, async () => {
    expect(await tryLock(asked)).toBe('waited');
    expect(await tryLock(spell(`other-${pair.asked}`, domain))).toBe('taken');
  });
  expect(await tryLock(asked)).toBe('taken');
}

describe.skipIf(noDatabase)('the address lock folds an address as the lookup does', () => {
  beforeAll(async () => {
    w.db = await createFreshDatabase({ part: 'loginaddressfold' });
    w.alpha = await insertBusiness(w.db.app, 'alpha');
    w.bravo = await insertBusiness(w.db.app, 'bravo');
    w.bravoActor = await w.db.app.withBusiness(w.bravo, async (tx) => {
      const person = await insertPerson(tx, 'Bea Bravo');
      return await insertActor(tx, person);
    });
  }, 120_000);

  afterAll(async () => {
    await w.db?.drop();
  });

  for (const pair of PAIRS) {
    it(`treats ${pair.name} as one address in the lookup and in the lock`, async () => {
      await oneAddress(pair);
    });
  }

  it('takes one lock for an address whatever its case and surrounding spaces', async () => {
    const domain = freshDomain();
    await whileHeld(`  Mixed.Case@${domain.toUpperCase()} `, async () => {
      expect(await tryLock(`mixed.case@${domain}`)).toBe('waited');
    });
  });

  it('folds every character to one it folds to itself, so a stored address keys as its asker', async () => {
    // An address the lookup matches is the database's fold of the asked one, so
    // the act that holds the stored address keys fold(fold(x)): that is fold(x)
    // only if folding is idempotent, character by character.
    const [row] = await w.db.admin.execute<{ moved: number }>(
      `select count(*)::int as moved
         from pg_catalog.generate_series(1, 1114111) as n
        where n not between 55296 and 57343
          and pg_catalog.lower(pg_catalog.lower(pg_catalog.chr(n))) <> pg_catalog.lower(pg_catalog.chr(n))`,
    );
    expect(row?.moved).toBe(0);
  });
});
