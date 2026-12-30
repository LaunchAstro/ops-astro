// SPDX-License-Identifier: AGPL-3.0-only
//
// A voice pack's shape and its source fingerprint, without a database (#2739): the thirteen
// parts and sixteen samples a pack must have, a refusal that quotes none of what was sent, and
// a fingerprint that moves with an answer, a file or a note and with nothing else.

import { describe, expect, it } from 'vitest';
import { packFingerprint } from '../../packages/core-commands/src/reads/questionnaire-fingerprint.ts';
import {
  VOICE_PACK_PARTS,
  VOICE_V5,
  packContentOf,
} from '../../packages/core-records/src/voice/index.ts';
import { madeUpParts, madeUpSamples } from './questionnaire-pack-made-up.ts';

const CANARY = 'CANARY-pack-content';
const check = (parts: unknown, samples: unknown) => packContentOf(parts, samples, VOICE_V5);
const without = (key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(madeUpParts(CANARY)).filter(([name]) => name !== key));
const withSample = (change: Readonly<Record<string, unknown>>): unknown[] => {
  const [first, ...rest] = madeUpSamples(CANARY);
  return [{ ...first, ...change }, ...rest];
};

describe('what a voice pack holds', () => {
  it('thirteen parts and sixteen samples are taken as they were sent', () => {
    expect(VOICE_PACK_PARTS).toHaveLength(13);
    const parts = madeUpParts(CANARY);
    const samples = madeUpSamples(CANARY);
    expect(check(parts, samples)).toEqual({ ok: true, content: { parts, samples } });
  });

  it('only the corrections part may be empty', () => {
    expect(check({ ...madeUpParts(CANARY), overrides: '' }, madeUpSamples(CANARY)).ok).toBe(true);
    for (const { key } of VOICE_PACK_PARTS.filter((part) => part.key !== 'overrides')) {
      const answer = check({ ...madeUpParts(CANARY), [key]: ' \n' }, madeUpSamples(CANARY));
      expect(answer, key).toMatchObject({ ok: false, field: 'parts' });
    }
  });
});

describe('the parts of a voice pack', () => {
  it.each([
    ['no object', 'text'],
    ['a list', []],
    ['a part missing', without('compliance')],
    ['a part too many', { ...madeUpParts(CANARY), [CANARY]: CANARY }],
    ['a part that is no text', { ...madeUpParts(CANARY), tone: [CANARY] }],
    ['a null character', { ...madeUpParts(CANARY), tone: `${CANARY}\u0000` }],
    ['half of a pair', { ...madeUpParts(CANARY), tone: `${CANARY}\uD800` }],
    ['a part too long', { ...madeUpParts(CANARY), tone: CANARY.repeat(10_000) }],
  ])('parts with %s are refused, quoting none of them', (_name, parts) => {
    const answer = check(parts, madeUpSamples(CANARY));
    expect(answer).toMatchObject({ ok: false, field: 'parts' });
    expect(JSON.stringify(answer)).not.toContain('CANARY');
  });
});

describe('the samples of a voice pack', () => {
  it.each([
    ['no list', {}],
    ['fifteen samples', madeUpSamples(CANARY).slice(1)],
    ['a sample that is no object', [CANARY, ...madeUpSamples(CANARY).slice(1)]],
    ['a field too many', withSample({ [CANARY]: CANARY })],
    ['an id of another job', withSample({ id: 'faq-9' })],
    ['an id with other letters', withSample({ id: `website-page-${CANARY}` })],
    ['an id given twice', withSample({ id: 'website-page-2' })],
    ['three samples of one job', withSample({ id: 'faq-3', job: 'faq' })],
    ['no text', withSample({ text: ' ' })],
    ['no reason', withSample({ why: 7 })],
    ['a part it must cite missing', withSample({ from_levers: ['guide', 'donts'] })],
    [
      'a part that is not in the pack',
      withSample({ from_levers: ['guide', 'compliance', 'donts', CANARY] }),
    ],
    ['no source', withSample({ source_ids: [] })],
    ['a source of no question', withSample({ source_ids: [CANARY] })],
  ])('samples with %s are refused, quoting none of them', (_name, samples) => {
    const answer = check(madeUpParts(CANARY), samples);
    expect(answer).toMatchObject({ ok: false, field: 'samples' });
    expect(JSON.stringify(answer)).not.toContain('CANARY');
  });
});

const ANSWERS = { q_one: { main: 'One', followup: '', note: '' } };
const file = (referenceId: string, change: Readonly<Record<string, unknown>> = {}) => ({
  referenceId,
  originalName: 'made-up.pdf',
  type: 'application/pdf',
  byteCount: 12,
  digest: `sha256:${'a'.repeat(64)}`,
  kind: 'writing' as const,
  direction: 'keep' as const,
  currentFit: 'current' as const,
  likes: 'Its pace',
  dislikes: '',
  desiredChanges: '',
  ...change,
});
const SOURCE = {
  clientId: 'client-one',
  version: VOICE_V5.version,
  answers: ANSWERS,
  references: [file('a'), file('b')],
};

describe('the fingerprint of what a voice pack is made from', () => {
  it('is the same for the same answers and files, in any order, whatever else a file row carries', () => {
    const fingerprint = packFingerprint(SOURCE);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/u);
    const signed = { ...file('b'), download: { url: 'https://example.invalid/signed' } };
    expect(packFingerprint({ ...SOURCE, references: [signed, file('a')] })).toBe(fingerprint);
  });

  it('moves with the client, the release, an answer, a file and each of its notes', () => {
    const moved = [
      { ...SOURCE, clientId: 'client-two' },
      { ...SOURCE, version: 'voice-2027-01-01-v6' },
      { ...SOURCE, answers: { q_one: { main: 'Two', followup: '', note: '' } } },
      { ...SOURCE, references: [file('a')] },
      ...Array.from(
        [
          { digest: `sha256:${'b'.repeat(64)}` },
          { originalName: 'other.pdf' },
          { kind: 'visual' },
          { direction: 'move_away' },
          { currentFit: 'dated' },
          { likes: 'Its ending' },
          { dislikes: 'Its length' },
          { desiredChanges: 'Shorter' },
        ],
        (change) => ({ ...SOURCE, references: [file('a', change), file('b')] }),
      ),
    ].map((source) => packFingerprint(source));
    expect(new Set([packFingerprint(SOURCE), ...moved]).size).toBe(moved.length + 1);
  });
});
