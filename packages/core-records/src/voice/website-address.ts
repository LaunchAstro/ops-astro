// SPDX-License-Identifier: AGPL-3.0-only
//
// Australian addresses split into a name, the street part and "Suburb STATE 4999", as the voice
// app's src/prefill.ts splits them at 0cef403 (auAddresses), so the website form's locations
// offer reads a brand voice address the same way there and here. An entry it cannot split with
// confidence is left unsplit for the caller to show as written; nothing is guessed. Pure, and
// cheap whatever the text: every pattern matches one way only, and an entry longer than any
// address list is left as written without being read.

export interface AuAddress {
  readonly name: string;
  readonly street: string;
  readonly place: string;
}

const STATE_CODES: Readonly<Record<string, string>> = {
  nsw: 'NSW',
  vic: 'VIC',
  qld: 'QLD',
  sa: 'SA',
  wa: 'WA',
  tas: 'TAS',
  nt: 'NT',
  act: 'ACT',
  'new south wales': 'NSW',
  victoria: 'VIC',
  queensland: 'QLD',
  'south australia': 'SA',
  'western australia': 'WA',
  tasmania: 'TAS',
  'northern territory': 'NT',
  'australian capital territory': 'ACT',
};
// A full state name is read as the state only straight after a comma ("Elm Creek, Queensland
// 4999"), because suburbs such as Mount Victoria end with one; a code may follow a space.
const STATE_NAMES = Object.keys(STATE_CODES)
  .filter((word) => word.length > 3)
  .toSorted((one, other) => other.length - one.length)
  .map((word) => word.replaceAll(' ', String.raw`\s+`))
  .join('|');
const STATE_SHORT = Object.keys(STATE_CODES)
  .filter((word) => word.length <= 3)
  .join('|');
const STATE_AT = String.raw`(?:,\s*(${STATE_NAMES})|[,\s]+(${STATE_SHORT}))`;
// A street ends with one of these words; whatever follows it, before the state, is the suburb.
const STREET_TYPES =
  'road|rd|street|st|avenue|ave|av|drive|dr|court|ct|place|pl|lane|ln|crescent|cres|cr|parade|pde|highway|hwy|terrace|tce|way|boulevard|blvd|bvd|close|cl|circuit|cct|esplanade|esp|square|sq|grove|gr|mall|row|walk|track|loop|rise|view|vista|link|promenade|quay|circle|cir|gardens|gdns|heights|hts';
const PO_BOX = /^(?:p\.?\s*o\.?\s*box|gpo\s+box|locked\s+bag|private\s+bag)\s+\d+[a-z]?/iu;
const STREET_START =
  /^(?:(?:shop|unit|suite|level|lot|building|bldg)\s+[^\s,]+[,\s]+)*(?:(?:shop|unit|suite|lot)\s+)?\d+[a-z]?(?:[-/]\d+[a-z]?)?\s+\S/iu;
const SUBURB = /^[A-Za-z][A-Za-z' .-]*$/u;
// Longer than a client's list of ten addresses: shown as written, never split.
export const ADDRESS_LONGEST = 400;

function stateOf(match: RegExpMatchArray, at: number): string {
  const word = (match[at] ?? match[at + 1] ?? '').toLowerCase().replaceAll(/\s+/gu, ' ');
  return STATE_CODES[word] ?? '';
}

// The street and suburb of an entry with no comma: the street ends at its one street-type word.
// Two or more such words (a highway in a suburb named for a saint) leave it unclear, so no split.
function streetAndSuburb(part: string): readonly [string, string] {
  const box = PO_BOX.exec(part);
  if (box !== null) return [box[0].trim(), part.slice(box[0].length).trim()];
  const types = part.match(new RegExp(String.raw`\b(?:${STREET_TYPES})\b`, 'giu')) ?? [];
  if (types.length !== 1) return ['', ''];
  const typed = new RegExp(
    String.raw`^(.*\b(?:${STREET_TYPES})\.?)\s+([A-Za-z][A-Za-z' .-]*)$`,
    'iu',
  ).exec(part);
  return typed === null ? ['', ''] : [(typed[1] ?? '').trim(), (typed[2] ?? '').trim()];
}

function splitOne(before: string, state: string, postcode: string): AuAddress | undefined {
  const parts = before
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  let name = '';
  let street = '';
  let suburb = '';
  if (parts.length >= 2) {
    suburb = parts.pop() ?? '';
    const [first = '', second = ''] = parts;
    if (
      parts.length >= 2 &&
      !/\d/u.test(first) &&
      (STREET_START.test(second) || PO_BOX.test(second))
    )
      name = parts.shift() ?? '';
    street = parts.join(', ');
  } else if (parts.length === 1) {
    [street, suburb] = streetAndSuburb(parts[0] ?? '');
  }
  // Confidence: a street that starts with a number or is a PO box, and a suburb of words only.
  if (!(STREET_START.test(street) || PO_BOX.test(street)) || !SUBURB.test(suburb)) return undefined;
  return { name, street, place: [suburb, state, postcode].filter(Boolean).join(' ') };
}

/** One entry's addresses, or undefined when any part of it cannot be split with confidence. */
export function auAddresses(text: string): readonly AuAddress[] | undefined {
  // Counted as saved, before its spaces are folded, so padding cannot bring an entry under it.
  if (text.length > ADDRESS_LONGEST) return undefined;
  const value = text.replaceAll(/\s+/gu, ' ').trim();
  if (value === '') return undefined;
  const anchor = new RegExp(String.raw`${STATE_AT}\b[,\s]*(\d{4})\b`, 'giu');
  const found: AuAddress[] = [];
  let start = 0;
  for (const match of value.matchAll(anchor)) {
    const before = value
      .slice(start, match.index)
      .replace(/^(?:[\s,;&]+|and\b)+/iu, '')
      .trim();
    const address = splitOne(before, stateOf(match, 1), match[3] ?? '');
    if (address === undefined) return undefined;
    found.push(address);
    start = match.index + match[0].length;
  }
  const rest = value.slice(start).replaceAll(/^[\s,;.]+|[\s,;.]+$/gu, '');
  if (found.length > 0) return rest === '' ? found : undefined;
  // No postcode: split only when the entry ends with a state; the client adds the postcode.
  const ending = new RegExp(String.raw`^(.*?)${STATE_AT}\.?$`, 'iu').exec(value);
  if (ending === null) return undefined;
  const address = splitOne(ending[1] ?? '', stateOf(ending, 2), '');
  return address === undefined ? undefined : [address];
}
