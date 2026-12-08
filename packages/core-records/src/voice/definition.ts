// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire as content (#2714, spec #2712). The voice app's v5 bank
// (voice-generator content/questionnaire-v5.json at e7f9870) is copied byte for byte beside this
// file, with the two controls it took from the voice app's effective-controls.json folded into
// their entries. `questionnaire-v5-display.json` holds the voice app's display overrides
// (src/questionnaire-controls.ts) that reach v5 questions: wording, and for voice-2-3 and
// voice-2-12 the kind and follow-up the rules read. `tests/records/voice-bank-digest.test.ts`
// proves the copy.
//
// Question and option codes never change; a wording change is a new version. The loader checks
// the content's shape and cross-references and refuses a bank that breaks them, so the rules
// never meet a dangling code. No database, network or clock: the server and the web load it alike.

import bank from './questionnaire-v5.json' with { type: 'json' };
import display from './questionnaire-v5-display.json' with { type: 'json' };

export type VoiceKind = 'yn' | 'short' | 'line' | 'pick' | 'tick' | 'likert';

export type VoiceControl =
  | { readonly kind: 'default' }
  | { readonly kind: 'conditional-text' }
  | { readonly kind: 'dependent-priority' }
  | { readonly kind: 'paragraph-columns' }
  | { readonly kind: 'repeatable-text'; readonly minimumRows: number }
  | { readonly kind: 'repeatable-fields'; readonly fields: readonly string[] }
  | { readonly kind: 'repeatable-lines'; readonly entryLabel: string; readonly help: string }
  | { readonly kind: 'website-words'; readonly urlLabel: string; readonly wordsLabel: string };

export interface VoiceOption {
  readonly code: string;
  readonly text: string;
}

export interface VoiceQuestion {
  readonly code: string;
  readonly sourceId: string;
  readonly section: string;
  readonly group: string;
  readonly prompt: string;
  readonly note: string;
  /** The kind the client answers in, after the display overrides (voice-2-3 reads Yes or No). */
  readonly kind: VoiceKind;
  /** The kind the bank entry itself gives, which the digest names. */
  readonly bankKind: VoiceKind;
  /** The follow-up box's label; empty when the question has none. */
  readonly followupPrompt: string;
  readonly options: readonly VoiceOption[];
  readonly examples: readonly (readonly string[])[];
  readonly control: VoiceControl;
  readonly presentation: 'searchable-dropdown' | null;
  /** Shown only when another question's answer is this (a list: any of these). */
  readonly visibleWhen: {
    readonly sourceId: string;
    readonly main: string | readonly string[];
  } | null;
  /** A choice list built from another question's answer. */
  readonly dependency: {
    readonly sourceId: string;
    readonly mode: 'selected-options' | 'text-entries';
    readonly optionMap: Readonly<Record<string, string>>;
  } | null;
  readonly exclusiveOptions: readonly string[];
  readonly customDetail: readonly string[];
  readonly optionalStep: boolean;
}

export interface VoiceSection {
  readonly title: string;
  readonly questionCodes: readonly string[];
}

export interface VoiceDefinition {
  readonly version: string;
  readonly questions: readonly VoiceQuestion[];
  readonly sections: readonly VoiceSection[];
}

/** The voice app commit the v5 bank and its display overrides were copied from. */
export const VOICE_V5_SOURCE_COMMIT = 'e7f9870e2f287b05da1db694ca84dfe0ffb4d46c';

const KINDS: ReadonlySet<string> = new Set(['yn', 'short', 'line', 'pick', 'tick', 'likert']);
const OVERRIDE_KEYS: ReadonlySet<string> = new Set(['prompt', 'note', 'kind', 'followup']);

type Raw = Readonly<Record<string, unknown>>;

function fail(where: string, message: string): never {
  throw new Error(`voice definition: ${where}: ${message}`);
}

function record(value: unknown, where: string): Raw {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail(where, 'is not an object');
  return value as Raw;
}

