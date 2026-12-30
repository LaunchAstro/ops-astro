// SPDX-License-Identifier: AGPL-3.0-only
//
// The composition root. With the function entry (`function.ts`), which builds
// the same `composeApi` on Vercel, the only place that reads the environment,
// opens a connection, chooses an authentication adapter and binds a port.
//
// Everything the boundary needs is handed to it here, which is what makes the
// claims in `app.ts` checkable: there is exactly one construction of the
// verifier, one business resolver and one database, and they are visible in
// one file rather than spread across the modules that use them.
//
// The file is two halves. `composeApi` is the wiring and nothing else: given
// the connections and the key set's address it builds the served app, fault mapping
// included, and touches no environment, socket or process. `main` reads the
// environment, runs restart recovery, calls `composeApi` and listens, and runs
// only when this file is the process's entry, so a test imports the same
// wiring the server listens with rather than keeping a copy of it.
//
// Two decisions worth seeing.
//
// **`/api/health` reports what it measured.** It runs a statement and answers
// from the result, so an unreachable database is a 503 saying so rather than a
// 200 that a caller has to disbelieve. Checklist case B7 needs the difference
// between unavailable and denied to be real at the source, not painted on in
// the browser.
//
// **The business key is resolved as the lookup identity, and only the key.**
// The tenancy root is behind forced row security keyed on the setting the
// serving transaction has not set yet, so the mapping from a path segment to a
// business identifier cannot be read by the application role: it is the one
// lookup that has to precede tenancy. It runs as `ops_astro_lookup` (0046),
// which reads a business's id and key and nothing else, on the owner's
// connection locally and on the function's lookup login on Vercel (G2). It
// reads one column of one row by key and answers nothing else, and every
// statement after it runs through `withBusiness` like everything else in the
// slice.

import { mediaStoreSettings, startMediaStore, type MediaReadBack } from './media-store.ts';
import { withLive, type LiveMinting } from './live-realtime-settings.ts';

export { withLive };
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import {
  connect,
  connectAsAdmin,
  connectListener,
  createQuotaGate,
  createRenewalSealer,
  loginLiveElsewhere,
  isBusinessId,
  KEY_FILE_VARIABLE,
  readEnvFile,
  withQuotaScope,
} from '../../packages/core-records/src/index.ts';
import type {
  AdminConnection,
  BusinessId,
  Database,
  QuotaOptions,
} from '../../packages/core-records/src/index.ts';
import { createApi, type LiveOptions, type ReadAdmitter, type ReadExecutor } from './app.ts';
import { createAlerts, faultCode, sinkFrom, type Alerts } from './alerts/sink.ts';
import {
  executeAgentCommand,
  executeCredentialCommand,
  executeCommand,
  executeRead as readExecutor,
  type ConversationExchange,
  type ModelCallExecutor,
  admitReads,
  withCarrier,
  withMediaStore,
  withReferenceStore,
  withMediaReadBack,
  type MediaStoreSource,
  type LoginProvider,
} from '../../packages/core-commands/src/index.ts';
import type { Carrier } from '../../packages/core-custody/src/index.ts';
import {
  CRASH_POINT_VARIABLE,
  crashSeamProblem,
  runtimeKeys,
  runtimeKeysProblem,
  withRuntimeKeys,
} from '../../packages/core-runtime/src/index.ts';
import type { RuntimeKeys } from '../../packages/core-runtime/src/index.ts';
import { siteCatalogue } from '../../packages/core-connectors/src/index.ts';
import type { AgentLimits } from './auth/agent-quota.ts';
import { createGoTrueFactors } from './auth/factors.ts';
import { createGoTrueRefresh } from './auth/refresh.ts';
import { publishableKey } from './auth/publishable-key.ts';
import { errorSinkLink, type ErrorSinkLink } from './health/error-sink-link.ts';
import { createLangfuseHealth } from './health/tracing.ts';
import { goTrueLogins, providerAdminKey } from './auth/provider-logins.ts';
import {
  createSupabaseVerifiers,
  keySetUrlFor,
  type SupabaseVerifierOptions,
} from './auth/supabase.ts';
import { LIVE_CHANNEL, startLiveTopics } from './live.ts';
import { createLivePresence } from './live-presence.ts';
import { isLoopback, migrationHead, readIdentity, type ServedIdentity } from './identity.ts';
import { mountAuthEmailHook, type AuthEmailHookOptions } from './auth-email-hook.ts';
import { enquiryHookOption, mountEnquiryHook, type EnquiryHook } from './enquiry-hook.ts';
import { openFormsOption, type OpenForms } from './open-form-pass.ts';
import { mountOpenForms } from './open-forms.ts';
import { mailHookSettings, mountMailHook, type MailHookOptions } from './mail-hook.ts';
import { brokerSettings, startModelBroker } from './model-broker.ts';
import { carrierSettings } from './model-carrier.ts';
import { carriedAnswers } from './model-carriage.ts';
import { mailDeliverySettings, startMailDelivery } from './mail-delivery.ts';
import { mountEnrolment } from './enrolment.ts';
import { mountPasswordSet, type PasswordSetOptions } from './password-set.ts';
import { passwordSetSettings, startPasswordSet } from './password-set-settings.ts';
import type { AuthAdminClient } from './auth-admin-client.ts';
import { startTraceExporter, traceExportSettings } from './trace-exporter.ts';
import { startConversationSweeper } from './conversation-sweeper.ts';
import { startOccurrenceSweeper } from './occurrence-sweeper.ts';
import {
  describeRecovered,
  parseRecoveryScope,
  recoverDeployment,
  passDeployment,
  registerEffectLookup,
  startSweeper,
  RECOVERY_SCOPE_SETTING,
} from './recovery-entry.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A well-formed business id that names no business: health's statement reads nothing. */
const NIL_BUSINESS = '00000000-0000-0000-0000-000000000000';

