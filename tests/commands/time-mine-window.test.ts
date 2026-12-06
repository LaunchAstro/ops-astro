// SPDX-License-Identifier: AGPL-3.0-only
//
// #2535: `time.mine`'s window. The client asks for its own local week as a
// half-open [since, until) of zoned ISO date-times, and the read takes one of
// at most eight days (a week, with room for a daylight-saving hour), since
// before until. Anything else is refused by name before the read touches a
// row, so no request can ask for a person's whole history in one answer.
//
// This suite moves the database counter by zero, so it is a unit suite.

import { describe, expect, it } from 'vitest';
import { READ_CATALOGUE } from '../../packages/core-commands/src/reads/catalogue.ts';

const FIX =
  'Send since and until as ISO date-times with a zone, since before until, at most eight days apart.';

const parse = (body: Readonly<Record<string, unknown>>) => READ_CATALOGUE['time.mine'].parse(body);

const refusedOn = (body: Readonly<Record<string, unknown>>): unknown => {
  const parsed = parse(body);
  return parsed.ok
    ? 'taken'
    : { code: parsed.refusal.code, names: parsed.refusal.names, fixes: parsed.refusal.fixes };
};

const refusal = (name: string) => ({ code: 'FIELD_VALUE_INVALID', names: [name], fixes: [FIX] });

describe('#2535 time.mine takes one local week', () => {
  it('takes a week given in the reader’s own zone, as the instants it names', () => {
    const parsed = parse({
      since: '2026-11-30T00:00:00+10:00',
      until: '2026-12-07T00:00:00+10:00',
    });
    expect(parsed).toStrictEqual({
      ok: true,
      operands: { since: '2026-11-29T14:00:00.000Z', until: '2026-12-06T14:00:00.000Z' },
    });
  });

  it('takes eight days exactly, so a week across a daylight-saving change fits', () => {
    expect(
      refusedOn({ since: '2026-04-05T00:00:00+11:00', until: '2026-04-13T00:00:00+11:00' }),
    ).toBe('taken');
  });

  it('refuses a window longer than eight days', () => {
    expect(
      refusedOn({ since: '2026-11-30T00:00:00Z', until: '2026-12-08T00:01:00Z' }),
    ).toStrictEqual(refusal('until'));
  });

  it('refuses an empty or backward window', () => {
    expect(
      refusedOn({ since: '2026-11-30T00:00:00Z', until: '2026-11-30T00:00:00Z' }),
    ).toStrictEqual(refusal('until'));
    expect(
      refusedOn({ since: '2026-12-07T00:00:00Z', until: '2026-11-30T00:00:00Z' }),
    ).toStrictEqual(refusal('until'));
  });

  it('refuses a bound with no zone, an impossible date, a number or none at all', () => {
    const until = '2026-12-07T00:00:00Z';
    expect(refusedOn({ since: '2026-11-30T00:00:00', until })).toStrictEqual(refusal('since'));
    expect(refusedOn({ since: '2026-02-30T00:00:00Z', until })).toStrictEqual(refusal('since'));
    expect(refusedOn({ since: 1_764_460_800_000, until })).toStrictEqual(refusal('since'));
    expect(refusedOn({ until })).toStrictEqual(refusal('since'));
    expect(refusedOn({ since: '2026-11-30T00:00:00Z' })).toStrictEqual(refusal('until'));
  });
});
