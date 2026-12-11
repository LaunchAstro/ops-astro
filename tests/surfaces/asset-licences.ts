// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from 'node:fs';

export interface AssetRecord {
  readonly id: string;
  readonly kind: 'font' | 'icon-set' | 'brand-mark' | 'library';
  readonly licence: string;
  readonly licenceFile: string;
  readonly noticeFiles?: readonly string[];
  readonly package?: string;
  readonly version?: string;
  readonly path?: string;
  readonly source: string;
}

/** The installed package's legal texts and the copies the interface bundles. */
export function legalTexts(
  ui: string,
  asset: AssetRecord,
): { readonly installed: readonly string[]; readonly bundled: readonly string[] } {
  const directory = `${ui}node_modules/${String(asset.package)}`;
  const installed = readdirSync(directory)
    .filter((file) => /^(?:licen[cs]e|notice|copying|third[_-]party)/iu.test(file))
    .map((file) => readFileSync(`${directory}/${file}`, 'utf8'));
  const bundled = [asset.licenceFile, ...(asset.noticeFiles ?? [])].map((file) =>
    readFileSync(`${ui}assets/${file}`, 'utf8'),
  );
  return { installed, bundled };
}
