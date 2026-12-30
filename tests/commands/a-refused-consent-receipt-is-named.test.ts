// SPDX-License-Identifier: AGPL-3.0-only
//
// #3918: `questionnaire.import` takes up to 100 consent receipts in one call, and one that is
// wrong refuses them all. The refusal says which receipt, by its revision, and which field, and
// repeats nothing else that was sent; the command line prints both. The receipts are judged
// before the database is asked, so the transaction here only says when it was reached. Every
// value is made up.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Run } from '../../apps/cli/client.ts';
import { VOICE_EXPORT_FORMAT, importVoiceExport } from '../../apps/cli/voice-import.ts';
import type { CommandContext } from '../../packages/core-commands/src/commands/context.ts';
import { importQuestionnaire } from '../../packages/core-commands/src/commands/questionnaire-import.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { receipt } from '../records/voice-consent-receipt.ts';

const CLIENT = '11111111-1111-4111-8111-111111111111';
const OTHER_CLIENT = '22222222-2222-4222-8222-222222222222';
const REACHED = 'the database was asked';
const SENT = 'MADE-UP-SENT-VALUE';
const context = { session: { actorId: CLIENT } } as unknown as CommandContext;
const unread = {
  businessId: CLIENT,
  query: () => Promise.reject(new Error(REACHED)),
} as unknown as TenantQuery;

interface Refusal {
  readonly code: string;
  readonly names: readonly string[];
  readonly fixes: readonly string[];
}

const send = async (body: object): Promise<unknown> =>
  await importQuestionnaire(unread, context, {
    command: 'questionnaire.import',
    operationId: CLIENT,
    clientId: CLIENT,
    spaceCode: 'space-made-up',
    ...body,
  } as never);

async function refusalOf(consents: unknown, more: object = {}): Promise<Refusal> {
  const { refusal } = (await send({ consents, ...more })) as { readonly refusal?: Refusal };
  if (refusal === undefined) throw new Error('the call was not refused');
  return refusal;
}

/** Receipt 41 among good ones, changed as given. */
const among = (change: object): readonly unknown[] => [
  receipt(3),
  { ...receipt(5), revision: 41, ...change },
  receipt(4),
];

const { termsPolicyId: _left, ...withoutPolicy } = receipt(5);

const WRONG: readonly (readonly [string, readonly unknown[], string, string])[] = [
  ['a day that does not exist', among({ acceptedAt: '2026-02-30T03:04:05Z' }), 'acceptedAt', '41'],
  ['a time to come', among({ recordedAt: '2999-01-01T00:00:00Z' }), 'recordedAt', '41'],
  ['a digest that is none', among({ termsSnapshotSha256: SENT }), 'termsSnapshotSha256', '41'],
  ['a text that is too long', among({ noticeVersion: SENT.repeat(40) }), 'noticeVersion', '41'],
  ['a flag sent as text', among({ allowExternalAi: SENT }), 'allowExternalAi', '41'],
  [
    'a field left out',
    [receipt(3), { ...withoutPolicy, revision: 41 }, receipt(4)],
    'termsPolicyId',
    '41',
  ],
  ['a revision sent twice', [receipt(3), receipt(4), receipt(3)], 'revision', '3'],
];

describe('one wrong consent receipt among good ones', () => {
  it.each(WRONG)(
    '%s: the receipt and its field are named, dry run and real run alike',
    async (_what, consents, field, revision) => {
      const dry = await refusalOf(consents);
      expect(dry.code).toBe('FIELD_VALUE_INVALID');
      expect(dry.names).toEqual([`consents.${field}`]);
      expect(dry.fixes).toHaveLength(1);
      expect(dry.fixes[0]).toContain(`receipt with revision ${revision} `);
      expect(dry.fixes[0]).toContain(field === 'revision' ? 'more than once' : field);
      expect(await refusalOf(consents, { apply: true })).toEqual(dry);
    },
  );

  it('repeats no value that was sent, nor a field name the format does not have', async () => {
    const said = [
      await refusalOf(among({ acceptedAt: SENT })),
      await refusalOf(among({ privacySourceUrl: `${SENT}\u0000` })),
      await refusalOf(among({ revision: SENT })),
      await refusalOf(among({ [SENT]: SENT })),
      await refusalOf([receipt(3), SENT]),
      await refusalOf(SENT),
    ];
    expect(JSON.stringify(said)).not.toContain(SENT);
    expect(said.map((one) => one.names)).toEqual([
      ['consents.acceptedAt'],
      ['consents.privacySourceUrl'],
      ['consents.revision'],
      ['consents'],
      ['consents'],
      ['consents'],
    ]);
    expect(said[3]?.fixes[0]).toContain('receipt with revision 41 ');
  });

  it.each([0, -1, 1.5, 2_147_483_648, null])(
    'a receipt whose own revision is wrong (%s) goes by its place in the list',
    async (revision) => {
      const refusal = await refusalOf(among({ revision }));
      expect(refusal.names).toEqual(['consents.revision']);
      expect(refusal.fixes[0]).toContain('receipt at place 2 in the list');
    },
  );
});

describe('consent receipts, judged before the database is asked', () => {
  it('another client’s id gets the same words, before any client is looked up', async () => {
    const consents = among({ acceptedAt: '2026-02-30T03:04:05Z' });
    expect(await refusalOf(consents, { clientId: OTHER_CLIENT })).toEqual(
      await refusalOf(consents),
    );
  });

  it('good receipts alone go on to the database', async () => {
    await expect(send({ consents: [receipt(3), receipt(4)] })).rejects.toThrow(REACHED);
  });
});

describe('the command line', () => {
  const folder = mkdtempSync(join(tmpdir(), 'cli-consent-receipt-'));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it.each([false, true])(
    'prints which receipt and which field (apply %s), and not the value',
    async (apply) => {
      const path = join(folder, `export-${String(apply)}.json`);
      const consents = among({ acceptedAt: SENT });
      const space = { clientId: CLIENT, spaceCode: 'space-made-up', consents };
      writeFileSync(path, JSON.stringify({ format: VOICE_EXPORT_FORMAT, spaces: [space] }), {
        mode: 0o600,
      });
      const run: Run = async (_verb, payload) => {
        const { code, names, fixes } = await refusalOf(payload['consents'], {
          apply: payload['apply'],
        });
        return { status: 422, body: { refused: true, code, names, fixes } };
      };
      const { exit, receipt: printed } = await importVoiceExport(run, path, apply);
      expect(exit).toBe(1);
      const [skipped] = printed.sections.skipped;
      expect(skipped).toMatchObject({
        clientId: CLIENT,
        code: 'FIELD_VALUE_INVALID',
        names: ['consents.acceptedAt'],
      });
      expect(skipped?.why.join(' ')).toContain('receipt with revision 41 has a wrong acceptedAt');
      expect(JSON.stringify(printed)).not.toContain(SENT);
    },
  );
});
