// SPDX-License-Identifier: AGPL-3.0-only
//
// What a brand voice pack holds (#2739): thirteen guidance parts, each Markdown under its own
// name, and sixteen writing samples, two for each of eight writing jobs. Pure, so the server and
// the web read one shape. A sample's fields keep the names the operator's package gives them.
//
// `packContentOf` answers the pack, or which operand is wrong and why. Its words name a part, a
// sample's place in the list or a field, never what was sent: a pack is made from a client's own
// answers, so a refusal must not carry any of it.

import type { VoiceDefinition } from './definition.ts';

/** The thirteen parts in reading order, each with the title a reader sees. */
export const VOICE_PACK_PARTS = [
  { key: 'guide', title: 'Brand and voice guide' },
  { key: 'tone', title: 'Tone and personality' },
  { key: 'pillars', title: 'Messaging pillars' },
  { key: 'vocab', title: 'Customer vocabulary' },
  { key: 'objections', title: 'Objections and FAQs' },
  { key: 'proof', title: 'Proof and testimonials' },
  { key: 'personas', title: 'Audience personas' },
  { key: 'donts', title: 'Do and don’t say' },
  { key: 'compliance', title: 'Compliance guardrails' },
  { key: 'followup', title: 'Follow-up questions' },
  { key: 'channels', title: 'Channel playbook' },
  { key: 'storybrand', title: 'StoryBrand page pattern' },
  { key: 'overrides', title: 'Alignment overrides' },
] as const;

export type VoicePackPartKey = (typeof VOICE_PACK_PARTS)[number]['key'];
export type VoicePackParts = Readonly<Record<VoicePackPartKey, string>>;

export interface VoicePackSample {
  readonly id: string;
  readonly job: string;
  readonly channel: string;
  readonly audience: string;
  readonly text: string;
  readonly why: string;
  readonly from_levers: readonly string[];
  readonly source_ids: readonly string[];
}

export interface VoicePackContent {
  readonly parts: VoicePackParts;
  readonly samples: readonly VoicePackSample[];
}

export type VoicePackChecked =
  | { readonly ok: true; readonly content: VoicePackContent }
  | { readonly ok: false; readonly field: 'parts' | 'samples'; readonly fix: string };

const SAMPLES = 16;
const PER_JOB = 2;
const MAX_PART = 100_000;
const MAX_SAMPLE_TEXT = 20_000;
const MAX_LABEL = 200;
const MAX_SOURCES = 200;

/** Parts every sample must be written from. */
const MUST_CITE = ['guide', 'compliance', 'donts'] as const;

/** Empty until the first refined round folds the client's corrections in. */
const MAY_BE_BLANK: ReadonlySet<string> = new Set(['overrides']);

const PART_KEYS: ReadonlySet<string> = new Set(VOICE_PACK_PARTS.map((part) => part.key));
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SAMPLE_TEXTS = [
  ['channel', MAX_LABEL],
  ['audience', MAX_LABEL],
  ['text', MAX_SAMPLE_TEXT],
  ['why', MAX_SAMPLE_TEXT],
] as const;
const SAMPLE_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'job',
  ...SAMPLE_TEXTS.map(([field]) => field),
  'from_levers',
  'source_ids',
]);

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text the database can hold: within its length, no null character, no half of a pair. */
const isText = (value: unknown, most: number): value is string =>
  typeof value === 'string' &&
  value.length <= most &&
  !value.includes('\u0000') &&
  !/[\uD800-\uDFFF]/u.test(value);

const isFilled = (value: unknown, most: number): value is string =>
  isText(value, most) && value.trim().length > 0;

const isKebab = (value: unknown): value is string => isText(value, MAX_LABEL) && KEBAB.test(value);

/** What is wrong with the parts, or undefined; it names a part and quotes none of it. */
export function voicePackPartsFault(value: unknown): string | undefined {
  if (!isObject(value)) return 'Send parts as an object with the thirteen parts by name.';
  if (Object.keys(value).some((key) => !PART_KEYS.has(key)))
    return `Send only these parts: ${[...PART_KEYS].join(', ')}.`;
  for (const { key } of VOICE_PACK_PARTS) {
    if (!Object.hasOwn(value, key)) return `Send the part ${key}; it is missing.`;
    if (!isText(value[key], MAX_PART))
      return `Send the part ${key} as text of at most ${MAX_PART} characters.`;
    if (!MAY_BE_BLANK.has(key) && value[key].trim() === '')
      return `Write the part ${key}; it is empty.`;
  }
  return undefined;
}

/** What is wrong with one sample, or undefined. */
function sampleFault(value: unknown, sources: ReadonlySet<string>): string | undefined {
  if (!isObject(value)) return 'is not an object';
  if (Object.keys(value).some((key) => !SAMPLE_FIELDS.has(key)))
    return `has a field besides ${[...SAMPLE_FIELDS].join(', ')}`;
  const { id, job, from_levers: levers, source_ids: cited } = value;
  if (!isKebab(job)) return 'needs its job in lower case with dashes';
  if (!isKebab(id) || !id.startsWith(`${job}-`))
    return 'needs an id in lower case with dashes that starts with its job';
  for (const [field, most] of SAMPLE_TEXTS) {
    if (!isFilled(value[field], most))
      return `needs ${field} as text of at most ${most} characters`;
  }
  if (
    !Array.isArray(levers) ||
    levers.length > PART_KEYS.size ||
    !levers.every((one) => typeof one === 'string' && PART_KEYS.has(one)) ||
    !MUST_CITE.every((key) => levers.includes(key))
  )
    return `needs from_levers naming parts of this pack, ${MUST_CITE.join(', ')} among them`;
  if (
    !Array.isArray(cited) ||
    cited.length === 0 ||
    cited.length > MAX_SOURCES ||
    !cited.every((one) => typeof one === 'string' && sources.has(one))
  )
    return 'needs source_ids naming questions of the questionnaire the client submitted';
  return undefined;
}

/** What is wrong with the samples, or undefined. */
function samplesFault(value: unknown, definition: VoiceDefinition): string | undefined {
  if (!Array.isArray(value) || value.length !== SAMPLES)
    return `Send samples as a list of exactly ${SAMPLES}.`;
  const sources = new Set(definition.questions.map((question) => question.sourceId));
  const samples = Array.from(value as unknown[]);
  for (const [index, sample] of samples.entries()) {
    const fault = sampleFault(sample, sources);
    if (fault !== undefined) return `Sample ${index + 1} ${fault}.`;
  }
  const checked = samples as readonly VoicePackSample[];
  if (new Set(checked.map((sample) => sample.id)).size !== SAMPLES)
    return 'Give every sample an id of its own.';
  const jobs = new Map<string, number>();
  for (const { job } of checked) jobs.set(job, (jobs.get(job) ?? 0) + 1);
  return jobs.size * PER_JOB === SAMPLES && [...jobs.values()].every((held) => held === PER_JOB)
    ? undefined
    : `Send ${PER_JOB} samples for each of ${SAMPLES / PER_JOB} jobs.`;
}

/** The pack's parts and samples checked against the release the client submitted. */
export function packContentOf(
  parts: unknown,
  samples: unknown,
  definition: VoiceDefinition,
): VoicePackChecked {
  const inParts = voicePackPartsFault(parts);
  if (inParts !== undefined) return { ok: false, field: 'parts', fix: inParts };
  const inSamples = samplesFault(samples, definition);
  if (inSamples !== undefined) return { ok: false, field: 'samples', fix: inSamples };
  return {
    ok: true,
    content: { parts: parts as VoicePackParts, samples: samples as readonly VoicePackSample[] },
  };
}
