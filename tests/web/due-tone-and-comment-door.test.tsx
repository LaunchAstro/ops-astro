// SPDX-License-Identifier: AGPL-3.0-only
//
// Final review round 1, lane FR1-WEB-B: the non-DOM items.
//
// #36/#47  The board judges due dates against the business's day (#3804).
// #43      Layer 6 reads only tokens layer 1 declares and overrides no ported
//          rule (apps/web/src/styles/6-slice.css:9-14).
// #48      The web comments describe the two-code door (docs/local/WEB.md:40-48).

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { todayOn } from '../../apps/web/src/screens/task/due-dates.ts';
import { urgencyOf } from '../../apps/web/src/screens/todos/todo-list.ts';
import { projectFacets } from '../../packages/ui/src/board/project-facets.ts';
import { dueWords } from '../../packages/ui/src/board/project-words.ts';
import { plainRow } from '../surfaces/project-row-fixture.ts';

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** 08:00 on the 25th, then 23:30 on 5 October, in Brisbane, each with its three days. */
const MOMENTS = [
  ['2026-09-24T22:00:00Z', ['2026-09-24', '2026-09-25', '2026-09-26']],
  ['2026-10-05T13:30:00Z', ['2026-10-04', '2026-10-05', '2026-10-06']],
] as const;

describe('board due dates on the business’s clock, wherever the reader is', () => {
  let tz: string | undefined;
  beforeEach(() => {
    tz = process.env['TZ'];
  });
  afterEach(() => {
    if (tz === undefined) delete process.env['TZ'];
    else process.env['TZ'] = tz;
  });

  it('08:00 in Brisbane on the 25th: the 24th is overdue and the 25th is today', () => {
    process.env['TZ'] = 'Australia/Brisbane';
    const now = new Date('2026-09-24T22:00:00Z');
    expect(dueWords('2026-09-24T00:00:00.000Z', false, now).tone).toBe('overdue');
    expect(dueWords('2026-09-25T00:00:00.000Z', false, now).tone).toBe('today');
    expect(dueWords('2026-09-26T00:00:00.000Z', false, now).tone).toBe('plain');
  });

  it('22:00 in Sydney on the 24th: the 24th is today', () => {
    process.env['TZ'] = 'Australia/Sydney';
    const now = new Date('2026-09-24T12:00:00Z');
    expect(dueWords('2026-09-24T00:00:00.000Z', false, now).tone).toBe('today');
    expect(dueWords('2026-09-23T00:00:00.000Z', false, now).tone).toBe('overdue');
  });

  it.each(['America/Los_Angeles', 'Australia/Sydney', 'Pacific/Auckland'])(
    'a reader in %s: the due cell, the Overdue filter and the to-do list agree',
    (zone) => {
      process.env['TZ'] = zone;
      for (const [at, days] of MOMENTS) {
        const now = new Date(at);
        const overdue = projectFacets([], now).find((facet) => facet.id === 'due:overdue');
        const seen = days.map((due) => [
          dueWords(due, false, now).tone,
          overdue?.test(plainRow('a', { due })),
          urgencyOf(due, todayOn(now)),
        ]);
        expect(seen).toEqual([
          ['overdue', true, 'overdue'],
          ['today', false, 'today'],
          ['plain', false, 'tomorrow'],
        ]);
      }
    },
  );

  it('no due date is no tone', () => {
    expect(dueWords(null, false, new Date()).tone).toBe('none');
  });
});

describe('layer 6 borrows layer 1 and overrides nothing ported', () => {
  const slice = read('apps/web/src/styles/6-slice.css');
  const tokens = new Set(
    [...read('packages/ui/src/styles/1-tokens.css').matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map(
      (match) => match[1],
    ),
  );

  it('every var() in 6-slice.css names a layer 1 token, with no literal fallback', () => {
    const used = [...slice.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,[^)]*)?\)/g)];
    expect(used.length).toBeGreaterThan(0);
    const undefinedNames = [...new Set(used.map((m) => m[1]).filter((n) => !tokens.has(n)))];
    expect(undefinedNames).toEqual([]);
    const withFallback = used.filter((m) => m[2] !== undefined).map((m) => m[0]);
    expect(withFallback).toEqual([]);
  });

  it('redefines none of the button rules layer 2 owns', () => {
    const selectors = [...slice.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)]
      .flatMap((m) => (m[1] ?? '').split(','))
      .map((s) => s.trim());
    expect(selectors.filter((s) => /(^|\s)\.btn(\b|--|\[|:)/.test(s))).toEqual([]);
  });
});

describe('the web comments describe the two-code door', () => {
  it('no comment says the API cannot tell an expired bearer apart', () => {
    for (const path of ['apps/web/src/screens/SignIn.tsx', 'apps/web/src/session/token.ts']) {
      const text = read(path).replace(/\s+/g, ' ');
      expect(text).not.toMatch(/cannot tell an expired/u);
      expect(text).not.toMatch(/expiry is a guess/u);
      expect(text).not.toMatch(/an expired and an unverifiable bearer/u);
      expect(text).toMatch(/AUTH_SESSION_EXPIRED/u);
    }
  });
});
