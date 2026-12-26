// SPDX-License-Identifier: AGPL-3.0-only
// The status file: each section's state, its open bugs and its blocked
// tickets, from a complete Work Map Sync (see ../repo-map.md). Only section
// ids, counts and ticket numbers leave the Sync: no titles, notes or links,
// and nothing that names a repository the section map doesn't list as public.
import { readFileSync } from 'node:fs';

export const DEFAULT_STATUS = 'docs/map/status.md';
export const DEFAULT_PRIVATE_LABELS = ['security', 'sensitive'];

const readJson = (file, what) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read the ${what} ${file}: ${error.message}`, { cause: error });
  }
};

/** built when every placed ticket is done, not started when none is, partial between. */
export function stateOf(node) {
  if (!node || typeof node.completed !== 'number' || typeof node.total !== 'number')
    return { state: 'unknown', done: 'no data' };
  const state =
    node.completed === 0 ? 'not started' : node.completed >= node.total ? 'built' : 'partial';
  return { state, done: `${node.completed} of ${node.total}` };
}

/**
 * One section's open bugs, leaving out privately labelled tickets: the major
 * and minor ones by number, and how many carry no rating (the Sync's `bug` or
 * `unknown` class).
 */
function openBugs(snapshot, cache, id, repositories, privateLabels) {
  const tickets = snapshot.ticketProgress.bugs?.byNode?.[id]?.tickets ?? [];
  const rated = { major: new Set(), minor: new Set() };
  const unrated = new Set();
  for (const t of tickets) {
    if (t?.state !== 'OPEN') continue;
    const labels = cache?.issues?.[t.key]?.labels ?? [];
    if (labels.some((l) => privateLabels.includes(l))) continue;
    if (!/#\d+$/u.test(String(t.key))) continue;
    const rating = snapshot.ticketClassification?.[t.key];
    if (Object.hasOwn(rated, rating)) rated[rating].add(t.key);
    else unrated.add(t.key);
  }
  const list = (set) => listed(set, repositories) || 'none';
  return { major: list(rated.major), minor: list(rated.minor), unrated: unrated.size };
}

/**
 * Ticket keys a reader may see, in order: `#n` in this repository (the first
 * listed), then `owner/name#n` in the other public ones. The rest are only
 * counted. A map that lists no repositories names every ticket `#n`.
 */
function shown(keys, repositories) {
  const parsed = [...keys].map((key) => {
    const [repository, n] = key.split('#');
    const at = repositories.length > 0 ? repositories.indexOf(repository) : 0;
    return { key, at, n: Number(n), name: at === 0 ? `#${n}` : key };
  });
  const named = parsed.filter((k) => k.at >= 0).toSorted((a, b) => a.at - b.at || a.n - b.n);
  return { named, hidden: parsed.length - named.length };
}

function listed(keys, repositories) {
  const { named, hidden } = shown(keys, repositories);
  return [
    ...named.map((k) => k.name),
    ...(hidden > 0 ? [`${hidden} in a private repository`] : []),
  ].join(', ');
}

/** One section's blocked open tickets as list lines, from GitHub's own blocked-by links. */
function blockedLines(snapshot, issues, id, repositories, privateLabels) {
  const progress = snapshot.ticketProgress;
  const placed = [
    ...(progress.byNode?.[id]?.tickets ?? []),
    ...(progress.bugs?.byNode?.[id]?.tickets ?? []),
    ...(progress.skipped ?? []).filter((t) => t.section === id),
  ];
  const waiting = new Map();
  for (const t of placed) {
    const issue = issues[t.key];
    if (t.state !== 'OPEN' || !issue) continue;
    // The ticket itself is read more often than a link to it, so its own state wins.
    const open = (issue.blockedBy ?? []).filter(
      (b) => (issues[b.key]?.state ?? b.state) === 'OPEN',
    );
    if (open.length === 0) continue;
    // With labels or links cut short, a private label may be the one not read.
    const alone =
      issue.contextComplete === false ||
      (issue.labels ?? []).some((l) => privateLabels.includes(l));
    waiting.set(t.key, alone ? [] : open.map((b) => b.key));
  }
  const { named, hidden } = shown(waiting.keys(), repositories);
  return [
    ...named.map(({ key, name }) => {
      const by = listed(waiting.get(key), repositories);
      return by ? `- ${name} waits on ${by}` : `- ${name}`;
    }),
    ...(hidden > 0 ? [`- ${hidden} in a private repository`] : []),
  ];
}

/** The blocked part of the file, one heading per section that has a blocked ticket. */
function blockedPart(map, snapshot, cache, repositories, privateLabels) {
  const head = ['## Blocked tickets', ''];
  if (!cache?.issues)
    return [...head, 'Not read: no `--cache` was given, and it holds the links.', ''];
  if (repositories.length === 0)
    return [...head, 'Not read: the section map has no `repositories` list of public ones.', ''];
  const sections = map.sections.flatMap((s) => {
    const lines = blockedLines(snapshot, cache.issues, s.id, repositories, privateLabels);
    return lines.length > 0 ? [`### ${s.id}`, '', ...lines, ''] : [];
  });
  return [
    ...head,
    "Each open ticket that waits on another open ticket, by GitHub's own blocked-by links. For a",
    'ticket shown by number alone, see its page on GitHub. A section not named here has none.',
    '',
    ...sections,
  ];
}

/** The status file's text; throws when the snapshot is not from a complete Sync. */
export function statusText(map, snapshotFile, cacheFile, privateLabels) {
  const snapshot = readJson(snapshotFile, 'snapshot');
  const cache = cacheFile ? readJson(cacheFile, 'cache') : null;
  if (snapshot?.ticketProgress?.complete !== true)
    throw new Error('the snapshot is not complete; run a full Sync first');
  const repositories = map.repositories ?? [];
  const rows = map.sections.map((s) => {
    const { state, done } = stateOf(snapshot.ticketProgress.byNode?.[s.id]);
    const bugs = openBugs(snapshot, cache, s.id, repositories, privateLabels);
    return `| ${s.id} | ${s.title} | ${state} | ${done} | ${bugs.major} | ${bugs.minor} | ${bugs.unrated} |`;
  });
  return [
    '<!-- Generated by `repo-map status` from a Work Map Sync. Do not edit by hand. -->',
    '',
    '# Status',
    '',
    `From the Work Map Sync of ${snapshot.generatedAt ?? 'an unknown time'}. A section is built when`,
    'every ticket placed in it is done, not started when none is, and partial in between. Open',
    'bugs rated major or minor are listed by ticket number, and open bugs with no rating are',
    'counted; security tickets are left out. This is ticket progress, not proof that a part is',
    'deployed or switched on.',
    '',
    '| Section | Title | State | Tickets done | Open major bugs | Open minor bugs | Open unrated bugs |',
    '| ------- | ----- | ----- | ------------ | --------------- | --------------- | ----------------- |',
    ...rows,
    '',
    ...blockedPart(map, snapshot, cache, repositories, privateLabels),
  ].join('\n');
}
