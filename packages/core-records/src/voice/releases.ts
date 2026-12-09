// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire release registry: every released definition kept and looked up by its
// version, one current per form, and the carry of a client's answers from one release to a
// later one. A wording or option change is a new release, never an edit of a live one, so a
// client's answers keep the release they were given on until a teammate moves them.
//
// A release names the release it follows (`mapping.from`) and, per question source id, which
// earlier option code each of its codes is. A question is unchanged when its source id, prompt,
// kind, control, choice source and option labels are the earlier one's; its answer is carried,
// each option code translated through the mapping (or kept, where the same code reads the same
// label), never matched by its words. Anything else starts unanswered. A carried answer is then
// checked against the later release with the other carried answers, and one that no longer
// passes (a choice its source no longer offers) is left behind too.
//
// Registering checks the release against the one it follows and throws, naming the question, on
// a mapping that names an option either release lacks, maps one label onto another, misses an
// option of an unchanged question whose code moved, or sends two of its options to one code. So
// a release's content and mapping are proven when the module that registers it loads
// (`docs/local/questionnaire-releases.md`). Pure: the server's stores and any screen read the
// same registry. The brand voice v5 release is registered here; another form's module its own.

import { VOICE_V5, type VoiceDefinition, type VoiceQuestion } from './definition.ts';
import { checkVoiceAnswer } from './check.ts';
import { valuesOf, type VoiceAnswer, type VoiceAnswers } from './rules.ts';

/** The form a client's brand voice questionnaire is. */
export const BRAND_VOICE_FORM = 'brand-voice';

