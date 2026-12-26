// SPDX-License-Identifier: AGPL-3.0-only
//
// The commits the range check treats apart. First, those whose messages it does
// not hand to commitlint: a closed list in commit-message-exemptions.json, each a full SHA with its
// reason (owner ruling ORCH47, 1 Oct 2026). Provenance still applies to them.
// A short, upper-case or reasonless entry is refused, so the list cannot widen
// by prefix or by accident.
import { readFileSync } from 'node:fs';
import { messageTrailers } from './provenance.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/u;

/** The exempt SHAs in `text`; throws on any entry that is not a full SHA with a reason. */
export function parseExemptions(text) {
  const { commits } = JSON.parse(text);
  if (!Array.isArray(commits)) throw new Error('commit exemptions: `commits` is not a list');
  return new Set(
    commits.map((entry, index) => {
      if (typeof entry?.sha !== 'string' || !FULL_SHA.test(entry.sha)) {
        throw new Error(`commit exemptions: entry ${index} is not a full 40-character SHA`);
      }
      if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
        throw new Error(`commit exemptions: entry ${index} gives no reason`);
      }
      return entry.sha;
    }),
  );
}

export const readExemptions = () =>
  parseExemptions(readFileSync(new URL('commit-message-exemptions.json', import.meta.url), 'utf8'));

// The status page's own commits. A script writes that page after a Work Map
// Sync, so no model can be named as its author. The script signs its commit off
// as its own account, and that sign-off counts only when every part below
// holds. Nothing is waived: the message is still judged like any other.
// GitHub is the committer only of commits it made for the signed-in account.
// Anyone can type that line, so the signature beside it is what proves it: it
// is only looked for here, and GitHub's main ruleset verifies it.
// The account is known by its GitHub user number, which a rename cannot change.
const STATUS_AUTHOR = /^author .* <280853961\+[\w-]+@users\.noreply\.github\.com> \d+ [+-]\d{4}$/mu;
const STATUS_COMMITTER = /^committer GitHub <noreply@github\.com> \d+ [+-]\d{4}$/mu;
const STATUS_SIGN_OFF = /^\s*signed-off-by\s*:.*<280853961\+[\w-]+@users\.noreply\.github\.com>/imu;
const STATUS_CHANGE = /^:100644 100644 [0-9a-f]+ [0-9a-f]+ M\tdocs\/map\/status\.md$/u;
const STATUS_SUBJECT = 'docs(map): refresh the status page from a Work Map Sync';

/** Whether the message carries the status job's own sign-off. */
export const hasStatusJobSignOff = (message) => STATUS_SIGN_OFF.test(messageTrailers(message));

/** Whether `sha` is the status job's signed commit, changing the status page and nothing else. */
export function isStatusPageCommit(git, sha) {
  const raw = git(['cat-file', 'commit', sha]);
  const split = raw.indexOf('\n\n');
  const headers = raw.slice(0, split);
  return (
    STATUS_AUTHOR.test(headers) &&
    STATUS_COMMITTER.test(headers) &&
    /^gpgsig /mu.test(headers) &&
    headers.match(/^parent /gmu)?.length === 1 &&
    raw.slice(split + 2).split('\n')[0] === STATUS_SUBJECT &&
    STATUS_CHANGE.test(
      git([
        'diff-tree',
        '-r',
        '--raw',
        '--no-renames',
        '--ignore-submodules=none',
        '--no-commit-id',
        sha,
      ]).trim(),
    )
  );
}