/**
 * The real environment wins, so a shell can override a local file.
 *
 * A key file named in the real environment is not shadowed by the checkout's
 * keyring: with `DELEGATION_CREDENTIAL_KEY_FILE` set, `.local/delegation.env`
 * is not read. Copied into the process environment its two settings would be
 * explicit configuration, and `configuredCredentialKeys` never consults the
 * named file once either is present (`credential-keys.ts`).
 */
export function localEnvironment(): Readonly<Record<string, string | undefined>> {
  const keyFileNamed = (process.env[KEY_FILE_VARIABLE] ?? '') !== '';
  return {
    ...readEnvFile(join(ROOT, '.local', 'db.env')),
    ...readEnvFile(join(ROOT, '.local', 'auth.env')),
    // The decision signing key. Written by `scripts/local-seed.mjs` into a
    // gitignored file of its own, beside the two the database and GoTrue
    // scripts write, because it is a deployment secret rather than a
    // connection string and it has no business in either of theirs.
    ...readEnvFile(join(ROOT, '.local', 'gate.env')),
    // The delegation credential keyring, in a gitignored file of its own for
    // the same reason, and never the gate key.
    ...(keyFileNamed ? {} : readEnvFile(join(ROOT, '.local', 'delegation.env'))),
    // The deployment's businesses for restart recovery, `RECOVERY_BUSINESS_KEYS`.
    // Deployment configuration rather than a secret, in a file of its own so the
    // database script that rewrites `db.env` cannot drop it.
    ...readEnvFile(join(ROOT, '.local', 'recovery.env')),
    // The broker's public key custody seals secrets to (C31). Public: the
    // private half is the broker's and never in this process's files.
    ...readEnvFile(join(ROOT, '.local', 'custody.env')),
    ...process.env,
  };
}

/** The business lookup identity (0046) the resolver takes by name. */
export const LOOKUP_ROLE = 'ops_astro_lookup';

/**
 * The business key to its identifier, read afresh on every call and never
 * kept: a key handed from one business to another names the new holder on the
 * next request, never the business that held it before, and a business created
 * while the server is up is reachable without a restart.
 *
 * **A key two businesses hold names neither.** Since 0027
 * (`businesses_key_global_idx`) storage refuses a second business under a
 * held key. The lookup still reads up to two rows and answers the unresolved
 * refusal for more than one, rather than serving whichever row came back
 * first, as the backstop for a database below 0027. The key resolves again
 * once only one business holds it.
 */
export function createBusinessResolver(
  admin: AdminConnection,
): (businessKey: string) => Promise<string | undefined> {
  return async function resolveBusiness(businessKey: string): Promise<string | undefined> {
    if (businessKey === '') return undefined;
    // As the lookup identity (0046), which reads id and key and nothing else.
    const rows = await admin.transaction(async (execute) => {
      await execute(`set local role ${LOOKUP_ROLE}`);
      return await execute<{ id: string }>(
        'select id from public.businesses where key = $1 limit 2',
        [businessKey],
      );
    });
    if (rows.length !== 1) return undefined;
    const id = rows[0]?.id;
    return id !== undefined && isBusinessId(id) ? id : undefined;
  };
}

