// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The paid exchange reaches real custody after its sweep window and sends nothing, releases its hold and keeps no reply; the inside-window control settles and keeps the reply.
// The paid exchange keeps its admission and reaches custody's real process.
// A host clock behind custody models a pause after the call's authority began.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { custodyAhead } from './custody-clock-ahead.ts';
import { repliesOf } from './paid-schedule-support.ts';
import { HOLD, centsOf, pricedWorld, type PricedWorld } from './priced-chat-world.ts';

const noDatabase = databaseUrlFromEnvironment() === undefined;
const TEN_MINUTES = 10 * 60_000;
let p: PricedWorld;

beforeAll(async () => {
  if (!noDatabase) p = await pricedWorld('priced_deadline');
}, 180_000);

afterAll(async () => {
  await p?.stop();
});

it.skipIf(noDatabase)(
  'a paid exchange reaching custody ten minutes late sends nothing, releases its hold and keeps no reply',
  async () => {
    const asked = await p.question('What is due today?');
    const before = await p.committed();
    const sent = p.openrouter.received.length;
    const reply = await custodyAhead(TEN_MINUTES, async () => await p.ask(asked));
    expect(reply).toMatchObject({ answered: false });
    expect(p.openrouter.received.length).toBe(sent);
    expect(await p.calls(asked.conversationId)).toMatchObject([
      { state: 'released', reserved_minor: String(HOLD), actual_minor: null },
    ]);
    expect(await p.committed()).toBe(before);
    expect(await repliesOf(p, asked.conversationId)).toEqual([]);
  },
);

it.skipIf(noDatabase)(
  'a paid exchange reaching custody inside its window settles its cost and keeps its reply',
  async () => {
    const asked = await p.question('What is overdue?');
    const before = await p.committed();
    const sent = p.openrouter.received.length;
    const reply = await custodyAhead(TEN_MINUTES - 60_000, async () => await p.ask(asked));
    expect(reply).toMatchObject({ answered: true, body: 'Two tasks are due today.' });
    expect(p.openrouter.received.length).toBe(sent + 1);
    expect(await p.calls(asked.conversationId)).toMatchObject([
      { state: 'settled', actual_minor: String(centsOf(0.000_3)) },
    ]);
    expect(await p.committed()).toBe(before + centsOf(0.000_3));
    expect(await repliesOf(p, asked.conversationId)).toEqual([
      { body: 'Two tasks are due today.', answers: asked.messageId },
    ]);
  },
);
