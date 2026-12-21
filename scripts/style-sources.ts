// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Both style checks use the same files. The ordered type exceptions put shared UI first. */
export function styleSources(root: string): { css: string[]; tsx: string[] } {
  const paths = ['packages/ui/src', 'apps/web/src'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .toSorted(),
  );
  return {
    css: paths.filter((path) => path.endsWith('.css')),
    tsx: paths.filter((path) => path.endsWith('.ts') || path.endsWith('.tsx')),
  };
}
