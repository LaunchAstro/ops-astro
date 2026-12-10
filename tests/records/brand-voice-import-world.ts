// SPDX-License-Identifier: AGPL-3.0-only
//
// What the brand voice import proofs add to `brand-voice-world.ts`: a made-up voice app export
// (spaces of v5 answers, a v4 space already mapped to v5, unmapped answers), the export written
// to a private file, the import sent over the person route and through the shipped command
// line's file import, and every table an import writes read as digests. Every name and answer
// is made up; none comes from the voice app's data.

import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importVoiceExport, type VoiceImportReceipt } from '../../apps/cli/voice-import.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { agentPath, bearer, call, type Answer } from '../acceptance/world.ts';
import { as, harness, member } from '../authority/c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { LINE, PICK, PICK_OPTION, cliAs, said, voiceStored } from './brand-voice-world.ts';
import { filledCodes, submissionsStored } from './brand-voice-submit-world.ts';

type Key = 'alpha' | 'bravo';

export const V4 = 'voice-2026-08-14-v4';
export const V5 = 'voice-2026-10-22-v5';
export const FORMAT = 'ops-astro-voice-export-1';

/** One space of the export, as the voice app's operator export writes it. */
export interface ExportSpace {
  readonly clientId: string;
  readonly spaceCode: string;
  readonly version: string;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly unmapped: readonly {
    readonly code: string;
    readonly question: string;
    readonly answer: string;
  }[];
  readonly submittedAt: string | null;
  readonly referenceCount: number;
}

/** A space of `count` note-only answers, the line and the pick, each note carrying `marker`. */
export function space(
  clientId: string,
  marker: string,
  { count = 5, ...options }: Partial<ExportSpace> & { readonly count?: number } = {},
): ExportSpace {
  const notes = Object.fromEntries(
    filledCodes(count)
      .filter((code) => code !== LINE && code !== PICK)
      .map((code) => [code, said('', '', `${marker} ${code}`)]),
  );
  return {
    clientId,
    spaceCode: `space-${randomUUID().slice(0, 8)}`,
    version: V5,
    answers: {
      ...notes,
      [LINE]: said(`${marker} Pty Ltd`),
      [PICK]: said(PICK_OPTION, '', marker),
    },
    unmapped: [],
    submittedAt: '2026-10-30T03:04:05.000Z',
    referenceCount: 0,
    ...options,
  };
}

/** The whole export file's body: its format and its spaces. */
export const exportOf = (spaces: readonly ExportSpace[]): Readonly<Record<string, unknown>> => ({
  format: FORMAT,
  exportedAt: '2026-12-01T00:00:00.000Z',
  spaces,
});

const folders: string[] = [];

/** Every folder `exportFile` made, removed: each suite calls it after each case. */
export function removeExports(): void {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

/** The export written as a private file in a fresh folder; answers its path. */
export function exportFile(spaces: readonly ExportSpace[]): string {
  const folder = mkdtempSync(join(tmpdir(), 'voice-export-'));
  folders.push(folder);
  const path = join(folder, 'voice-export.json');
  writeFileSync(path, JSON.stringify(exportOf(spaces), null, 2), { mode: 0o600 });
  return path;
}

/** The file's SHA-256 digest, as the switch-on run records it. */
export const digestOf = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

export interface ImportOptions {
  readonly token?: string;
  readonly key?: Key;
  readonly apply?: boolean;
  readonly operationId?: string;
}

/** `questionnaire.import` of one space over the person route; a dry run unless `apply`. */
export const importSpace = async (body: object, options: ImportOptions = {}): Promise<Answer> =>
  await as(
    '/questionnaire/import',
    {
      operationId: options.operationId ?? randomUUID(),
      ...body,
      ...(options.apply === undefined ? {} : { apply: options.apply }),
    },
    options.token ?? harness.world.ada.token,
    options.key ?? 'alpha',
  );

/** `questionnaire.import` of one space on the agent path, under a delegation or a bare credential. */
export const importAsAgent = async (body: object, delegation?: string): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', '/questionnaire/import'),
    { operationId: randomUUID(), ...body },
    delegation === undefined
      ? bearer(harness.world.agent.token)
      : { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: delegation },
  );

/** The shipped command line's file import, as `token`; a dry run unless `apply`. */
export const importFile = async (
  path: string,
  apply: boolean,
  token: string = harness.world.ada.token,
  key: Key = 'alpha',
): Promise<{ readonly exit: number; readonly receipt: VoiceImportReceipt }> =>
  await importVoiceExport(cliAs(token, key).run, path, apply);

/**
 * The shipped command line's file import, as Ada, with the server's answer to the space of
 * client `lostFor` lost after the server committed it: the command line hears no answer.
 */
export const importFileLosing = async (
  path: string,
  apply: boolean,
  lostFor: string,
): Promise<{ readonly exit: number; readonly receipt: VoiceImportReceipt }> => {
  const { run } = cliAs(harness.world.ada.token, 'alpha');
  return await importVoiceExport(
    async (verb, payload) => {
      const answered = await run(verb, payload);
      if (payload['clientId'] === lostFor) throw new Error('the answer was lost on the way back');
      return answered;
    },
    path,
    apply,
  );
};

/** Bea, bravo's owner, given the questionnaire keys business-wide, as an owner holds them. */
export async function bravoOwnerCopies(): Promise<void> {
  await harness.world.db.app.withBusiness(harness.world.bravo, async (tx) => {
    for (const action of ['manage', 'read'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one grant after another, in one transaction
      await grantTo(tx, member(harness.world.bea), action, undefined, false, 'questionnaire');
    }
  });
}

/** Every table an import writes, each as a digest, with every submission. */
export const importStored = async (): Promise<readonly unknown[]> => [
  ...(await voiceStored()),
  await submissionsStored(),
];

/** One admin query's `row` column, each row as text. */
const rowsOf = async (sql: string): Promise<readonly string[]> =>
  ((await harness.world.db.admin.execute(sql)) as readonly { readonly row: string }[]).map(
    (one) => one.row,
  );

/** The import's own audit events and operation records, each row as text: what every call adds. */
export async function importKept(): Promise<{
  readonly audit: readonly string[];
  readonly operations: readonly string[];
}> {
  return {
    audit: await rowsOf(
      "select a::text as row from public.audit_events a where a.command = 'questionnaire.import'",
    ),
    operations: await rowsOf(
      "select o.result::text as row from public.operations o where o.command = 'questionnaire.import'",
    ),
  };
}
