// SPDX-License-Identifier: AGPL-3.0-only
//
// What a brand portrait is (#4210): Markdown opening with a one-line headline, then four sections
// in order, with three to five values and three to eight quotes. Every quote is the client's own
// words, found in the answers the pack was made from whatever its quote marks, dashes, spaces and
// capitals. Pure. A fault names a section or a quote's place and quotes nothing.

export const PORTRAIT_SECTIONS = [
  'What you care about',
  'How you sound',
  'What makes you the guide',
  'In your own words',
] as const;

export const PORTRAIT_LIMIT = 20_000;

/** A shorter quote could be found in anybody's answers. */
const SHORTEST_QUOTE = 12;

const folded = (text: string): string =>
  text
    .replaceAll(/[‘’]/gu, "'")
    .replaceAll(/[“”]/gu, '"')
    .replaceAll(/[–—]/gu, '-')
    .split(/\s+/u)
    .filter((word) => word !== '')
    .join(' ')
    .toLowerCase();

/** Every text an answer holds, wherever it lies. */
function textsOf(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap((one) => textsOf(one));
}

/** The quotes of the last section: each run of `>` lines, without its marks. */
function quotesOf(section: string): readonly string[] {
  const quotes: string[][] = [];
  let open = false;
  for (const line of section.split('\n')) {
    const quoted = line.startsWith('>');
    if (quoted && !open) quotes.push([]);
    if (quoted) quotes.at(-1)?.push(line.slice(1).trim());
    open = quoted;
  }
  return quotes.map((lines) => lines.join(' ').trim());
}

/** What is wrong with a portrait of the client who gave `answers`, or undefined. */
export function portraitFault(value: unknown, answers: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > PORTRAIT_LIMIT ||
    value.includes('\u0000') ||
    /[\uD800-\uDFFF]/u.test(value)
  )
    return `Send portrait as Markdown text of at most ${PORTRAIT_LIMIT} characters.`;
  const body = value.replaceAll(/\r\n?/gu, '\n');
  if (!/^\uFEFF?# \S/u.test(body)) return 'Open the portrait with a one-line # headline.';
  const [, ...sections] = body.split(/^## .+$/mu);
  const titles = [...body.matchAll(/^## (.+?)[ \t]*$/gmu)].map((found) => found[1]);
  if (titles.join('\n') !== PORTRAIT_SECTIONS.join('\n'))
    return `Give the portrait these ## sections, in order: ${PORTRAIT_SECTIONS.join(', ')}.`;
  const values = sections[0]?.match(/^- \*\*.+?\*\*/gmu)?.length ?? 0;
  if (values < 3 || values > 5)
    return 'Write three to five "- **Value.** how it shows" lines under What you care about.';
  const quotes = quotesOf(sections[3] ?? '');
  if (quotes.length < 3 || quotes.length > 8)
    return 'Give three to eight > quotes under In your own words.';
  const said = textsOf(answers).map((text) => folded(text));
  const wrong = quotes.findIndex((quote) => {
    const words = folded(quote.replaceAll(/^["“”\s]+|["“”\s]+$/gu, ''));
    return words.length < SHORTEST_QUOTE || !said.some((text) => text.includes(words));
  });
  return wrong === -1
    ? undefined
    : `Quote ${wrong + 1} is not in the client’s submitted answers, word for word.`;
}
