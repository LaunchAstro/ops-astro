// SPDX-License-Identifier: AGPL-3.0-only
//
// Reading the website onboarding content (#2732): the checks the definition and its prefill map
// share. Each refusal names where it is and throws; nothing is skipped.

import type { VoiceQuestion } from './definition.ts';

export type Raw = Readonly<Record<string, unknown>>;

export function fail(where: string, message: string): never {
  throw new Error(`website definition: ${where}: ${message}`);
}

export function record(value: unknown, where: string): Raw {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail(where, 'is not an object');
  return value as Raw;
}

export function text(raw: Raw, key: string, where: string, fallback?: string): string {
  const value = raw[key] ?? fallback;
  if (typeof value !== 'string') fail(where, `${key} is not text`);
  return value;
}

export function texts(raw: Raw, key: string, where: string): readonly string[] {
  const value = raw[key] ?? [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    fail(where, `${key} is not a list of text`);
  return value as readonly string[];
}

export function optionalText(raw: Raw, key: string, where: string): string | null {
  return raw[key] === undefined ? null : text(raw, key, where);
}

export const rowFieldsOf = (question: VoiceQuestion): readonly string[] =>
  question.control.kind === 'repeatable-fields' ? question.control.fields : [];