/** What `composeApi` wires. Every value is one `main` read or opened. */
export interface ApiConfig {
  /** The application role's connection, the one every request runs on. */
  readonly database: Database;
  /**
   * The connection the business key (as the lookup identity) and `/api/health`
   * run on: the owner's locally, the lookup login on Vercel. The identity
   * route, mounted only by `main`, reads the migration ledger on it too.
   */
  readonly admin: AdminConnection;
  /**
   * #1999 PR 1: the connection the sign-in lookup takes `ops_astro_sign_in` on
   * by name: the owner's locally, `DATABASE_SIGN_IN_URL`'s login on Vercel.
   * Absent, the three sign-in routes answer unavailable.
   */
  readonly signInLookup?: AdminConnection;
  /** The issuer and published key set bearers are checked against: public keys only. */
  readonly signIn: Omit<SupabaseVerifierOptions, 'onRefusal'>;
  /** The provider's publishable key the page sends with a sign-in: public; '' or absent, none. */
  readonly providerKey?: string;
  /** The signing key and delegation keyring `main` read, never put in `process.env`. */
  readonly keys: RuntimeKeys;
  /**
   * The provider admin API's key (`providerAdminKey`), for C58's calls on an
   * ended login only; sign-in never reads it. Absent, those calls are not sent
   * and stay owed.
   */
  readonly providerAdminKey?: () => Promise<string>;
  /** Langfuse's URL, `LANGFUSE_HOST` (C34); absent is tracing switched off. */
  readonly tracingUrl?: string;
  /** The error sink's web address, `OPS_ERROR_SINK_URL` (C55); absent is no link. */
  readonly errorSink?: ErrorSinkLink;
  /**
   * The read half of the surface. Absent means `reads/execute.ts`, imported
   * statically, so a module that fails to load stops the server rather than
   * turning every read into `DEPENDENCY_NOT_LANDED`. A test hands in its own
   * to reach the fault branch.
   */
  readonly executeRead?: ReadExecutor;
  /** Read once at process start (`identity.ts`); absent, the identity route is not mounted. */
  readonly identity?: ServedIdentity;
  /**
   * The live task channel, started by `main`; absent, the event route is not
   * mounted. Its check is `admitReads` unless a test hands in its own to count.
   */
  readonly live?: Omit<LiveOptions, 'admit'> & { readonly admit?: ReadAdmitter };
  /** #1277: the Realtime token's signing key and address; absent, the mint route is not mounted. */
  readonly liveRealtime?: { readonly minting: LiveMinting };
  /** The email provider's delivery hook (AW-07b); absent, the hook route is not mounted. */
  readonly mailHook?: MailHookOptions;
  /** The login provider's Send Email hook (C39-T); absent, the hook route is not mounted. */
  readonly authEmailHook?: AuthEmailHookOptions;
  /** A form outside the app sending enquiries (#3342); absent, the route is not mounted. */
  readonly enquiryHook?: EnquiryHook;
  /** Forms made in the app, open to the websites they list (#4208); absent, not mounted. */
  readonly openForms?: OpenForms;
  /** C40's `POST /api/password/set` over these businesses and broker; absent, not mounted. */
  readonly passwordSet?: PasswordSetOptions;
  /** The hosted key holder acts only on recorded jobs. */
  readonly authAdmin?: AuthAdminClient;
  readonly provisionAccepted?: (token: string) => Promise<void>;
  /** `model.call` through the credential broker; absent where none is configured. */
  readonly executeModelCall?: ModelCallExecutor;
  /** AW-03's exchange through the same broker; absent where none is configured. */
  readonly answerConversation?: ConversationExchange;
  /** The model agent that carries this deployment's conversations (#1531); absent, none joins. */
  readonly carrier?: Carrier;
  /** The store the review media commands use (#2123); absent, they answer `MEDIA_STORE_OFF`. */
  readonly mediaStore?: MediaStoreSource;
  /** The store of clients' References alone (#4004); it opens no review media upload. */
  readonly referenceStore?: MediaStoreSource;
  readonly mediaReadBack?: MediaReadBack;
  /** The error sink and the security detections (ticket S0-2); absent without a sink. */
  readonly alerts?: Alerts;
  /** The agent credential's limits in this process (API-2); absent, the defaults. */
  readonly agentLimits?: AgentLimits;
  /** The quota table and clock; absent means `QUOTAS` and the wall clock. */
  readonly quota?: QuotaOptions;
}

export interface ComposedApi {
  /** The served app: `/api/health`, the boundary, and the fault mapping. */
  readonly app: Hono;
  /** The sign-in provider's calls for an ended login (C58), for the retry. */
  readonly logins: LoginProvider;
  /**
   * The app's own business resolver. Restart recovery resolves its keys
   * through it before the port is bound, so the recovery and the requests that
   * follow share one lookup.
   */
  readonly resolveBusiness: (businessKey: string) => Promise<string | undefined>;
}

/**
 * The admin connections a hosted function hands `composeApi`: the lookup's,
 * and (#1999 PR 1) the sign-in login's (`ops_astro_sign_in`) at `signInUrl`.
 * Unset, the three sign-in routes answer unavailable.
 */
export function adminConnections(
  admin: AdminConnection,
  signInUrl: string | undefined,
  idleSeconds: number,
): Pick<ApiConfig, 'admin' | 'signInLookup'> {
  return signInUrl === undefined || signInUrl === ''
    ? { admin }
    : { admin, signInLookup: connectAsAdmin(signInUrl, { source: 'sign-in', idleSeconds }) };
}

