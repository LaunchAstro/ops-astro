// SPDX-License-Identifier: AGPL-3.0-only
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HistoryGitBoundError } from './public-history-git.mjs';

function publicReceipts(path, hex) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    // A missing receipt is normal in a fresh clone. A failed read is not.
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (!stat.isFile()) throw new Error('invalid public record');
  const text = readFileSync(path, 'utf8');
  if (text && !/^(?:[0-9a-f]+ [0-9a-f]+\n)+$/u.test(text)) throw new Error('invalid public record');
  const rows = text
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((row) => row.split(' '));
  if (rows.some((row) => row.some((hash) => hash.length !== hex)))
    throw new Error('invalid public record');
  return rows;
}

export function branchHistorySelection(git, tip, branch) {
  try {
    const main = git(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'])
      .toString()
      .trim();
    if (main !== branch.main) throw new Error('main changed');
    const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
      .toString()
      .trim();
    const rows = publicReceipts(join(common, 'gate-public-passed'), main.length);
    const reached = new Set(git(['rev-list', tip]).toString().trim().split('\n'));
    const passed = rows
      .filter(([sha, fingerprint]) => fingerprint === branch.fingerprint && reached.has(sha))
      .map(([sha]) => sha);
    const bases = [main, ...new Set(passed)];
    const seen = new Set();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const base of bases) {
      const tree = decoder.decode(git(['ls-tree', '-rz', '--full-tree', base]));
      for (const line of tree.split('\0').filter(Boolean)) {
        const split = line.indexOf('\t');
        const [mode, type, oid] = line.slice(0, split).split(' ');
        if (type !== 'blob' || !['100644', '100755', '120000'].includes(mode))
          throw new Error('unsupported baseline entry');
        seen.add(`${oid}\0${line.slice(split + 1)}`);
      }
    }
    const selection = [tip, '--not', ...bases];
    git(['rev-list', ...selection]);
    return { selection, seen };
  } catch (error) {
    if (error instanceof HistoryGitBoundError) throw error;
    console.log('public-content: branch state could not be read; scanning full history');
    return { selection: [tip], seen: new Set() };
  }
}

// The caller pins main before scanning. A concurrent fetch cannot change this
// selection, and old receipts cannot hide a commit outside that baseline.
export function boundedBranchHistorySelection(git, tip, main) {
  if (
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(main) ||
    git(['cat-file', '-t', main]).toString().trim() !== 'commit'
  ) {
    throw new Error('invalid main baseline');
  }
  const selection = [`${main}..${tip}`];
  git(['rev-list', ...selection]);
  const seen = new Set();
  const tree = new TextDecoder('utf-8', { fatal: true }).decode(
    git(['ls-tree', '-rz', '--full-tree', main]),
  );
  for (const line of tree.split('\0').filter(Boolean)) {
    const split = line.indexOf('\t');
    const [mode, type, oid] = line.slice(0, split).split(' ');
    if (type !== 'blob' || !['100644', '100755', '120000'].includes(mode)) {
      throw new Error('unsupported baseline entry');
    }
    seen.add(`${oid}\0${line.slice(split + 1)}`);
  }
  return { selection, seen };
}
