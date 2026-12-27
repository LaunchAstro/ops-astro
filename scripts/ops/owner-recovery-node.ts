// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether a Node may be copied to where the named owner's command is
// installed (#4075). Root owning the copy is worth nothing if it loads a
// library from a folder others may change, as Homebrew's does.

import { posix } from 'node:path';

/**
 * What `otool -L` lists for a file that is not the system's own. Its first
 * line names the file; each one after it is a library, then its versions.
 */
export function foreignLibraries(listed: string): readonly string[] {
  return listed
    .split('\n')
    .slice(1)
    .map((line) => line.trim().replace(/ \(.*$/u, ''))
    .filter((path) => path !== '')
    .filter((path) => !/^\/(?:usr\/lib|System)\//u.test(posix.normalize(path)));
}