/**
 * The served app, wired. No environment, no socket, no process: the caller
 * owns those, which is what lets a test build this twice over one database.
 */
export function composeApi(config: ApiConfig): ComposedApi {
  const { database, admin } = config;
  const executeRead = config.executeRead ?? readExecutor;
  const logins = goTrueLogins(config.providerAdminKey, config.signIn.issuer);
  const resolveBusiness = createBusinessResolver(admin);
  const server = new Hono();
  // S0-6 no edge caching: the API is served behind Vercel's edge network, so
  // every answer under /api, a refusal, a fault and a missing route included,
  // tells every cache on the way not to keep it.
  server.use('/api/*', async (context, next) => {
    await next();
    context.res.headers.set('cache-control', 'private, no-store');
  });
  // This app's keys, for this request only: no other composition can replace them.
  server.use(async (_context, next) => await withRuntimeKeys(config.keys, next));
  // And its carrier (#1531), which the conversation commands read from their context.
  server.use(async (_context, next) => await withCarrier(config.carrier, next));
  // And its media store (#2123), none until custody carries one (#2773).
  server.use(async (_context, next) => await withMediaStore(config.mediaStore, next));
  server.use(async (_context, next) => await withReferenceStore(config.referenceStore, next));
  server.use(async (_context, next) => await withMediaReadBack(config.mediaReadBack, next));
  // Each request charged once to its quotas, after login resolution admits it.
  const quota = createQuotaGate(config.quota);
  server.use(async (_context, next) => await withQuotaScope(quota, next));

  // Measured, not assumed. `reachable` is the result of a statement that ran
  // on the runtime login (G2): the lookup answering proves nothing about it.
  // The nil id names no business, so the statement reads no row. `live` is a
  // probe sent on the runtime login and heard back on the listener.
  const probe = async (payload: string): Promise<void> => {
    await database.withBusiness(
      NIL_BUSINESS,
      async (tx) => await tx.query('select pg_notify($1, $2)', [LIVE_CHANNEL, payload]),
    );
  };
  server.get('/api/health', async (context) => {
    let reachable = false;
    let detail = '';
    let notificationQueue: number | null = null;
    try {
      const [row] = await database.withBusiness(
        NIL_BUSINESS,
        async (tx) =>
          await tx.query<{ usage: number }>('select pg_notification_queue_usage() as usage'),
      );
      notificationQueue = row?.usage ?? null;
      reachable = true;
    } catch (cause) {
      // Anyone may ask, so the answer is one fixed sentence; the cause goes to
      // this API's own log by its bounded code, never its words (#1326).
      detail = 'The database did not answer.';
      console.error(`api: health: the database did not answer (${faultCode(cause)})`);
    }
    return context.json(
      {
        ok: reachable,
        database: reachable ? 'reachable' : 'unreachable',
        reads: 'mounted',
        ...(config.live === undefined
          ? {}
          : {
              live: (await config.live.topics.hears(probe)) ? 'listening' : 'down',
              notificationQueue,
            }),
        detail,
      },
      reachable ? 200 : 503,
    );
  });

  // G3: the page reads its sign-in address here, so one web build serves every
  // environment. The issuer is public, and nothing is read to answer it.
  // The hosted provider also wants its publishable key, public too (S0-6).
  const key = config.providerKey ?? '';
  const signInAnswer = { issuer: config.signIn.issuer, ...(key === '' ? {} : { key }) };
  server.get('/api/sign-in', (context) => context.json(signInAnswer));

  const { identity } = config;
  if (identity !== undefined) {
    // Loopback only: the answer names the checkout path and the process id.
    server.get('/api/identity', async (context) => {
      const peer = (
        context.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
      )?.incoming?.socket?.remoteAddress;
      if (!isLoopback(peer)) return context.notFound();
      const ledger = await admin.execute<{ version: string; checksum: string }>(
        'select version, checksum from ops.schema_migrations',
      );
      return context.json({ ...identity, migrationHead: migrationHead(ledger) }, 200);
    });
  }

  // AW-07b: the provider's delivery and bounce events, verified by signature,
  // as system work with no sign-in (`mail-hook.ts`).
  // A refused signature on either hook feeds the security detections, as an API answer does.
  const observe = config.alerts === undefined ? {} : { observe: config.alerts.observe };
  if (config.mailHook !== undefined) {
    mountMailHook(server, database, { ...config.mailHook, ...observe });
  }
  // C39-T: the login provider's Auth mail, handed to the broker's send (`auth-email-hook.ts`).
  if (config.authEmailHook !== undefined) {
    mountAuthEmailHook(server, database, { ...config.authEmailHook, ...observe });
  }
  // #3342: enquiries from a form outside the app, verified by signature (`enquiry-hook.ts`).
  if (config.enquiryHook !== undefined) {
    mountEnquiryHook(server, database, { ...config.enquiryHook, resolveBusiness, ...observe });
  }
  // #4208: a form made in the app, given to the websites on its list (`open-forms.ts`).
  if (config.openForms !== undefined) {
    mountOpenForms(server, database, { ...config.openForms, resolveBusiness });
  }
  // C39-T: an invitation accepted on its one-time link, which needs the database alone.
  mountEnrolment(server, database, config.provisionAccepted);
  // C40: a reset token's password set, mounted when given; `main()` does not yet.
  if (config.passwordSet !== undefined) mountPasswordSet(server, database, config.passwordSet);

  const verifiers = createSupabaseVerifiers({
    ...config.signIn,
    // The reason alone: an answer the provider sent is never repeated.
    onRefusal: ({ reason }) => {
      console.error(`api: the sign-in key set answer was refused (${reason})`);
    },
  });
  server.route(
    '/',
    createApi({
      database,
      ...(config.agentLimits === undefined
        ? {}
        : { agentCredentials: { limits: config.agentLimits } }),
      verify: verifiers.verify,
      // A sign-in the page asks to renew, renewed through the provider's refresh grant,
      // only once the server holds the key its kept tokens are sealed under
      // (`SESSION_RENEWAL_KEY`): without it every trade gets today's cookie.
      ...(config.keys.renewal instanceof Buffer
        ? {
            renewal: {
              verify: verifiers.renewal,
              refresh: createGoTrueRefresh({
                baseUrl: config.signIn.issuer,
                ...(key === '' ? {} : { projectKey: key }),
              }),
              sealer: createRenewalSealer(config.keys.renewal),
            },
          }
        : {}),
      resolveBusiness,
      executeRead,
      executeCommand,
      executeAgentCommand,
      executeCredentialCommand,
      ...(config.live === undefined
        ? {}
        : { live: { ...config.live, admit: config.live.admit ?? admitReads } }),
      ...(config.liveRealtime === undefined
        ? {}
        : { liveRealtime: { minting: config.liveRealtime.minting } }),
      ...(config.executeModelCall === undefined
        ? {}
        : { executeModelCall: config.executeModelCall }),
      ...(config.answerConversation === undefined
        ? {}
        : { answerConversation: config.answerConversation }),
      // The provider GoTrue is: the one destination its factor calls reach.
      // A hosted gateway refuses them without the project's publishable key.
      factors: createGoTrueFactors({
        baseUrl: config.signIn.issuer,
        ...(key === '' ? {} : { projectKey: key }),
      }),
      logins,
      ...(config.authAdmin === undefined ? {} : { authAdmin: config.authAdmin }),
      // Only where a provider key is held (the local server): the Vercel
      // function has none, so it asks the owner nothing and leaves every
      // provider step to the endings loop (ORCH47).
      ...(config.providerAdminKey === undefined
        ? {}
        : {
            sharedLogin: async (subject: string, businessId: string) =>
              await loginLiveElsewhere(admin, subject, businessId),
          }),
      // C34: tracing where switched on; the watcher and error sink are C29's.
      health:
        config.tracingUrl === undefined
          ? {}
          : { tracing: createLangfuseHealth({ baseUrl: config.tracingUrl }) },
      ...(config.errorSink === undefined ? {} : { errorSink: config.errorSink }),
      ...(config.alerts === undefined ? {} : { observe: config.alerts.observe }),
      ...(config.signInLookup === undefined ? {} : { signInLookup: config.signInLookup }),
    }),
  );

  // A fault reaching here is a fault, not a refusal, and it is reported as one
  // rather than as a 404 that reads like a missing route or a 403 that reads
  // like a decision. The message is neither echoed nor logged: a message may
  // carry a value. The log gets a bounded code and a reference.
  server.onError((cause, context) => {
    const reference = randomUUID();
    console.error(
      `api: unhandled fault ${faultCode(cause)} (reference ${reference}): the request ` +
        'could not be completed. Its contents and the fault text are left out of this log.',
    );
    void config.alerts?.fault(cause);
    if ('getResponse' in cause) return cause.getResponse();
    return context.json({ code: 'SERVICE_UNAVAILABLE', names: [], fixes: [RETRY] }, 503);
  });

  return { app: server, logins, resolveBusiness };
}

