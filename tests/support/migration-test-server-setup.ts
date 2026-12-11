// SPDX-License-Identifier: AGPL-3.0-only
import { resolve } from 'node:path';
import type { TestProject } from 'vitest/node';
import { databaseUrlFromEnvironment } from './fresh-database.ts';
import { ensureMigratedTemplate } from './migrated-template.ts';
import { MIGRATION_SUITES } from './migration-suite-files.ts';
import { privatePostgres, type PrivatePostgres } from './private-postgres.ts';

export type MigrationServers = Record<string, string>;
declare module 'vitest' {
  export interface ProvidedContext {
    migrationTestServers: MigrationServers;
  }
}

function closeClusters(clusters: readonly PrivatePostgres[]): void {
  const failures: unknown[] = [];
  for (const cluster of clusters.toReversed()) {
    try {
      cluster.close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'migration cluster cleanup failed');
}

async function prepareCluster(url: string, template: boolean): Promise<PrivatePostgres> {
  const cluster = await privatePostgres(url).catch(() => {
    throw new Error('migration tests need Docker and the pinned local image for a private cluster');
  });
  try {
    if (template) await ensureMigratedTemplate(cluster.url);
    return cluster;
  } catch (error) {
    cluster.close();
    throw error;
  }
}

export default async function setup(project: TestProject): Promise<(() => void) | undefined> {
  const url = databaseUrlFromEnvironment();
  if (url === undefined || process.env['SUITE_PART'] !== undefined) return;
  const eligible = new Set<string>(
    MIGRATION_SUITES.map((file) => resolve(project.config.root, file)),
  );
  const clusters: PrivatePostgres[] = [];
  const urls: MigrationServers = {};
  const prepare = async (files: readonly string[]): Promise<void> => {
    for (const file of files) {
      if (!eligible.has(file) || urls[file] !== undefined) continue;
      // oxlint-disable-next-line no-await-in-loop -- finish acquiring each owned cluster before the next
      const cluster = await prepareCluster(url, file.endsWith('/migrated-template.test.ts'));
      clusters.push(cluster);
      urls[file] = cluster.url;
    }
    project.provide('migrationTestServers', urls);
  };
  try {
    await prepare(project.vitest.state.getPaths());
    project.onTestsRerun(async (specifications) => {
      await prepare(
        specifications.filter((spec) => spec.project === project).map((spec) => spec.moduleId),
      );
    });
    return () => closeClusters(clusters);
  } catch (error) {
    closeClusters(clusters);
    throw error;
  }
}
