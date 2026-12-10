// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's prefill offers ("Use this"): the prefill map (`website-prefill.ts`) worked
// out against one client's own brand voice answers and earlier website answers, as the voice
// app's src/prefill.ts works it out at 0cef403 (computePrefill's offers). An ABN is cut to its
// eleven digits, an address split into rows (`website-address.ts`, an entry it cannot split shown
// as written and never filled), ticked networks made rows, a web address cut to its host, a
// row's columns read from one earlier row so two columns never come from two people.
//
// An offer is only ever an offer: nothing here writes, a "copy" entry is offered like a "show"
// one, and accepting one is an ordinary `questionnaire.answer`. A question holding any answer, or
// answered in the latest website submission, is never offered over. Every value offered is one
// `checkVoiceAnswer` takes for its question as it stands; an offer with nothing to fill (only
// addresses that would not split) has a null value and only shows them as written. The account's
// sign-in email is not a brand voice answer, so its entries offer nothing here. Pure: the caller
// reads the answers.

import { checkVoiceAnswer } from './check.ts';
import type { VoiceDefinition, VoiceQuestion } from './definition.ts';
import { answerOf, type VoiceAnswer, type VoiceAnswers } from './rules.ts';
import { ADDRESS_LONGEST, auAddresses } from './website-address.ts';
import {
  abnDigits,
  decodeRow,
  domainOf,
  encodeRow,
  fieldsOf,
  hasContent,
  listed,
  rowsOf,
  textOf,
  wholeRow,
} from './website-offer-text.ts';
import type { WebsiteDefinition, WebsitePrefill, WebsiteQuestion } from './website-definition.ts';

/** Where an offer came from: the client's brand voice answers, or their earlier website answers. */
export type WebsiteOfferSource = 'brand_voice' | 'website';

export interface WebsiteOffer {
  readonly code: string;
  /** What "Use this" saves, or null when nothing can be filled and the offer only shows `text`. */
  readonly value: VoiceAnswer | null;
  /** What the offer reads as, with any entry that could not be split shown as written. */
  readonly text: string;
  readonly from: readonly WebsiteOfferSource[];
}

type Piece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'rows'; readonly rows: readonly string[]; readonly unread: readonly string[] };

interface Source {
  readonly definition: VoiceDefinition;
  readonly answers: VoiceAnswers;
  readonly question: VoiceQuestion;
  readonly part: string;
}

/** Each address of a source as a row of the target, or the entry as written when it will not split. */
function addressRows(entry: WebsitePrefill, target: WebsiteQuestion, source: Source): Piece {
  const { question } = source;
  const answer = answerOf(source.answers, question.code);
  const inRows = question.control.kind === 'repeatable-fields' || Array.isArray(answer?.main);
  // Each row, or each line of a text, as saved, ends and all: measured before it is trimmed below.
  const saved = inRows
    ? listed(answer?.main)
    : textOf(source.definition, source.answers, question, source.part, true).split('\n');
  const entries = inRows ? rowsOf(question, answer?.main ?? '').map((row) => wholeRow(row)) : saved;
  const fields = fieldsOf(target);
  const map = entry.map ?? {};
  const rows: string[] = [];
  const unread: string[] = [];
  for (const [index, item] of entries.entries()) {
    const raw = item.trim();
    if (raw === '') continue;
    const long = (saved[index] ?? item).length > ADDRESS_LONGEST;
    const split = long ? undefined : auAddresses(raw);
    if (split === undefined) unread.push(raw);
    else
      for (const address of split) {
        const values = fields.map((label) => {
          const part = (['name', 'street', 'place'] as const).find((key) => map[key] === label);
          return part === undefined ? '' : address[part];
        });
        rows.push(encodeRow(fields, values));
      }
  }
  return { kind: 'rows', rows, unread };
}

/** The source's ticked options its map names, each a row with its label in the entry's column. */
function tickRows(entry: WebsitePrefill, target: WebsiteQuestion, source: Source): Piece {
  const fields = fieldsOf(target);
  const column = fields.indexOf(entry.column ?? '');
  const answer = answerOf(source.answers, source.question.code);
  const keys =
    'optionKeys' in source.question ? (source.question as WebsiteQuestion).optionKeys : [];
  const rows = listed(answer?.main).flatMap((code) => {
    const at = source.question.options.findIndex((option) => option.code === code);
    const option = source.question.options[at];
    const label = option === undefined ? undefined : entry.map?.[keys[at] ?? option.text];
    return label === undefined || column < 0
      ? []
      : [
          encodeRow(
            fields,
            fields.map((_, index) => (index === column ? label : '')),
          ),
        ];
  });
  return { kind: 'rows', rows, unread: [] };
}

const asText = (value: string): Piece | undefined =>
  value === '' ? undefined : { kind: 'text', text: value };

/** One source through its entry's transform; undefined when it holds no usable value. */
function transform(
  entry: WebsitePrefill,
  target: WebsiteQuestion,
  source: Source,
  anchors: Map<string, number>,
): Piece | undefined {
  const { definition, answers, question, part } = source;
  switch (entry.transform) {
    case 'text':
      return asText(textOf(definition, answers, question, part));
    case 'abn-digits':
      return asText(abnDigits(textOf(definition, answers, question, part)));
    case 'domain':
      return asText(domainOf(textOf(definition, answers, question, part)));
    case 'field': {
      const rows = rowsOf(question, answerOf(answers, question.code)?.main ?? '');
      const anchor = anchors.get(question.code);
      if (anchor !== undefined) return asText(rows[anchor]?.[part] ?? '');
      const index = rows.findIndex((row) => (row[part] ?? '') !== '');
      if (index < 0) return undefined;
      anchors.set(question.code, index);
      return asText(rows[index]?.[part] ?? '');
    }
    case 'au-address':
      return addressRows(entry, target, source);
    case 'ticks-to-rows':
      return tickRows(entry, target, source);
    default:
      return undefined;
  }
}