/** One part of the server to stop, or none where that part is off. */
type Stopping = (() => Promise<unknown>) | undefined;

/**
 * The server's shutdown in two stages: the work that may be mid-pass first
 * (the live streams, the running passes of every interval job), then the pools and
 * processes that work uses. The second stage starts only once every part of
 * the first has settled, so a question or a send ends before its pool does.
 */
export async function shutDown(
  working: readonly Stopping[],
  pools: readonly Stopping[],
): Promise<void> {
  await Promise.allSettled(working.map(async (stop) => await stop?.()));
  await Promise.allSettled(pools.map(async (stop) => await stop?.()));
}

/** What `main` stops, each a part's stop or none where that part is off. */
export interface ServerParts {
  readonly topics: Stopping;
  readonly mail: Stopping;
  /** R7: the conversation sweep's running pass. */
  readonly conversations: Stopping;
  /** C33: the occurrence sweep's running pass (#1318). */
  readonly occurrences?: Stopping;
  /** T3b: the reconciliation pass's running pass. */
  readonly sweeper: Stopping;
  /** AW-13: the trace jobs' running passes, then their custody. */
  readonly tracer: Stopping;
  readonly database: Stopping;
  readonly admin: Stopping;
  readonly broker: Stopping;
}

/**
 * The two stages `main` hands `shutDown`: the live streams and every interval
 * job's running pass first, then the pools and processes they use.
 */
