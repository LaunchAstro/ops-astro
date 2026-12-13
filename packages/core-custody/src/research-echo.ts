// SPDX-License-Identifier: AGPL-3.0-only
// Research keeps up to thirty fields. Search a finite set of matching states,
// never permutations of fields. Reusing a field is allowed by this check,
// conservatively withholding more than a caller can reconstruct once each.
import type { StoredCredential } from './credentials.ts';
import { echoSpellings, secretsOf } from './redaction.ts';

type State = { readonly at: number; readonly escape: string };
const HEX = /^[0-9A-Fa-f]$/u;
const unpercent = (text: string): string =>
  text.replaceAll(/%([0-9A-Fa-f]{2})/gu, (_, hex: string) =>
    String.fromCodePoint(Number.parseInt(hex, 16)),
  );
function readings(text: string): readonly string[] {
  const packed = text.replaceAll(/\s/gu, '').replaceAll('-', '+').replaceAll('_', '/');
  const decoded = /^[A-Za-z0-9+/]+={0,2}$/u.test(packed)
    ? Buffer.from(packed, 'base64').toString('latin1')
    : '';
  return [text, packed, decoded, unpercent(text)];
}

/** KMP's prefix lengths bound the matcher to the credential spelling's length. */
function prefixes(pattern: string): number[] {
  const lengths = [0];
  for (let at = 1, matched = 0; at < pattern.length; at += 1) {
    while (matched > 0 && pattern[at] !== pattern[matched]) matched = lengths[matched - 1] ?? 0;
    if (pattern[at] === pattern[matched]) matched += 1;
    lengths.push(matched);
  }
  return lengths;
}
function matcher(pattern: string, decode: boolean) {
  const lengths = prefixes(pattern);
  return (state: State, text: string): State | 'echo' => {
    let at = state.at;
    let escape = state.escape;
    const feed = (char: string): boolean => {
      while (at > 0 && char !== pattern[at]) at = lengths[at - 1] ?? 0;
      if (char === pattern[at]) at += 1;
      return at === pattern.length;
    };
    for (const char of text) {
      if (decode && escape !== '') {
        if (HEX.test(char) && escape.length === 1) {
          escape += char;
          continue;
        }
        if (HEX.test(char)) {
          const byte = String.fromCodePoint(Number.parseInt(escape.slice(1) + char, 16));
          escape = '';
          if (feed(byte)) return 'echo';
          continue;
        }
        for (const held of escape) if (feed(held)) return 'echo';
        escape = '';
      }
      if (decode && char === '%') escape = '%';
      else if (feed(char)) return 'echo';
    }
    return { at, escape };
  };
}
const key = (state: State): string => `${String(state.at)}:${state.escape}`;

/** Includes once-percent-decoding after joining, even an escape split between fields. */
function reconstructs(words: readonly string[], pattern: string, decode: boolean): boolean {
  const walk = matcher(pattern, decode);
  const start: State = { at: 0, escape: '' };
  const finishes = (state: State): boolean =>
    state.escape !== '' &&
    matcher(pattern, false)({ at: state.at, escape: '' }, state.escape) === 'echo';
  for (const word of words) {
    const state = walk(start, word);
    if (state === 'echo' || finishes(state)) return true;
  }
  // A match spanning fields needs only each reading's ends. The middle has
  // already been scanned above. NUL breaks a spelling across that cut.
  const reach = 3 * pattern.length;
  const ends = words.map((word) =>
    word.length <= 2 * reach ? word : `${word.slice(0, reach)}\0${word.slice(-reach)}`,
  );
  for (const separator of ['', ' ', ',', '\n']) {
    const states = [start];
    const seen = new Set([key(start)]);
    for (const state of states) {
      for (const word of ends) {
        const next = walk(state, separator + word);
        if (next === 'echo' || finishes(next)) return true;
        const named = key(next);
        if (!seen.has(named)) {
          seen.add(named);
          states.push(next);
        }
      }
    }
  }
  return false;
}

export function researchEcho(values: readonly string[], credential: StoredCredential): boolean {
  const words = [...new Set(values.flatMap((value) => readings(value)))];
  return secretsOf(credential)
    .flatMap((secret) => echoSpellings(secret))
    .some(
      (spelling) => reconstructs(words, spelling, false) || reconstructs(words, spelling, true),
    );
}
