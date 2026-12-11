// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkCandidate, indexFiles, options } from './candidate-snapshot.mjs';
import { addressRules } from './public-addresses.mjs';
import { historyReader } from './history-objects.mjs';
import { branchHistorySelection, boundedBranchHistorySelection } from './gate/public-branch.mjs';

// This small public-foundation policy supplements the existing contamination
// and secret scanners. Hashes avoid publishing excluded names and identities.
const excludedTokenHashes = new Set([
  '51a638da30b84b53774abb2c4a6e12645daad279f51354016452d3719b1eeca7',
  '56fe43f748e258de06b4955e2b8978bbc1c28ff9ba53917387d6dca8fb920018',
  // Synthetic tokens exercise this rule without carrying real identities.
  '675b6b1683ab1f3597ab19f6d5a7cd0900452d8f205a0cb0471fa7abdd3eb98d',
  '0921cc4b2766b9acdc1751926c2c3b8ac06f0fd5c545974176e971196abfe4e4',
]);
const rules = [
  ['project-finance-context', /\b(?:project|launch|seed|client)[-\s]+funding\b/iu],
  ['private-pitch-url', /\bhttps?:\/\/(?:[a-z0-9-]+\.)*pitch(?:es)?\.[a-z0-9.-]+/iu],
  [
    'commercial-proposal',
    /\b(?:sponsor(?:ship)?|funding|private[-\s]+client|client[-\s]+commercial)[-\s]+(?:proposal|round|agreement|arrangement|money|commitment|pitch|funding)\b/iu,
  ],
  [
    'personal-path',
    /(?:\/(?:Users|home)\/[a-z0-9._-]+|[a-z]:\\Users\\[a-z0-9._-]+|~\/(?:Desktop|Documents|Vaults)\/)/iu,
  ],
];

// A raw commit object, as `git cat-file commit` prints it, is indexed under
// this synthetic path by publicHistory.
//
// Round nine, 23 September, found the comment that used to sit here wrong. It
// said nothing in a working tree can take that shape, and a tracked file
// named `commit-<40 hex>-metadata` takes it exactly: the filename alone
// bought the commit-provenance exemption, and a contributor address inside
// that blob passed both the staged scan and the history scan. A filename is
// not provenance. The scope now travels with the entry that publicHistory
// built from a real commit object, and the shape is checked as well, so a
// tracked path can no longer claim it however it is named.
const commitMetadataPath = /^commit-[0-9a-f]{40}-metadata$/u;

// A set, not one digest, and for the same reason the gate's exemption file
// keeps one: a history scan reads every version of the fixture the outgoing
// commits reach, not only the one checked out now.
const approvedShapeDigests = new Set([
  '991dcbfd7983836cd4b8070bc4db18e8aa2d41414a4db61c1dc53e9253e78b18',
  'b6b9ae5cdad61b3087e053e27f87fddb94f0ad205310a55544eca9a6517e5299',
]);

// Approved generic website demos from LaunchAstro/voice-generator at
// 0cef403e2d448a08a369d94f7f50aa1dd387d3fb, public/website-styles/.
// Only these exact path/byte pairs may bypass text decoding. The contamination
// gate pins the same pairs in scripts/gate/binary-allowlist.txt.
const approvedImages = new Map([
  [
    'packages/ui/assets/website-styles/bold-energetic.jpg',
    'd65a2d41182a403f7f8a37153bedf0cb144497935b94ab3632b45caa742207b0',
  ],
  [
    'packages/ui/assets/website-styles/earthy-natural.jpg',
    '0fcba72dafe57badc5a15555b6dae59594996a5395ab6e028d9e0fd75f968ca5',
  ],
  [
    'packages/ui/assets/website-styles/premium-refined.jpg',
    '0d83237b3bd4e6b260d7ce7cd2c07311ae95046c388916592af5b45d671fc745',
  ],
]);

// The trailers that carry an identity, and so may carry a GitHub no-reply
// address as provenance. `Signed-off-by` is the human certification
// CONTRIBUTING.md and AI_POLICY.md describe; `Co-authored-by` is GitHub's
// co-author trailer, allowed in tests/ci/public-history-cases.mjs since the
// address policy was scoped. No other key is an identity: the repository's
// own trailers (`Assisted-by`, `Agent-model`, `Agent-tool`, .gitmessage)
// name a model and a tool, not a person.
const identityTrailer = /^(?:Co-authored-by|Signed-off-by): /iu;

