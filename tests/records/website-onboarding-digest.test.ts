// SPDX-License-Identifier: AGPL-3.0-only
//
// The copied website onboarding bank is the voice app's, proved by digest. The voice app is
// LaunchAstro/voice-generator at 0cef403e2d448a08a369d94f7f50aa1dd387d3fb. Every expected digest
// below was computed from that commit, not from this copy:
//
//   git -C voice-generator show 0cef403:content/website-onboarding-v1.json, with its three
//   substituted spans (below) deleted, then SHA-256 -> SOURCE_FILE_SHA256
//   (the whole file's digest is cdff03e7533cc99efa53d6e1f57abb8e262b6369065ab47eb1be7f5089f64acc)
//   git -C voice-generator show 0cef403:website-onboarding/link-cases.json, with its two
//   substituted cases deleted, then SHA-256 -> SOURCE_LINK_CASES_SHA256
//   (the whole file's digest is 3c0cb74415d5c449af9d0bf5293d0c7707d3c913aa7d39d52f6b9989fd20e39a)
//   For each question in bank order: [code, type, control or "default", [option codes],
//   required === true, link_hosts or [], fallback_for or null]. The list as compact JSON, then
//   SHA-256 -> SOURCE_STRUCTURE_SHA256
//
// So the bytes matched the source when copied, and the codes, option codes, kinds, controls and
// the link and required marks the rules read still do. A wording change is a new version.
//
// Substitutions, so the copy passes the repository's client-material and public-content gates.
// None changes a code, option, kind, control, required mark, link host or a case's answer:
// - w-access-registrant's example for the fictional Kestrel & Co: the same ACMA fiction-range
//   mobile written +61 491 570 156, and the street address written Unit 12, Banksia Road, Elm
//   Creek QLD 4999 (example.com kept).
// - w-access-email-domain's prompt gave a sample address at a placeholder business domain; it now
//   says "ending in @yourbusiness.com.au", the same question with no address in it.
// - The two link cases with a user part before an allowed host carry an empty password
//   (https://user:@drive.google.com/x, https://user:@contoso.sharepoint.com/x): still a user part,
//   still refused, as the voice app refuses the originals (proof log at the PR).
// The test deletes the substituted spans from the copy, as the digests deleted the source's.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WEBSITE_V1,
  WEBSITE_V1_SOURCE_COMMIT,
} from '../../packages/core-records/src/voice/index.ts';

const SOURCE_COMMIT = '0cef403e2d448a08a369d94f7f50aa1dd387d3fb';
const SOURCE_FILE_SHA256 = 'debbbeb1c942a85f8ccf136c9e94418dcfc414ffd93168076a46d67782699689';
const SOURCE_LINK_CASES_SHA256 = '8a7d0fd07e75ee9344b5e1120f21f25d89a1c900f25b7331a33a527c1a8671bf';
const SOURCE_STRUCTURE_SHA256 = '9a6e9a1a8274e0c92afd088ddd540fd8a3240b0bad9aeb424a03644d750d6fda';

const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const read = (name: string): string => readFileSync(join(DIR, name), 'utf8');
// The substituted spans as the copy writes them, each once.
const BANK_SUBSTITUTED: readonly string[] = [
  '+61 491 570 156',
  '| Unit 12, Banksia Road, Elm Creek QLD 4999',
  'use your website address, ending in @yourbusiness.com.au?',
];
const CASES_SUBSTITUTED: readonly string[] = [
  '"https://user:@drive.google.com/x"',
  '"https://user:@contoso.sharepoint.com/x"',
];
const withoutSpans = (text: string, spans: readonly string[]): string => {
  let rest = text;
  for (const span of spans) {
    expect(rest.split(span)).toHaveLength(2);
    rest = rest.replace(span, '');
  }
  return rest;
};

interface RawQuestion {
  readonly code: string;
  readonly type: string;
  readonly control?: string;
  readonly options: readonly { readonly code: string }[];
  readonly required?: boolean;
  readonly link_hosts?: readonly string[];
  readonly fallback_for?: string;
}
const raw = JSON.parse(read('website-onboarding-v1.json')) as { questions: RawQuestion[] };

describe('the copied website bank matches the voice app at 0cef403 (digest)', () => {
  it(`names the source commit ${SOURCE_COMMIT}`, () => {
    expect(WEBSITE_V1_SOURCE_COMMIT).toBe(SOURCE_COMMIT);
    expect(WEBSITE_V1.version).toBe('website-2026-11-30-v1');
  });

  it('the bank and the link cases, but for their named substitutions, are the source files byte for byte', () => {
    expect(sha256(withoutSpans(read('website-onboarding-v1.json'), BANK_SUBSTITUTED))).toBe(
      SOURCE_FILE_SHA256,
    );
    expect(sha256(withoutSpans(read('website-link-cases.json'), CASES_SUBSTITUTED))).toBe(
      SOURCE_LINK_CASES_SHA256,
    );
  });

  it('codes, option codes, kinds, controls, required and link marks match, as stored and as loaded', () => {
    const stored = raw.questions.map((q) => [
      q.code,
      q.type,
      q.control ?? 'default',
      q.options.map((option) => option.code),
      q.required === true,
      q.link_hosts ?? [],
      q.fallback_for ?? null,
    ]);
    const loaded = WEBSITE_V1.questions.map((q) => [
      q.code,
      q.bankKind,
      q.control.kind,
      q.options.map((option) => option.code),
      q.required,
      q.linkHosts,
      q.fallbackFor,
    ]);
    expect(sha256(JSON.stringify(stored))).toBe(SOURCE_STRUCTURE_SHA256);
    expect(sha256(JSON.stringify(loaded))).toBe(SOURCE_STRUCTURE_SHA256);
  });
});

describe('the loaded website definition', () => {
  it('holds 90 questions in 11 sections with their minutes, each code once', () => {
    expect(WEBSITE_V1.questions).toHaveLength(90);
    expect(new Set(WEBSITE_V1.questions.map((q) => q.code)).size).toBe(90);
    expect(WEBSITE_V1.sections.map((s) => [s.title, s.questionCodes.length])).toEqual([
      ['Start here', 5],
      ['Your details', 16],
      ['Pages and services', 6],
      ['How your website should sound', 8],
      ['Look and feel', 13],
      ['Your team', 5],
      ['Proof', 3],
      ['Being found', 4],
      ['Accounts and access', 25],
      ['Your files', 2],
      ['Sign-off', 3],
    ]);
    expect(WEBSITE_V1.sections[0]).toMatchObject({ id: 'start', minutes: 2 });
  });

  it('marks the five link questions and the two fallbacks that stand in for them', () => {
    const links = WEBSITE_V1.questions.filter((q) => q.linkHosts.length > 0);
    expect(links.map((q) => q.sourceId)).toEqual([
      'w-link-logo',
      'w-link-fonts',
      'w-photos-link',
      'w-link-headshots',
      'w-link-files',
    ]);
    expect(links.map((q) => q.linkTitle)).toEqual([
      'Your logo',
      'Font files and licence',
      'Your photos',
      'Team headshots',
      'Other files',
    ]);
    const fallbacks = WEBSITE_V1.questions.filter((q) => q.fallbackFor !== null);
    expect(fallbacks.map((q) => [q.sourceId, q.fallbackFor])).toEqual([
      ['w-file-logo-none', 'w-link-logo'],
      ['w-file-headshots-none', 'w-link-headshots'],
    ]);
  });

  it('is built on the brand voice v5 it prefills from', () => {
    expect(WEBSITE_V1.voiceVersion).toBe('voice-2026-10-22-v5');
  });
});