function text(raw: Raw, key: string, where: string, fallback?: string): string {
  const value = raw[key] ?? fallback;
  if (typeof value !== 'string') fail(where, `${key} is not text`);
  return value;
}

function list(raw: Raw, key: string, where: string): readonly unknown[] {
  const value = raw[key] ?? [];
  if (!Array.isArray(value)) fail(where, `${key} is not a list`);
  return value;
}

function texts(raw: Raw, key: string, where: string): readonly string[] {
  const values = list(raw, key, where);
  if (!values.every((value) => typeof value === 'string'))
    fail(where, `${key} holds a non-text entry`);
  return values as readonly string[];
}

function kindOf(value: string, where: string): VoiceKind {
  if (!KINDS.has(value)) fail(where, `kind "${value}" is not one the rules know`);
  return value as VoiceKind;
}

function controlOf(raw: Raw, where: string): VoiceControl {
  const kind = text(raw, 'control', where, 'default');
  switch (kind) {
    case 'default':
    case 'conditional-text':
    case 'dependent-priority':
    case 'paragraph-columns':
      return { kind };
    case 'repeatable-text': {
      const minimumRows = raw['minimum_rows'] ?? 1;
      if (!Number.isInteger(minimumRows) || (minimumRows as number) < 1)
        fail(where, 'minimum_rows is not a positive whole number');
      return { kind, minimumRows: minimumRows as number };
    }
    case 'repeatable-fields': {
      const fields = texts(raw, 'row_fields', where);
      if (fields.length === 0) fail(where, 'row_fields is empty');
      return { kind, fields };
    }
    case 'repeatable-lines':
      return {
        kind,
        entryLabel: text(raw, 'entry_label', where, ''),
        help: text(raw, 'help', where, ''),
      };
    case 'website-words':
      return {
        kind,
        urlLabel: text(raw, 'url_label', where, ''),
        wordsLabel: text(raw, 'words_label', where, ''),
      };
    default:
      return fail(where, `control "${kind}" is not one the rules know`);
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

function readOptions(raw: Raw, code: string): readonly VoiceOption[] {
  const options = list(raw, 'options', code).map((entry): VoiceOption => {
    const option = record(entry, `${code} option`);
    return { code: text(option, 'code', code), text: text(option, 'text', code) };
  });
  const codes = new Set(options.map((option) => option.code));
  if (codes.size !== options.length) fail(code, 'an option code appears twice');
  for (const key of ['exclusive_options', 'custom_detail']) {
    for (const option of texts(raw, key, code)) {
      if (!codes.has(option)) fail(code, `names option ${option}, which it does not have`);
    }
  }
  return options;
}

function readVisibleWhen(raw: Raw, code: string): VoiceQuestion['visibleWhen'] {
  if (raw['visible_when'] === undefined) return null;
  const visible = record(raw['visible_when'], `${code} visible_when`);
  const main = visible['main'];
  if (typeof main === 'string') return { sourceId: text(visible, 'source_id', code), main };
  return { sourceId: text(visible, 'source_id', code), main: texts(visible, 'main', code) };
}

function readDependency(
  raw: Raw,
  code: string,
  options: readonly VoiceOption[],
): VoiceQuestion['dependency'] {
  if (raw['dependency'] === undefined) return null;
  const dependency = record(raw['dependency'], `${code} dependency`);
  const mode = dependency['mode'];
  if (mode !== 'selected-options' && mode !== 'text-entries')
    fail(code, 'dependency mode is unknown');
  const optionMap = record(dependency['option_map'] ?? {}, `${code} option_map`);
  for (const [from, to] of Object.entries(optionMap)) {
    if (!options.some((option) => option.code === from) || typeof to !== 'string')
      fail(code, `option_map entry ${from} is wrong`);
  }
  return {
    sourceId: text(dependency, 'source_id', code),
    mode,
    optionMap: optionMap as Record<string, string>,
  };
}

function readQuestion(raw: Raw, overrides: Raw): VoiceQuestion {
  const code = text(raw, 'code', 'question');
  const sourceId = text(raw, 'source_id', code);
  const override = Object.hasOwn(overrides, sourceId)
    ? record(overrides[sourceId], `${code} override`)
    : {};
  for (const key of Object.keys(override))
    if (!OVERRIDE_KEYS.has(key)) fail(code, `override ${key} is unknown`);
  const bankKind = kindOf(text(raw, 'type', code), code);
  const presentation = raw['presentation'] ?? null;
  if (presentation !== null && presentation !== 'searchable-dropdown')
    fail(code, 'presentation is unknown');
  const options = readOptions(raw, code);
  return {
    code,
    sourceId,
    section: text(raw, 'section', code),
    group: text(raw, 'group', code, ''),
    prompt: text(override, 'prompt', code, text(raw, 'prompt', code)),
    note: text(override, 'note', code, text(raw, 'note', code, '')),
    kind: kindOf(text(override, 'kind', code, bankKind), code),
    bankKind,
    followupPrompt: text(override, 'followup', code, text(raw, 'followup', code, '')),
    options,
    examples: list(raw, 'examples', code).map((pair) => texts({ pair }, 'pair', code)),
    control: controlOf(raw, code),
    presentation,
    visibleWhen: readVisibleWhen(raw, code),
    dependency: readDependency(raw, code, options),
    exclusiveOptions: texts(raw, 'exclusive_options', code),
    customDetail: texts(raw, 'custom_detail', code),
    optionalStep: raw['optional_step'] === true,
  };
}

// Every code and source_id once; every question a rule names is in the bank, and every option
// an option_map names is its source's.
function checkReferences(questions: readonly VoiceQuestion[], overrides: Raw): void {
  const bySource = new Map(questions.map((question) => [question.sourceId, question]));
  if (
    bySource.size !== questions.length ||
    new Set(questions.map((q) => q.code)).size !== questions.length
  ) {
    fail('bank', 'a code or source_id appears twice');
  }
  for (const key of Object.keys(overrides))
    if (!bySource.has(key)) fail('display', `override ${key} names no question`);
  for (const question of questions) {
    for (const source of [question.visibleWhen?.sourceId, question.dependency?.sourceId]) {
      if (source !== undefined && !bySource.has(source))
        fail(question.code, `depends on ${source}, which is not in the bank`);
    }
    const parent = bySource.get(question.dependency?.sourceId ?? '');
    for (const to of Object.values(question.dependency?.optionMap ?? {})) {
      if (!parent?.options.some((option) => option.code === to))
        fail(question.code, `option_map names ${to}, not an option of its source`);
    }
  }
}

/**
 * Reads a bank and its display overrides into a checked, frozen definition. Throws, naming the
 * question, on a bank whose shape or cross-references are wrong.
 */
export function loadVoiceDefinition(content: {
  readonly bank: unknown;
  readonly display: unknown;
}): VoiceDefinition {
  const rawBank = record(content.bank, 'bank');
  const rawDisplay = record(content.display, 'display');
  const version = text(rawBank, 'version', 'bank');
  if (text(rawDisplay, 'version', 'display') !== version) fail('display', `is not for ${version}`);
  const overrides = record(rawDisplay['overrides'], 'display overrides');
  const questions = list(rawBank, 'questions', 'bank').map((entry, index) =>
    readQuestion(record(entry, `question ${index}`), overrides),
  );
  if (questions.length === 0) fail('bank', 'holds no question');
  checkReferences(questions, overrides);
  const titles = [...new Set(questions.map((question) => question.section))];
  const sections = titles.map((title) => ({
    title,
    questionCodes: questions
      .filter((question) => question.section === title)
      .map((question) => question.code),
  }));
  return deepFreeze({ version, questions, sections });
}

/** The v5 brand voice questionnaire, as every client answers it. */
export const VOICE_V5: VoiceDefinition = loadVoiceDefinition({ bank, display });