// A raw commit object is headers, a blank line, then the message. Only the
// author and committer headers, and identity trailers in the paragraph that
// closes the message, are provenance, each judged as one line. Every other
// line is published text, the closing paragraph's included, so a no-reply
// address in the subject, the body or a `Note:` line is a finding. Sol's
// recheck of 8eb0983 found the earlier rule, which exempted any closing
// paragraph of `Key: value` lines, passing `Note: Contact <address>`.
export function commitAddressRules(raw) {
  const split = raw.indexOf('\n\n');
  const headers = (split === -1 ? raw : raw.slice(0, split)).split('\n');
  const message = split === -1 ? '' : raw.slice(split + 2);
  const paragraphs = message.replace(/\n+$/u, '').split(/\n{2,}/u);
  const closing = paragraphs.length > 1 ? (paragraphs.pop() ?? '').split('\n') : [];
  const identity = /^(?:author|committer) /u;
  const provenance = [
    ...headers.filter((line) => identity.test(line)),
    ...closing.filter((line) => identityTrailer.test(line)),
  ].join('\n');
  const published = [
    ...headers.filter((line) => !identity.test(line)),
    ...paragraphs,
    ...closing.filter((line) => !identityTrailer.test(line)),
  ].join('\n');
  return [
    ...new Set([...addressRules(provenance, 'commit'), ...addressRules(published, 'content')]),
  ];
}

export function contentRules(text, scope = 'content') {
  const found = rules.filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
  found.push(...(scope === 'commit' ? commitAddressRules(text) : addressRules(text, scope)));
  const words = text.toLowerCase().match(/[a-z0-9]+/gu) ?? [];
  if (
    words.some((word) => excludedTokenHashes.has(createHash('sha256').update(word).digest('hex')))
  )
    found.push('excluded-token');
  return found;
}

export function scanPublicFiles(entries) {
  const findings = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const { path, bytes, scope: declared } of entries) {
    // Only publicHistory declares this, and only for the raw commit object it
    // read itself. Everything else -- the index, a candidate directory, every
    // blob in the history's trees -- is ordinary content.
    const scope = declared === 'commit' && commitMetadataPath.test(path) ? 'commit' : 'content';
    const pathRules = contentRules(path, 'path');
    // A prohibited value can be in the filename itself. Withhold that path.
    const display = pathRules.length ? '<withheld-path>' : path;
    for (const rule of pathRules) findings.push({ file: display, rule });
    if (approvedImages.has(path)) {
      if (approvedImages.get(path) !== createHash('sha256').update(bytes).digest('hex'))
        findings.push({ file: display, rule: 'unapproved-website-picture' });
      continue;
    }
    let text;
    try {
      text = decoder.decode(bytes);
    } catch {
      findings.push({ file: display, rule: 'non-text-foundation-file' });
      continue;
    }
    if (text.includes('\0')) {
      findings.push({ file: display, rule: 'non-text-foundation-file' });
      continue;
    }
    // The inherited synthetic shape fixture is approved by exact bytes. This
    // exception covers its path shapes only; every other rule still scans it.
    const approvedShapes =
      path === 'tests/gate/shape-canary.txt' &&
      approvedShapeDigests.has(createHash('sha256').update(bytes).digest('hex'));
    // This upstream notice retains its attribution only at its vendored path
    // and exact bytes. Other content rules still apply to the notice.
    const approvedNotice =
      path === 'packages/ui/assets/licences/THIRD-PARTY-tiptap-pm.txt' &&
      createHash('sha256').update(bytes).digest('hex') ===
        'eabc218716e37c2439772ed9133ac7ac1e593b6a5c60370dc1295282c93c9b09';
    for (const rule of contentRules(text, scope)) {
      if ((rule === 'personal-path' || rule === 'contributor-address') && approvedShapes) continue;
      if (rule === 'contributor-address' && approvedNotice) continue;
      findings.push({ file: display, rule });
    }
  }
  return findings;
}