export function shutdownStages(
  parts: ServerParts,
): readonly [readonly Stopping[], readonly Stopping[]] {
  return [
    [parts.topics, parts.mail, parts.conversations, parts.occurrences, parts.sweeper, parts.tracer],
    [parts.database, parts.admin, parts.broker],
  ];
}

async function main(): Promise<void> {
  // T2c1: the crash seam is test-only, so an armed one outside test mode stops the start.
  const seam = crashSeamProblem(process.env);
  if (seam !== undefined) {
    console.error(`api: ${seam}`);
    process.exit(1);
  }
  if ((process.env[CRASH_POINT_VARIABLE] ?? '') !== '') {
    console.warn(
      `api: CRASH SEAM ARMED at ${String(process.env[CRASH_POINT_VARIABLE])} (test mode)`,
    );
  }
  const environment = localEnvironment();
  const port = Number(environment['API_PORT'] ?? 8790);
  const databaseUrl = environment['DATABASE_URL'];
  const adminUrl = environment['DATABASE_ADMIN_URL'];
  const issuer = environment['GOTRUE_URL'];
  const tracingUrl = environment['LANGFUSE_HOST'];
  const adminKey = providerAdminKey(environment, join(ROOT, '.local'));

  // A test's stand-in set, for a loopback issuer only: a hosted issuer's
  // tokens are checked against that provider's own published set, always.
  const keySetUrl = keySetUrlFor(environment['SUPABASE_KEY_SET_URL'] ?? '', issuer ?? '');
  if (keySetUrl === undefined) {
    console.error(
      'api: SUPABASE_KEY_SET_URL may name a loopback key set only, for a loopback issuer.',
    );
    process.exit(1);
  }
  // The hosted provider's public key: the page's sign-in and this server's
  // own provider calls (factors, sign-out) carry it. Only a public key passes.
  let providerKey: string;
  try {
    providerKey = publishableKey(environment['SUPABASE_PUBLISHABLE_KEY']);
  } catch (error) {
    console.error(`api: ${(error as Error).message}`);
    process.exit(1);
  }
  for (const [name, value] of [
    ['DATABASE_URL', databaseUrl],
    ['DATABASE_ADMIN_URL', adminUrl],
    ['GOTRUE_URL', issuer],
  ] as const) {
    if (value === undefined || value === '') {
      console.error(`api: ${name} is not set. Run scripts/local/db-up.sh and auth-up.sh first.`);
      process.exit(1);
    }
  }

  const database = connect(databaseUrl as string, { source: 'runtime' });
  const admin = connectAsAdmin(adminUrl as string, { source: 'admin' });
  // Read once and handed to `composeApi` as values; none go into `process.env`.
  const keys = runtimeKeys(environment);
  // Checked at boot so a malformed keyring stops the server with its reason,
  // rather than serving until the first agent pickup refuses. The problem names
  // the setting, never a key's bytes.
  const keysProblem = runtimeKeysProblem(keys);
  if (keysProblem !== undefined) {
    console.error(`api: ${keysProblem}`);
    process.exit(1);
  }

  // The operation catalogue registers at boot or the server does not start:
  // an operation missing one of its twelve declarations is refused here,
  // before any surface could offer it.
  const catalogue = siteCatalogue();
  if (!catalogue.ok) {
    console.error(`api: operation catalogue: ${catalogue.code} (${catalogue.fields.join(', ')})`);
    process.exit(1);
  }

  // LISTEN needs a direct or session-mode connection: hosted, `DATABASE_LISTEN_URL`.
  const listenUrl = environment['DATABASE_LISTEN_URL'] ?? (databaseUrl as string);
  const topics = await startLiveTopics(connectListener(listenUrl));
  // The credential broker (AW-01): custody's own process, started only from a
  // complete configuration. None configured, `model.call` answers 501.
  // A carried deployment (#1531) starts no custody process: its broker is the carriage's.
  const carried = carrierSettings(environment);
  if (carried.kind === 'invalid') {
    console.error(`api: ${carried.problem}`);
    process.exit(1);
  }
  const brokerConfig =
    carried.kind === 'carried' ? ({ kind: 'absent' } as const) : brokerSettings(environment);
  if (brokerConfig.kind === 'invalid') {
    console.error(`api: ${brokerConfig.problem}`);
    process.exit(1);
  }
  const mediaConfig = mediaStoreSettings(environment);
  if (mediaConfig.kind === 'invalid') {
    console.error(`api: ${mediaConfig.problem}`);
    process.exit(1);
  }
  // The diagnostic trace export (AW-13): off until `TRACE_EXPORT=on`; on with
  // a staged setting missing or malformed, the server stops before it listens.
  const traceConfig = traceExportSettings(environment);
  if (traceConfig.kind === 'invalid') {
    console.error(`api: ${traceConfig.problem}`);
    process.exit(1);
  }
  // AW-07b: the delivery worker, off unless `MAIL_DELIVERY=mock`; mock with a
  // setting missing or malformed stops the server here. The real provider runs
  // in the mail unit (`apps/mail/main.ts`) only, so this process never holds its key.
  const mailConfig = mailDeliverySettings(environment);
  if (mailConfig.kind === 'invalid' || mailConfig.kind === 'resend') {
    console.error(
      `api: ${mailConfig.kind === 'resend' ? 'MAIL_DELIVERY=resend runs in the mail unit, not the API' : mailConfig.problem}`,
    );
    process.exit(1);
  }
  const broker =
    brokerConfig.kind === 'configured' ? await startModelBroker(brokerConfig) : undefined;
  console.log(`api: credential broker ${broker === undefined ? 'not configured' : 'started'}`);
  const alerts = alertsFrom(environment);
  // #1277: the live key's id refused at sign-in, and with its private half the
  // Realtime token minted; a malformed setting stops the server, named.
  let live: ReturnType<typeof withLive>;
  try {
    live = withLive(environment, { issuer: issuer as string, keySetUrl });
  } catch (error) {
    console.error(`api: ${(error as Error).message}`);
    process.exit(1);
  }
  let errorSink: ErrorSinkLink;
  let enquiries: ReturnType<typeof enquiryHookOption> & ReturnType<typeof openFormsOption>;
  try {
    errorSink = errorSinkLink(environment);
    enquiries = { ...enquiryHookOption(environment), ...openFormsOption(environment) };
  } catch (error) {
    console.error(`api: ${(error as Error).message}`);
    process.exit(1);
  }
  // The password-set route, mounted only with `PASSWORD_SET=on`: its custody
  // holds the provider's service key for the issuer alone, and starts before
  // the port is bound; a bad setting stops the server, naming the setting.
  const passwordConfig = passwordSetSettings(environment);
  if (passwordConfig.kind === 'invalid') {
    console.error(`api: ${passwordConfig.problem}`);
    process.exit(1);
  }
  // AW-07b: the provider's delivery hook, mounted only with a hook secret in
  // the provider's form; a malformed one stops the server, naming the setting.
  const hookConfig = mailHookSettings(environment);
  if (hookConfig.kind === 'invalid') {
    console.error(`api: ${hookConfig.problem}`);
    process.exit(1);
  }
  // The hook's events land over the businesses restart recovery resolves, set
  // below before the port is bound.
  let hookBusinesses: readonly BusinessId[] = [];
  const passwords =
    passwordConfig.kind === 'on'
      ? await startPasswordSet(passwordConfig, async () => await Promise.resolve(hookBusinesses))
      : undefined;
  console.log(`api: password set ${passwords === undefined ? 'not mounted' : 'mounted'}`);

  const media = mediaConfig.kind === 'readback' ? await startMediaStore(mediaConfig) : undefined;
  // Wiring only: nothing here runs a statement or binds a port, so building it
  // before recovery changes nothing recovery sees, and recovery resolves its
  // keys through the same resolver the requests will.
  const identity = readIdentity(ROOT);
  const { app, resolveBusiness } = composeApi({
    identity,
    ...(media === undefined ? {} : { mediaReadBack: media.readBack }),
    database,
    admin,
    // Locally the owner's connection takes the sign-in role by name, as it takes the lookup's.
    signInLookup: admin,
    ...live,
    providerKey,
    keys,
    live: { topics, presence: createLivePresence() },
    ...(broker === undefined
      ? {}
      : { executeModelCall: broker.executor, answerConversation: broker.answerConversation }),
    ...(carried.kind === 'carried'
      ? { carrier: carried.carrier, ...carriedAnswers(environment, carried) }
      : {}),
    ...(adminKey === undefined ? {} : { providerAdminKey: adminKey }),
    ...(tracingUrl === undefined || tracingUrl === '' ? {} : { tracingUrl }),
    errorSink,
    ...(alerts === undefined ? {} : { alerts }),
    ...(hookConfig.kind === 'configured'
      ? {
          mailHook: {
            secret: hookConfig.secret,
            businesses: async () => await Promise.resolve(hookBusinesses),
          },
        }
      : {}),
    ...(passwords === undefined ? {} : { passwordSet: passwords.passwordSet }),
    ...enquiries,
  });
  console.log(`api: email hook ${hookConfig.kind === 'configured' ? 'mounted' : 'not mounted'}`);

  // Restart recovery (TRANSACTION-CONTRACT 84, 92), awaited before the port is
  // bound: a process start is the resume entry, and a failure is a failed
  // start rather than a server that serves beside an unfinished classification.
  const scope = parseRecoveryScope(environment[RECOVERY_SCOPE_SETTING]);
  if (!scope.ok) {
    console.error(`api: ${scope.problem}`);
    process.exit(1);
  }
  if (scope.keys.length === 0) {
    console.log('restart recovery: explicitly no deployment businesses');
  }
  const recovery = async () => await recoverDeployment(database, resolveBusiness, scope.keys);
  const recovered = await withRuntimeKeys(keys, recovery);
  if (!recovered.ok) {
    console.error(`api: ${recovered.problem}`);
    await Promise.allSettled([
      database.close(),
      admin.close(),
      topics.close(),
      media?.stop(),
      broker?.stop(),
      passwords?.stop(),
    ]);
    process.exit(1);
  }
  for (const business of recovered.businesses) console.log(describeRecovered(business));

  // AW-13: the trace export over the recovered businesses, as system work on
  // an interval; nothing on the wire reaches it. Started before the port is
  // bound, so a custody that cannot start stops the server first.
  const traced = recovered.businesses.map((business) => business.businessId);
  hookBusinesses = traced;
  const tracer =
    traceConfig.kind === 'on'
      ? await startTraceExporter(traceConfig, database, async () => await Promise.resolve(traced))
      : undefined;
  console.log(`api: trace export ${tracer === undefined ? 'off' : 'on'}`);
  // AW-07b: the mail worker over the same businesses, started the same way.
  const mail =
    mailConfig.kind === 'mock'
      ? await startMailDelivery(mailConfig, database, async () => await Promise.resolve(traced))
      : undefined;
  console.log(
    mail === undefined
      ? 'api: mail delivery off'
      : 'api: mail delivery mock (fake provider, made-up sender check and email choices)',
  );

  serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
    console.log(`api: listening on http://127.0.0.1:${info.port}`);
    console.log('api: reads mounted');
  });

  // T3b: the sweep, the reconciliation pass's lease-expiry phase, beside
  // start-time recovery and over the same businesses, as system work on an
  // interval once the port is bound (T3.md:28). Not an agent route: nothing
  // on the wire reaches it (RN-10).
  const sweeper = startSweeper(
    async () =>
      await withRuntimeKeys(keys, async () => {
        return await passDeployment(
          database,
          resolveBusiness,
          scope.keys,
          registerEffectLookup,
          broker?.reconcile,
        );
      }),
  );

  // R7: the conversation sweep (AW-03) over the same businesses, hourly, as
  // system work once the port is bound; each wrap-up names this commit.
  const conversations = withRuntimeKeys(keys, () =>
    startConversationSweeper(database, {
      businesses: async () => await Promise.resolve(traced),
      codeRevision: identity.commit,
    }),
  );

  // A1 (#1653): this long-running API process fires only with an explicit opt-in.
  const occurrences =
    environment['AUTOMATION_FIRING'] === 'on'
      ? withRuntimeKeys(keys, () =>
          startOccurrenceSweeper(database, {
            businesses: async () => await Promise.resolve(traced),
          }),
        )
      : undefined;
  console.log(`api process: automation firing ${occurrences === undefined ? 'off' : 'on'}`);

  // C58: what the act could not settle, the endings loop retries (`apps/endings`).

  const stop = (): void => {
    const stages = shutdownStages({
      topics: async () => await topics.close(),
      mail: mail?.stop,
      conversations: conversations.stop,
      occurrences: occurrences?.stop,
      sweeper: sweeper.stop,
      tracer: tracer?.stop,
      database: async () => await database.close(),
      admin: async () => await admin.close(),
      broker: async () => {
        await Promise.all([media?.stop(), broker?.stop(), passwords?.stop()]);
      },
    });
    void shutDown(...stages).then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

/** The error sink (ticket S0-2): none without a DSN; a bad setting stops the server. */
function alertsFrom(environment: Readonly<Record<string, string | undefined>>): Alerts | undefined {
  try {
    const sink = sinkFrom(environment);
    return sink && createAlerts({ ...sink, root: ROOT });
  } catch (error) {
    console.error(`api: ${(error as Error).message}`);
    process.exit(1);
  }
}

const RETRY =
  'The service could not complete the request. Retry; if it persists, check /api/health.';

// Only as the process's entry (`node apps/api/server.ts`). An import, a test's
// included, gets `composeApi` and the helpers above and starts nothing.
if (import.meta.main) await main();
