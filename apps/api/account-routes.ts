// SPDX-License-Identifier: AGPL-3.0-only
//
// Two of the API's person-facing pieces that need nothing of the door in
// app.ts: the public legal documents (C81; the installation's own, #1999) and the sign-out a business
// refused that still ends its session (C58). Moved out of app.ts whole when
// batch 2b joined it past the 1000-line limit.

import { mintPublicLegal } from './live-public-legal.ts';
import type { LiveRealtimeOptions } from './live-realtime.ts';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  endProviderSession,
  isBusinessId,
  PUBLIC_LEGAL_DOCUMENTS,
  readPublishedLegal,
} from '../../packages/core-records/src/index.ts';
import type {
  BusinessId,
  Database,
  LegalDocument,
  VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import {
  endOtherSessions,
  enrolSecondFactor,
  isCommandRefusal,
  listOwnSessions,
  removeSecondFactor,
  signOutSession,
  verifySecondFactor,
} from '../../packages/core-commands/src/index.ts';
import type { CommandRefusal, FactorProvider } from '../../packages/core-commands/src/index.ts';
import { bearerOf, sessionCookieOf } from './auth/session.ts';
import { keepingRefresh, type RenewalOptions } from './auth/renewal-custody.ts';
import { INSTALLATION_LEGAL_PREFIX, PUBLIC_PREFIX } from '../../packages/core-wire/src/index.ts';

/** What the public legal read needs of the API's options. */
interface PublicLegalOptions {
  readonly database: Database;
  readonly liveRealtime?: LiveRealtimeOptions;
  readonly resolveBusiness: (businessKey: string) => Promise<string | undefined>;
}

/**
 * A business's published legal documents (C81), read with no sign-in: the
 * version published most recently, its words and their digest, or the version
 * an evidence link pins with `?version=&digest=` (`legalVersionPath`). No
 * business, nothing published, the breach runbook (the operators' own), a
 * name that is no document, and a pin that is partial or names no published
 * version with those words are one answer, so the address tells an outsider
 * nothing about which businesses exist or what they have drafted.
 */
export function mountPublicLegal(api: Hono, options: PublicLegalOptions): void {
  api.get(`${PUBLIC_PREFIX}:businessKey/legal/:document`, async (context) => {
    return await servePublished(context, options, async () => {
      return await options.resolveBusiness(context.req.param('businessKey'));
    });
  });
  api.post(
    `${PUBLIC_PREFIX}:businessKey/legal/:document/live/realtime`,
    async (context) =>
      await servePublicLegalToken(
        context,
        options,
        async () => await options.resolveBusiness(context.req.param('businessKey')),
      ),
  );
  api.post(
    `${INSTALLATION_LEGAL_PREFIX}:document/live/realtime`,
    async (context) =>
      await servePublicLegalToken(
        context,
        options,
        async () => await operatingBusiness(options.database),
      ),
  );
  // #1999 PR 1: the installation's own documents at an address that names no
  // business, read from the business the write-once pointer names (0059,
  // 0062) and from no other: no pointer is the same one answer.
  api.get(`${INSTALLATION_LEGAL_PREFIX}:document`, async (context) => {
    return await servePublished(context, options, async () => {
      return await operatingBusiness(options.database);
    });
  });
}

async function servePublicLegalToken(
  context: Context,
  options: PublicLegalOptions,
  businessOf: () => Promise<string | undefined>,
): Promise<Response> {
  const document = context.req.param('document') ?? '';
  if (options.liveRealtime === undefined) return new Response(null, { status: 404 });
  // Pinned evidence never subscribes. Invalid document names resolve no business.
  const allowed =
    PUBLIC_LEGAL_DOCUMENTS.includes(document as LegalDocument) &&
    context.req.query('version') === undefined &&
    context.req.query('digest') === undefined;
  const business = allowed ? await businessOf() : undefined;
  const minted =
    business === undefined
      ? undefined
      : await mintPublicLegal(options.database, options.liveRealtime, business, document);
  context.header('cache-control', 'no-store');
  return minted === undefined ? context.json({ code: 'NOT_FOUND' }, 404) : context.json(minted);
}

/**
 * One published document of the business `businessOf` names, or the one
 * NOT_FOUND. The business is asked only for a public document and a whole or
 * absent pin, so a refused name or pin reads no business at all.
 */
async function servePublished(
  context: Context,
  options: PublicLegalOptions,
  businessOf: () => Promise<string | undefined>,
): Promise<Response> {
  const PUBLIC: ReadonlySet<string> = new Set(PUBLIC_LEGAL_DOCUMENTS);
  const document = context.req.param('document') ?? '';
  const version = context.req.query('version');
  const digest = context.req.query('digest');
  const partial = (version === undefined) !== (digest === undefined);
  const pin = version !== undefined && digest !== undefined ? { version, digest } : undefined;
  const businessId = PUBLIC.has(document) && !partial ? await businessOf() : undefined;
  const published =
    businessId === undefined
      ? undefined
      : await options.database.withBusiness(
          businessId,
          async (tx) => await readPublishedLegal(tx, document as LegalDocument, pin),
        );
  if (published === undefined) return context.json({ code: 'NOT_FOUND' }, 404);
  return context.json({ ...published, publishedAt: published.publishedAt.toISOString() }, 200);
}

/** The business that operates the installation (`ops.installation`), which the application reads. */
async function operatingBusiness(database: Database): Promise<string | undefined> {
  const [row] = await database.withBusiness(
    NO_BUSINESS,
    async (tx) =>
      await tx.query<{ readonly id: string | null }>(
        'select operator_business_id::text as id from ops.installation limit 1',
      ),
  );
  const id = row?.id ?? undefined;
  return id !== undefined && isBusinessId(id) ? id : undefined;
}

/** The nil id: it names no business, so a statement under it reads no tenant row. */
const NO_BUSINESS = '00000000-0000-0000-0000-000000000000' as BusinessId;

/**
 * C58: a sign-out this business refused (it no longer admits the person, say)
 * still ends the verified token's own session in every business, then at the
 * provider. The door has checked the token and the cross-site rule; a token
 * naming no session ends nothing, and the refusal is still answered.
 */
export async function signOutRefused(
  options: { readonly database: Database },
  caller: {
    readonly businessId: string;
    readonly presented: VerifiedSubject;
    readonly accessToken: string;
  },
  factors: FactorProvider,
): Promise<void> {
  const { sessionId } = caller.presented;
  if (sessionId === undefined) return;
  await options.database.withBusiness(caller.businessId, async (tx) => {
    await endProviderSession(tx, sessionId);
  });
  await factors.signOut(caller.accessToken, 'local');
}

/**
 * A verify swaps the session's refresh token at the provider: a renewable
 * session's kept one follows it, and the answer leaves without it.
 */
function keptThrough(
  factors: FactorProvider,
  options: { readonly database: Database; readonly renewal?: RenewalOptions },
  caller: { readonly businessId: string; readonly presented: VerifiedSubject },
): FactorProvider {
  return keepingRefresh(factors, {
    database: options.database,
    businessId: caller.businessId,
    presented: caller.presented,
    ...(options.renewal === undefined ? {} : { renewal: options.renewal }),
    startsRenewal: false,
  });
}

/**
 * A verify's answer as it leaves: the new access token for the page to trade,
 * its life and the other sessions ended, never the provider's refresh token,
 * which stays on the server.
 */
function withoutRefresh<T extends object>(
  answer: T | CommandRefusal,
): Omit<T, 'refreshToken'> | CommandRefusal {
  if (isCommandRefusal(answer)) return answer;
  const { refreshToken: _kept, ...shown } = answer as T & { readonly refreshToken?: unknown };
  return shown;
}

/** What the API lends the account routes: its door on the person prefix, and its refusal. */
export interface AccountDoor {
  readonly prefix: string;
  readonly admit: (context: Context) => Promise<
    | Response
    | {
        readonly businessId: string;
        readonly presented: VerifiedSubject;
        readonly body: Readonly<Record<string, unknown>>;
      }
  >;
  readonly refuse: (context: Context, refusal: CommandRefusal) => Response;
  readonly unknownLogin: () => CommandRefusal;
}

/**
 * The person's own account routes (C58, C59): the second factor and their
 * sessions, each through the person prefix's door and its business.
 */
export function mountFactorRoutes(
  api: Hono,
  options: { readonly database: Database; readonly renewal?: RenewalOptions },
  factors: FactorProvider,
  door: AccountDoor,
): void {
  const routes = new Hono();
  type Caller = Parameters<typeof enrolSecondFactor>[0];
  const keeping = (caller: Caller): FactorProvider => keptThrough(factors, options, caller);
  const acts = {
    'factor/enrol': async (caller: Caller) => await enrolSecondFactor(caller, factors),
    'factor/verify': async (caller: Caller, body: unknown) =>
      withoutRefresh(await verifySecondFactor(caller, body, keeping(caller))),
    'factor/remove': async (caller: Caller, body: unknown) =>
      await removeSecondFactor(caller, body, keeping(caller)),
    'sessions/list': async (caller: Caller, body: unknown) => await listOwnSessions(caller, body),
    'sessions/end-others': async (caller: Caller, body: unknown) =>
      await endOtherSessions(caller, body, factors),
    'sessions/sign-out': async (caller: Caller, body: unknown) =>
      await signOutSession(caller, body, factors),
  } as const;
  for (const [name, act] of Object.entries(acts)) {
    routes.post(`/account/${name}`, async (context) => {
      const admitted = await door.admit(context);
      if (admitted instanceof Response) return admitted;
      // The person's own token, as the door took it: the bearer, or the browser's session cookie.
      const accessToken = bearerOf(context.req) ?? sessionCookieOf(context.req);
      if (accessToken === undefined) {
        return door.refuse(context, door.unknownLogin());
      }
      const caller = {
        database: options.database,
        businessId: admitted.businessId,
        presented: admitted.presented,
        accessToken,
      };
      const result = await act(caller, admitted.body);
      if (isCommandRefusal(result)) {
        if (name === 'sessions/sign-out' && result.code !== 'COMMAND_BODY_INVALID') {
          await signOutRefused(options, caller, factors);
        }
        return door.refuse(context, result);
      }
      return context.json(result, 200);
    });
  }
  api.route(`${door.prefix}:businessKey`, routes);
}