/** Per question source id, each earlier option code's code in this release. */
export interface ReleaseMapping {
  /** The version this release follows. */
  readonly from: string;
  readonly options: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface QuestionnaireRelease {
  readonly form: string;
  readonly version: string;
  readonly definition: VoiceDefinition;
  readonly mapping: ReleaseMapping | null;
}

export interface ReleaseToRegister {
  readonly form: string;
  readonly definition: VoiceDefinition;
  readonly mapping?: ReleaseMapping;
  /** Makes this the release a new client starts on. */
  readonly current?: boolean;
}

/** Why an upgrade cannot go ahead: an unknown target, not a later one, or none the chain reaches. */
export type UpgradeRefusal = 'unknown-version' | 'not-newer' | 'not-reachable';

export type VoiceUpgradePlan =
  | { readonly ok: true; readonly steps: readonly QuestionnaireRelease[] }
  | { readonly ok: false; readonly reason: UpgradeRefusal };

export type VoiceCarry =
  | {
      readonly ok: true;
      readonly answers: VoiceAnswers;
      /** The later release's question codes that received an answer. */
      readonly carried: readonly string[];
      /** The earlier release's question codes whose answer was not carried. */
      readonly notCarried: readonly string[];
    }
  | { readonly ok: false; readonly reason: UpgradeRefusal };

interface Form {
  /** Every release, in the order registered: a release follows only one registered before it. */
  readonly releases: QuestionnaireRelease[];
  current: QuestionnaireRelease | undefined;
}

const forms = new Map<string, Form>();

function fail(version: string, message: string): never {
  throw new Error(`questionnaire release ${version}: ${message}`);
}

const labels = (question: VoiceQuestion): string =>
  JSON.stringify(question.options.map((option) => option.text).toSorted());

/** Unchanged: what a client answered means the same in both releases. */
function unchanged(before: VoiceQuestion, after: VoiceQuestion): boolean {
  return (
    before.sourceId === after.sourceId &&
    before.prompt === after.prompt &&
    before.kind === after.kind &&
    JSON.stringify(before.control) === JSON.stringify(after.control) &&
    before.dependency?.mode === after.dependency?.mode &&
    before.dependency?.sourceId === after.dependency?.sourceId &&
    labels(before) === labels(after)
  );
}

/** An earlier option code's code in the later question, or undefined when it has none. */
function translated(
  mapping: ReleaseMapping,
  before: VoiceQuestion,
  after: VoiceQuestion,
  code: string,
): string | undefined {
  const mapped = mapping.options[before.sourceId]?.[code];
  if (mapped !== undefined) return mapped;
  const was = before.options.find((option) => option.code === code);
  const same = after.options.find((option) => option.code === code);
  return was !== undefined && same?.text === was.text ? code : undefined;
}

const bySource = (definition: VoiceDefinition): ReadonlyMap<string, VoiceQuestion> =>
  new Map(definition.questions.map((question) => [question.sourceId, question]));

function checkMapping(
  earlier: QuestionnaireRelease,
  later: VoiceDefinition,
  mapping: ReleaseMapping,
): void {
  const before = bySource(earlier.definition);
  const after = bySource(later);
  for (const [sourceId, codes] of Object.entries(mapping.options)) {
    const was = before.get(sourceId);
    const now = after.get(sourceId);
    if (was === undefined || now === undefined)
      fail(later.version, `${sourceId} is not a question of both releases`);
    for (const [from, to] of Object.entries(codes)) {
      const old = was.options.find((option) => option.code === from);
      const next = now.options.find((option) => option.code === to);
      if (old === undefined)
        fail(later.version, `${sourceId}: ${from} is not an option of ${earlier.version}`);
      if (next === undefined)
        fail(later.version, `${sourceId}: ${to} is not an option of ${later.version}`);
      if (old.text !== next.text)
        fail(
          later.version,
          `${sourceId}: ${from} reads "${old.text}" but ${to} reads "${next.text}"`,
        );
    }
  }
  for (const now of later.questions) {
    const was = before.get(now.sourceId);
    if (was === undefined || !unchanged(was, now)) continue;
    // Each earlier option lands on a code of its own, or an answer ticking two would not carry.
    const landed = new Map<string, string>();
    for (const option of was.options) {
      const code = translated(mapping, was, now, option.code);
      if (code === undefined)
        fail(later.version, `${now.sourceId}: ${option.code} has no code in ${later.version}`);
      const first = landed.get(code);
      if (first !== undefined)
        fail(later.version, `${now.sourceId}: ${first} and ${option.code} both map to ${code}`);
      landed.set(code, option.code);
    }
  }
}

/**
 * Registers a release of a form: kept for good, looked up by its version, and the form's current
 * release when `current`. Throws, naming the release, on a version already released, a mapping
 * from a release that is not one of this form's, and a mapping that is wrong for the two.
 */
export function registerQuestionnaireRelease(release: ReleaseToRegister): QuestionnaireRelease {
  const { form, definition } = release;
  const version = definition.version;
  const known = forms.get(form) ?? { releases: [], current: undefined };
  if (known.releases.some((one) => one.version === version))
    fail(version, `${version} is already released`);
  const mapping = release.mapping ?? null;
  if (mapping !== null) {
    const earlier = known.releases.find((one) => one.version === mapping.from);
    if (earlier === undefined) fail(version, `maps from ${mapping.from}, which is not released`);
    checkMapping(earlier, definition, mapping);
  }
  const made: QuestionnaireRelease = Object.freeze({ form, version, definition, mapping });
  known.releases.push(made);
  if (release.current === true || known.current === undefined) known.current = made;
  forms.set(form, known);
  return made;
}

/** The release of this form with this version, or undefined. */
export function questionnaireRelease(
  form: string,
  version: string,
): QuestionnaireRelease | undefined {
  return forms.get(form)?.releases.find((one) => one.version === version);
}

/** The release a new client of this form starts on. Throws for a form with no release. */
export function currentQuestionnaireRelease(form: string): QuestionnaireRelease {
  const current = forms.get(form)?.current;
  if (current === undefined) throw new Error(`questionnaire releases: ${form} has no release`);
  return current;
}

/** Where a release stands in its form's order, later releases higher; -1 for none. */
export function releaseRank(form: string, version: string): number {
  return forms.get(form)?.releases.findIndex((one) => one.version === version) ?? -1;
}

/**
 * The releases from `from` (not included) to `to`, each following the one before, or why
 * there are none: `to` is not released, is `from` or comes before it, or no chain of mappings
 * leads from `from` to it.
 */
export function planVoiceUpgrade(form: string, from: string, to: string): VoiceUpgradePlan {
  const target = questionnaireRelease(form, to);
  if (target === undefined) return { ok: false, reason: 'unknown-version' };
  if (to === from || releaseRank(form, to) < releaseRank(form, from))
    return { ok: false, reason: 'not-newer' };
  const steps: QuestionnaireRelease[] = [];
  let at: QuestionnaireRelease | undefined = target;
  while (at !== undefined && at.version !== from) {
    steps.unshift(at);
    at = at.mapping === null ? undefined : questionnaireRelease(form, at.mapping.from);
  }
  return at === undefined ? { ok: false, reason: 'not-reachable' } : { ok: true, steps };
}

/** One answer moved onto a later question: its option codes translated, or undefined. */
function carryOne(
  mapping: ReleaseMapping,
  before: VoiceQuestion,
  after: VoiceQuestion,
  answer: VoiceAnswer,
): VoiceAnswer | undefined {
  if (before.options.length === 0 || before.dependency?.mode === 'text-entries') return answer;
  const codes = new Set(before.options.map((option) => option.code));
  const values = valuesOf(answer.main).map((value) =>
    codes.has(value) ? translated(mapping, before, after, value) : value,
  );
  if (values.some((value) => value === undefined)) return undefined;
  const main = Array.isArray(answer.main) ? (values as string[]) : (values[0] ?? answer.main);
  return { main, followup: answer.followup, note: answer.note };
}

/**
 * The answers that pass their question's check with each other. Leaving one behind can fail
 * another (a choice built from it), so it checks again until every answer left passes.
 */
function passingOnly(definition: VoiceDefinition, answers: VoiceAnswers): VoiceAnswers {
  const passing = Object.entries(answers).filter(
    ([code, answer]) => checkVoiceAnswer(definition, answers, code, answer).ok,
  );
  return passing.length === Object.keys(answers).length
    ? answers
    : passingOnly(definition, Object.fromEntries(passing));
}

/** One step: the answers on `step`'s earlier release carried onto it. */
function carryStep(
  earlier: VoiceDefinition,
  step: QuestionnaireRelease,
  answers: VoiceAnswers,
): VoiceAnswers {
  const mapping = step.mapping as ReleaseMapping;
  const after = new Map(step.definition.questions.map((question) => [question.sourceId, question]));
  const moved: Record<string, VoiceAnswer> = {};
  for (const before of earlier.questions) {
    const answer = Object.hasOwn(answers, before.code) ? answers[before.code] : undefined;
    const now = after.get(before.sourceId);
    if (answer === undefined || now === undefined || !unchanged(before, now)) continue;
    const carried = carryOne(mapping, before, now, answer);
    if (carried !== undefined) moved[now.code] = carried;
  }
  return passingOnly(step.definition, moved);
}

/**
 * A client's answers on release `from` carried to the later release `to`, step by step along
 * the mappings between them. The answers given are not changed.
 */
export function carryVoiceAnswers(
  form: string,
  from: string,
  to: string,
  answers: VoiceAnswers,
): VoiceCarry {
  const plan = planVoiceUpgrade(form, from, to);
  if (!plan.ok) return plan;
  const start = (questionnaireRelease(form, from) as QuestionnaireRelease).definition;
  let definition = start;
  let held: VoiceAnswers = answers;
  for (const step of plan.steps) {
    held = carryStep(definition, step, held);
    definition = step.definition;
  }
  const carried = Object.keys(held);
  const reached = new Set(carried);
  // An earlier answer is left behind when its question's line of releases ends unanswered.
  const last = new Map(definition.questions.map((question) => [question.sourceId, question.code]));
  const notCarried = start.questions
    .filter((question) => Object.hasOwn(answers, question.code))
    .filter((question) => !reached.has(last.get(question.sourceId) ?? ''))
    .map((question) => question.code);
  return { ok: true, answers: held, carried, notCarried };
}

registerQuestionnaireRelease({ form: BRAND_VOICE_FORM, definition: VOICE_V5, current: true });