export function publicHistory(repository, range, branch) {
  const { git, objects } = historyReader(repository);
  let selection;
  if (range === undefined) selection = ['--branches', '--not', '--remotes'];
  else {
    const parts = range.split('..');
    if (parts.length > 2 || parts.some((part) => !part || part.startsWith('-'))) {
      throw new Error('range must be one commit/ref or BASE..HEAD');
    }
    const commits = parts.map((part) => {
      const oid = git(['rev-parse', '--verify', '--end-of-options', `${part}^{object}`])
        .toString()
        .trim();
      if (git(['cat-file', '-t', oid]).toString().trim() !== 'commit') {
        throw new Error(
          'range endpoints must be commits; annotated tag publication is not supported',
        );
      }
      return oid;
    });
    selection = [commits.join('..')];
  }
  const chosen = branch?.baseline
    ? boundedBranchHistorySelection(git, range, branch.baseline)
    : branch
      ? branchHistorySelection(git, range, branch)
      : { selection, seen: new Set() };
  selection = chosen.selection;
  const seen = chosen.seen;
  const commits = git(['rev-list', ...selection])
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean);
  const metadata = objects(commits, 'commit');
  const files = [];
  const references = [];
  const blobs = new Map();
  const inherited = seen.size;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const sha of commits) {
    // Read the raw commit object, including author, committer and message.
    // Reporting uses the object ID only, never metadata or matched values.
    files.push({
      path: `commit-${sha}-metadata`,
      bytes: metadata.get(sha),
      scope: 'commit',
    });
    const tree = decoder.decode(git(['ls-tree', '-rz', '--full-tree', sha]));
    for (const line of tree.split('\0').filter(Boolean)) {
      const split = line.indexOf('\t');
      const [mode, type, oid] = line.slice(0, split).split(' ');
      const path = line.slice(split + 1);
      if (type !== 'blob' || !['100644', '100755', '120000'].includes(mode)) {
        throw new Error('history contains an unsupported entry');
      }
      const pair = `${oid}\0${path}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      if (!blobs.has(oid)) blobs.set(oid, undefined);
      const file = { path, bytes: undefined };
      files.push(file);
      references.push({ file, oid });
    }
  }
  const content = objects([...blobs.keys()], 'blob');
  for (const { file, oid } of references) file.bytes = content.get(oid);
  return { files, commits: commits.length, blobPaths: seen.size - inherited };
}

// Node resolves its own address through symlinks, so the path it was started
// by is resolved too: a checker reached through a symlink still checks.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--supports-bounded-branch') {
      console.log('branch-v2');
      process.exit(0);
    }
    if (args.length === 1 && args[0] === '--supports-branch') {
      console.log('branch-v1');
      process.exit(0);
    }
    const outgoingAt = args.indexOf('--outgoing');
    const outgoing = outgoingAt !== -1;
    if (outgoing) args.splice(outgoingAt, 1);
    const opts = options(args, [
      'repo',
      'candidate',
      'manifest',
      'range',
      'branch',
      'baseline',
      'fingerprint',
      'main',
    ]);
    if (
      (opts.range && outgoing) ||
      (opts.branch &&
        (opts.range ||
          outgoing ||
          !opts.repo ||
          (opts.baseline ? opts.fingerprint || opts.main : !opts.fingerprint || !opts.main))) ||
      (!opts.branch && (opts.fingerprint || opts.main || opts.baseline)) ||
      (opts.repo
        ? opts.candidate || opts.manifest
        : !opts.candidate || !opts.manifest || opts.range || outgoing)
    ) {
      throw new Error(
        'usage: public-content-check.mjs --repo DIR [--range REF_OR_BASE..HEAD | --outgoing]; or --candidate DIR --manifest EXTERNAL_JSON',
      );
    }
    const history = opts.branch
      ? publicHistory(opts.repo, opts.branch, {
          baseline: opts.baseline,
          fingerprint: opts.fingerprint,
          main: opts.main,
        })
      : opts.range || outgoing
        ? publicHistory(opts.repo, opts.range)
        : undefined;
    const files = history
      ? history.files
      : opts.repo
        ? indexFiles(opts.repo)
        : checkCandidate(opts.candidate, opts.manifest);
    if (history)
      console.log(
        `public-content: ${history.commits} commit(s), ${history.blobPaths} distinct historical blob/path pair(s)`,
      );
    const findings = scanPublicFiles(files);
    for (const { file, rule } of findings) console.error(`public-content: ${file} [${rule}]`);
    console.log(
      `public-content: ${files.length} ${history ? 'history entries' : 'files'}, ${findings.length} policy finding(s). This is a bounded content check, not a security certification.`,
    );
    process.exitCode = findings.length ? 1 : 0;
  } catch (error) {
    console.error(
      `public-content: ${error.code || error.status !== undefined || error instanceof SyntaxError ? 'file, Git or manifest validation failed' : error.message}`,
    );
    process.exitCode = 1;
  }
}