interface Found {
  readonly piece: Piece;
  readonly from: WebsiteOfferSource;
}

interface Inputs {
  readonly website: WebsiteDefinition;
  readonly voice: VoiceDefinition;
  readonly voiceAnswers: VoiceAnswers;
  readonly answers: VoiceAnswers;
}

/** The first of an entry's sources, in its order, that gives a value. */
function find(
  inputs: Inputs,
  entry: WebsitePrefill,
  target: WebsiteQuestion,
  anchors: Map<string, number>,
): Found | undefined {
  for (const from of entry.from) {
    const definition = from.instrument === 'voice' ? inputs.voice : inputs.website;
    const answers = from.instrument === 'voice' ? inputs.voiceAnswers : inputs.answers;
    const question = definition.questions.find((one) => one.sourceId === from.sourceId);
    // The account holds no brand voice answer; a question never offers into itself.
    if (from.instrument === 'account' || question === undefined || question.code === target.code)
      continue;
    if (answerOf(answers, question.code) === undefined) continue;
    const source = { definition, answers, question, part: from.part ?? 'main' };
    const piece = transform(entry, target, source, anchors);
    if (
      piece !== undefined &&
      (piece.kind === 'text' || piece.rows.length + piece.unread.length > 0)
    )
      return { piece, from: from.instrument === 'voice' ? 'brand_voice' : 'website' };
  }
  return undefined;
}

/** A target's columns, each from its own entry, made into one row. */
function columns(
  inputs: Inputs,
  group: readonly WebsitePrefill[],
  target: WebsiteQuestion,
): { readonly value: VoiceAnswer | undefined; readonly from: WebsiteOfferSource[] } {
  const fields = fieldsOf(target);
  const values = fields.map(() => '');
  const from: WebsiteOfferSource[] = [];
  const anchors = new Map<string, number>();
  for (const entry of group) {
    const column = fields.indexOf(entry.toPart ?? '');
    const found = column < 0 ? undefined : find(inputs, entry, target, anchors);
    if (found?.piece.kind !== 'text') continue;
    values[column] = found.piece.text;
    if (!from.includes(found.from)) from.push(found.from);
  }
  return values.some(Boolean)
    ? { value: { main: [encodeRow(fields, values)], followup: '', note: '' }, from }
    : { value: undefined, from };
}

/** What a value reads as on the offer's line. */
function display(target: WebsiteQuestion, value: VoiceAnswer): string {
  const fields = fieldsOf(target);
  if (fields.length > 0)
    return listed(value.main)
      .map((row) => {
        const values = decodeRow(fields, row) ?? [];
        return fields
          .map((label, index) => ((values[index] ?? '') === '' ? '' : `${label}: ${values[index]}`))
          .filter(Boolean)
          .join(', ');
      })
      .join('; ');
  return listed(value.main).join('\n');
}

/** One target question's offer, or undefined when its sources give it nothing it takes. */
function offerFor(
  inputs: Inputs,
  group: readonly WebsitePrefill[],
  target: WebsiteQuestion,
): WebsiteOffer | undefined {
  let value: VoiceAnswer | undefined;
  let from: WebsiteOfferSource[] = [];
  let unread: readonly string[] = [];
  if (group.some((entry) => entry.toPart !== null))
    ({ value, from } = columns(inputs, group, target));
  else {
    const [entry] = group;
    const found = entry === undefined ? undefined : find(inputs, entry, target, new Map());
    if (found !== undefined) {
      from = [found.from];
      value =
        found.piece.kind === 'text'
          ? { main: found.piece.text, followup: '', note: '' }
          : { main: [...found.piece.rows], followup: '', note: '' };
      unread = found.piece.kind === 'rows' ? found.piece.unread : [];
    }
  }
  // Only a value the answer command takes as it stands is offered, so "Use this" never fails.
  // Entries that would not split are still shown as written, even with nothing to fill.
  const usable =
    value !== undefined &&
    hasContent(value) &&
    checkVoiceAnswer(inputs.website, inputs.answers, target.code, value).ok
      ? value
      : null;
  const written = unread.map((raw) => `as written: "${raw}"`);
  if (usable === null && written.length === 0) return undefined;
  const text = [usable === null ? '' : display(target, usable), ...written]
    .filter(Boolean)
    .join('; ');
  return { code: target.code, value: usable, text, from };
}

/**
 * The offers for a client's website answers, by question code: from `voiceAnswers` (the same
 * client's brand voice answers, on `voice`) and the client's own website `answers`, never into
 * a question holding an answer or answered in `submitted` (the latest website submission).
 */
export function websiteOffers(
  website: WebsiteDefinition,
  voice: VoiceDefinition,
  voiceAnswers: VoiceAnswers,
  answers: VoiceAnswers,
  submitted: VoiceAnswers,
): Readonly<Record<string, WebsiteOffer>> {
  const inputs: Inputs = { website, voice, voiceAnswers, answers };
  const offers: Record<string, WebsiteOffer> = {};
  for (const to of new Set(website.prefill.map((entry) => entry.to))) {
    const target = website.questions.find((question) => question.sourceId === to);
    if (target === undefined) continue;
    if (hasContent(answerOf(answers, target.code)) || hasContent(answerOf(submitted, target.code)))
      continue;
    const offer = offerFor(
      inputs,
      website.prefill.filter((entry) => entry.to === to),
      target,
    );
    if (offer !== undefined) offers[target.code] = offer;
  }
  return offers;
}
