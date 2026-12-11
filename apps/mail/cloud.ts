// SPDX-License-Identifier: AGPL-3.0-only
import {
  connect,
  connectAsAdmin,
  isBusinessId,
  type BusinessId,
} from '../../packages/core-records/src/index.ts';
import {
  mailCipher,
  rememberMailEvent,
  reconcileMailEvents,
  runCloudMail,
} from '../../packages/core-custody/src/index.ts';
import { cloudMailSettings } from './cloud-settings.ts';
import { createCloudMailHandler } from './handler.ts';
import { cloudResend } from './resend.ts';

declare const Deno: {
  readonly env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): unknown;
};

const names = [
  'DATABASE_MAIL_URL',
  'MAIL_DATABASE_LOOKUP_URL',
  'MAIL_BUSINESS_KEYS',
  'RESEND_API_KEY',
  'MAIL_PAYLOAD_KEY',
  'MAIL_TRIGGER_SECRET',
  'MAIL_WEBHOOK_SECRET',
  'MAIL_DOMAIN_ID',
  'MAIL_FROM',
  'MAIL_REPLY_TO',
  'MAIL_APP_ORIGIN',
  'MAIL_OWNER_TEST_TO',
];
const settings = cloudMailSettings(
  Object.fromEntries(names.map((name) => [name, Deno.env.get(name)])),
);
const cipher = mailCipher(settings.payloadKey);
const provider = cloudResend(settings.apiKey, settings.domainId);

/** Request-scoped connections close before responding, including on a provider or SQL failure. */
async function usingDatabase(
  work: (context: {
    database: ReturnType<typeof connect>;
    businesses: readonly BusinessId[];
  }) => Promise<void>,
): Promise<void> {
  const lookup = connectAsAdmin(settings.lookupUrl, { source: 'lookup', max: 1, idleSeconds: 1 });
  const database = connect(settings.databaseUrl, { source: 'runtime', max: 1, idleSeconds: 1 });
  try {
    const businesses: BusinessId[] = [];
    for (const key of settings.businessKeys) {
      // oxlint-disable-next-line no-await-in-loop -- lookup role can read only id and key
      const rows = await lookup.transaction(
        async (query) => {
          await query('set local role ops_astro_lookup');
          return await query<{ id: string }>(
            'select id from public.businesses where key = $1 limit 2',
            [key],
          );
        },
        { deadline: Date.now() + 3000 },
      );
      const id = rows[0]?.id;
      if (rows.length !== 1 || id === undefined || !isBusinessId(id))
        throw new Error('Mail business scope is unavailable.');
      businesses.push(id);
    }
    await work({ database, businesses });
  } finally {
    await Promise.allSettled([lookup.close(), database.close()]);
  }
}

Deno.serve(
  createCloudMailHandler({
    triggerSecret: settings.triggerSecret,
    webhookSecret: settings.webhookSecret,
    from: settings.from,
    run: async () =>
      await usingDatabase(
        async ({ database, businesses }) =>
          await runCloudMail({
            database,
            businesses,
            cipher,
            provider,
            identity: settings,
            ownerTestTo: settings.ownerTestTo,
          }),
      ),
    event: async (event) =>
      await usingDatabase(async ({ database, businesses }) => {
        const first = businesses[0];
        if (first === undefined) return;
        await rememberMailEvent(database, first, event);
        for (const business of businesses) {
          // oxlint-disable-next-line no-await-in-loop
          await reconcileMailEvents(database, business, Date.now() + 3000);
        }
      }),
  }),
);
