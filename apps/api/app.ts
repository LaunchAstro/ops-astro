// SPDX-License-Identifier: AGPL-3.0-only
//
// The HTTP boundary. Hono receives a command, derives the actor and the
// business from trusted authentication, and calls the domain operation that
// owns the rule (`docs/platform-construction.md`, Web API).
//
// It serves the read half of the surface as well as the commands, with the
// business taken from the path. Three things this file is careful not to be:
//
// It is not an authority. There is no permission check here and no record
// read: every refusal in a response came back from the operation, which is
// what "no authority check may live only in the transport layer" means.
//
// It is not a second surface shape. The routes are generated from
// `COMMAND_SURFACE`, so an operation cannot exist without an endpoint and an
// endpoint cannot exist without an operation. A declaration added by another
// part appears here with no edit to this file — which is the whole reason the
// loop reads the table rather than a list of its own.
//
// It is not a place a caller can reach the server's own facts. The actor, the
// business and the entry point are not fields in the request type, so a body
// carrying `actorId`, `businessId` or `entryPoint` is data with nowhere to go
// rather than a value something has to remember to ignore.
//
// **The business is named in the path and verified, never trusted** (N7). The
// prefix `/api/b/:businessKey` says which business the caller means; the
// server maps that key to an identifier and then login resolution decides
// whether this subject is a member of it. A key nobody is a member of and a
// key that does not exist refuse identically, for the same reason an unmapped
// subject and a missing login do: telling them apart tells an outsider which
// businesses exist.

import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { createAgentQuota, DEFAULT_AGENT_LIMITS, type AgentLimits } from './auth/agent-quota.ts';
import {
  NO_MEMBERSHIP_FIXES,
  NO_AGENT_FIXES,
  EXPIRED_FIXES,
  recordBodyRefusal,
} from '../../packages/core-records/src/index.ts';
import type {
  Database,
  SignInLookup,
  VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import {
  agentAnswer,
  isCommandRefusal,
  isReadName,
  atUnheldKey,
  refuseCommand,
  refuseNotFound,
  listStaffProfiles,
  saveOwnProfile,
  setOwnAvailability,
  viewerOf,
} from '../../packages/core-commands/src/index.ts';
import {
  readServiceHealth,
  withSaveOrder,
  type FactorProvider,
  type HealthSources,
  type LoginProvider,
} from '../../packages/core-commands/src/index.ts';
import {
  ACCOUNT_AVAILABILITY_PATH,
  ACCOUNT_PROFILE_PATH,
  ACCOUNT_PROFILES_PATH,
  COMMAND_SURFACE,
  DELEGATION_HEADER,
  PREFIX,
  SAVE_ORDER_HEADER,
  SESSION_PATH,
  pathOf,
} from '../../packages/core-wire/src/index.ts';
import type { CommandDeclaration } from '../../packages/core-wire/src/index.ts';
import type {
  executeCommand,
  executeAgentCommand,
  executeCredentialCommand,
  CommandRefusal,
  executeRead,
  admitReads,
} from '../../packages/core-commands/src/index.ts';
import type { Verifier } from './auth/supabase.ts';
import {
  asksForPieces,
  executorFor,
  replyTo,
  streamedReply,
  type AgentAnswerOptions,
} from './agent-answers.ts';
import { presentedBy } from './auth/agent-bearer.ts';
import type { SSEStreamingApi } from 'hono/streaming';
import { UNANSWERED, type LiveSignal, type LiveTopics, type Unanswered } from './live.ts';
import { markOf, presenceAskOf, type LivePresence, type SeatAsk } from './live-presence.ts';
import {
  BOARD,
  follow as followTopics,
  RECHECK_MS,
  seatFor,
  sharesOf,
  topicsOf,
  TOPICS,
  type LiveStream,
  type Seated,
} from './live-follow.ts';
import { followBoard } from './live-board.ts';
import { createGather, type Gather } from './gather.ts';
import { boardQuestions, mayJoinBoard, watching, type DoorWatching } from './live-watching.ts';
import { liveStream } from './live-stream.ts';
import { mountLiveRealtime, type LiveRealtimeOptions } from './live-realtime.ts';
import { recordsIn } from './records-in.ts';
import { settleAfterCommit } from './settle-after-commit.ts';
import type { AuthAdminClient } from './auth-admin-client.ts';
import { mountFactorRoutes, mountPublicLegal } from './account-routes.ts';
import { signalOf, type Outcome, type SecuritySignal } from './alerts/detect.ts';
import type { ErrorSinkLink } from './health/error-sink-link.ts';
import {
  bearerOf,
  sessionCookieOf,
  cookieMaxAge,
  cookieNameFor,
  namedCookieOf,
  carriesRenewable,
  renewableCookieNameFor,
  crossSiteSession,
  fromOwnPages,
  namedSession,
  sessionIdOf,
  staleSessions,
  unnamedSession,
  SESSION_COOKIE_OPTIONS,
} from './auth/session.ts';
import {
  CROSS_SITE,
  HANDED_OUT,
  MISMATCH,
  NO_CREDENTIAL,
  OBJECT,
  PRESENTED,
  readObject,
  refuse,
  REFUSAL,
  SIGN_IN,
  unavailable,
} from './answers.ts';
import { mountSignInRoutes } from './sign-in-routes.ts';
import { mountGiveBack } from './auth/renewal-give-back.ts';
import { mountRenewal } from './auth/renewal.ts';
import { lateRenewableTrade, renewableTrade, type RenewalOptions } from './auth/renewal-custody.ts';

/**
 * A read, run under the same tenancy wrapper and the same grant path:
 * `reads/execute.ts`'s signature, as `CommandExecutor` is the envelope's, so
 * the real executor is passed without a cast.
 *
 * The request names the read in `read` rather than in `command`, and
 * `packages/core-commands/src/reads/dispatch.ts` looks its catalogue row up by
 * that name. A read carries no `operation_id` and no `expected_revision`,
 * because there is nothing to replay and nothing to be stale against.
 */
export type ReadExecutor = typeof executeRead;

export interface ApiOptions extends AgentAnswerOptions {
  readonly database: Database;
  /**
   * Trusted authentication. It reads the request and returns the subject a
   * provider has verified, or nothing. It is the only way a caller's identity
   * enters the system, and it is passed in rather than chosen here so a
   * deployment cannot be talked into a second one.
   */
  readonly verify: Verifier;
  /**
   * The business key from the path to the server's own identifier, or nothing
   * if there is no such business. Injected for the same reason `verify` is:
   * the boundary must not be able to read the tenancy root itself.
   */
  readonly resolveBusiness: (businessKey: string) => Promise<string | undefined>;
  /**
   * The read half of the surface, `reads/execute.ts` in every deployment.
   * Required for the same reason `executeCommand` is: every declaration the
   * surface marks `kind: 'read'` is mounted, and each needs an executor.
   */
  readonly executeRead: ReadExecutor;
  /**
   * The person path's command envelope, `commands/envelope.ts` in every
   * deployment. Required, and never imported here, so the composition root
   * names every executor the boundary calls and there is no default a caller
   * can get without saying so.
   */
  readonly executeCommand: CommandExecutor;
  /**
   * The agent's own entry point.
   *
   * Injected like `verify` and `executeRead` rather than imported here,
   * because mounting it is a composition-root decision: a deployment that
   * serves no agents should not have the routes at all, and a boundary that
   * reached for the module itself would make that undecidable. Absent means
   * the agent prefix is not mounted and an agent's request finds no route,
   * which is the honest answer for a deployment that has not enabled it.
   */
  readonly executeAgentCommand?: AgentExecutor;
  /**
   * An agent credential's calls on the agent prefix (API-2),
   * `commands/credential-envelope.ts` in every deployment that mounts the
   * agent prefix. Absent, a credential answers as an unknown agent does.
   */
  readonly executeCredentialCommand?: typeof executeCredentialCommand;
  /**
   * The sign-in provider's second-factor calls (C59), `auth/factors.ts` in a
   * deployment. Absent means the three factor routes are not mounted, which is
   * the honest answer for a deployment whose provider has no second factor.
   * They are mounted on the person prefix only: a factor is a person's own,
   * and no agent holds `account:write`.
   */
  readonly factors?: FactorProvider;
  /** The renewal of a sign-in the page asked to renew; absent, none renews. */
  readonly renewal?: RenewalOptions;
  /**
   * The installation's service-health sources (C34): the watcher, the error
   * sink and, where switched on, tracing. Read for `operations.read` after its
   * grant check, outside the serving transaction.
   */
  readonly health?: HealthSources;
  /** The error sink's web address (C55), served by `operations.read`; absent is null. */
  readonly errorSink?: ErrorSinkLink;
  /**
   * The sign-in provider's calls for a login whose access has ended (C58),
   * `auth/logins.ts` in a deployment. `access.end` ends access locally either
   * way; with a provider, the owed provider steps are tried as soon as the act
   * commits. Absent, they stay owed for the server's retry.
   */
  readonly logins?: LoginProvider;
  readonly authAdmin?: AuthAdminClient;
  /**
   * Whether an ended login's subject is still live in another business, on the
   * owner's connection (`loginLiveElsewhere`, ORCH46 ruling A). Without it the
   * act's provider steps are left to the retry.
   */
  readonly sharedLogin?: (subject: string, businessId: string) => Promise<boolean>;
  readonly live?: LiveOptions;
  /**
   * #1999 PR 1: the sign-in login (`ops_astro_sign_in`, taken by name), the
   * owner's connection locally and `DATABASE_SIGN_IN_URL` hosted. Absent, the
   * three sign-in routes answer unavailable and nothing else changes.
   */
  readonly signInLookup?: SignInLookup;
  /** #1277: a hosted page's Realtime token; absent (no signing key), unmounted. */
  readonly liveRealtime?: LiveRealtimeOptions;
  /**
   * The security detections (ticket S0-2): each answer's outcome, as a signal
   * with no content. Absent in a deployment without an error sink.
   */
  readonly observe?: (signal: SecuritySignal) => void;
  /**
   * The agent credential on the agent route (API-2): the clock its expiry is
   * read against and its quota. Absent, the wall clock and the defaults.
   */
  readonly agentCredentials?: {
    readonly now?: () => Date;
    readonly limits?: AgentLimits;
  };
}

/** The live task channel (T2f); absent, unmounted. `recheckMs`: how often a quiet stream re-asks. */
export interface LiveOptions {
  readonly topics: LiveTopics;
  readonly recheckMs?: number;
  /** `reads/execute.ts`'s `admitReads`: the channel's checks, which serve and audit nothing. */
  readonly admit: ReadAdmitter;
  /** C2: who else is on each watched task; absent, the stream carries no presence. */
  readonly presence?: LivePresence;
  /** `reads/execute.ts`'s `viewerOf`, unless a test hands in its own. */
  readonly viewer?: typeof viewerOf;
}

/** The live channel's check: `admitReads`'s signature. */
export type ReadAdmitter = typeof admitReads;

/** The person path's executor: `commands/envelope.ts`'s signature. */
export type CommandExecutor = typeof executeCommand;

/**
 * The agent path's executor: `commands/agent-envelope.ts`'s signature. The
 * credential travels beside the request, not inside it, which is why it is an
 * argument rather than a body field.
 */
export type AgentExecutor = typeof executeAgentCommand;

/**
 * What one prefix does differently at the door: whose login table it records
 * a body refusal against, and what a key that resolves to no business answers.
 */
interface Entry {
  readonly owner: 'person_login' | 'agent_login';
  readonly unresolved: () => CommandRefusal;
}

// A key that names no business answers with the fixes the prefix's own login
// resolution gives a caller the business does not know, imported rather than
// copied, so the two cannot be told apart or drift apart.
// `tests/api/admission-enumeration.test.ts` compares the bytes.
const PERSON: Entry = {
  owner: 'person_login',
  unresolved: () => refuseCommand('AUTH_NO_MEMBERSHIP', [], NO_MEMBERSHIP_FIXES),
};
const AGENT: Entry = {
  owner: 'agent_login',
  unresolved: () => refuseCommand('AUTH_NO_AGENT_IDENTITY', [], NO_AGENT_FIXES),
};

interface Admitted {
  readonly presented: VerifiedSubject;
  /** The agent credential the bearer is, on the agent prefix only; `presented` then names its digest. */
  readonly credential?: string;
  readonly businessId: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * The door, the same on both prefixes.
 *
 * An expired bearer is the re-login answer before the key or the body is
 * looked at. A malformed body is refused the same way whether the key names a
 * business or not, and the attempt is recorded only in a business that
 * resolved. A key that names no business answers as the prefix's own login
 * resolution answers a stranger, and a credential as one not live at that key's
 * own door (`atUnheldKey`), so a held key and an unheld one answer the same bytes.
 */
async function admit(
  options: ApiOptions,
  context: Context,
  entry: Entry,
  readsBody = true,
  quota?: ReturnType<typeof createAgentQuota>,
): Promise<Admitted | Response> {
  // A session cookie from another site's page stops here, before the
  // verifier reads it (`auth/session.ts`).
  if (crossSiteSession(context.req)) return refuse(context, CROSS_SITE());
  // Lapsed and surplus other-tab cookies go with any answer (`staleSessions`).
  for (const name of staleSessions(context.req, Math.floor(Date.now() / 1000))) {
    deleteCookie(context, name, SESSION_COOKIE_OPTIONS);
  }
  const { presented, credential } = await presentedBy(options.verify, context.req, entry === AGENT);
  if (presented === 'unavailable') return unavailable(context);
  if (typeof presented === 'object') context.set(PRESENTED, presented);
  else clearNamedCookie(context, presented);
  if (presented === undefined || presented === 'absent') {
    // A tab that names no sign-in of its own reads nothing on the cookies of
    // others: not them, their business or their clients.
    if (unnamedSession(context.req)) return refuse(context, MISMATCH());
    // No credential at all (a crawler, a probe) tried no sign-in: the same
    // answer, and never counted as a failed one (security line 9).
    if (presented === 'absent') context.set(NO_CREDENTIAL, true);
    return refuse(context, refuseCommand('AUTH_UNKNOWN_LOGIN', [], [SIGN_IN]));
  }
  // An expired bearer is its own answer on both paths. It is the re-login
  // door, and a client shown `AUTH_UNKNOWN_LOGIN` for it cannot tell a
  // session that ended from a credential that was never good.
  if (presented === 'expired') {
    return refuse(context, refuseCommand('AUTH_SESSION_EXPIRED', [], EXPIRED_FIXES));
  }

  // The key comes from the path and is resolved by the server.
  const body = readsBody ? await readObject(context) : {};
  const key = context.req.param('businessKey') ?? '';
  const businessId = await options.resolveBusiness(key);
  if (body === undefined) {
    // An admission refusal: the resolved business, the verified subject (ruling 4).
    if (businessId !== undefined && credential === undefined) {
      await recordBodyRefusal(options.database, businessId, entry.owner, presented);
    }
    return refuse(context, refuseCommand('COMMAND_BODY_INVALID', [], [OBJECT]));
  }
  if (businessId === undefined) {
    return refuse(context, credential === undefined ? entry.unresolved() : atUnheldKey(key, quota));
  }
  return { presented, businessId, body, ...(credential === undefined ? {} : { credential }) };
}

/**
 * The page ends its session on `AUTH_SESSION_EXPIRED` and `AUTH_UNKNOWN_LOGIN`
 * alike, and only the API can clear an `HttpOnly` cookie: a refused cookie
 * left behind rides beside every later sign-in's until the headers are too
 * large to answer. So the named sign-in's cookie goes with the refusal.
 */
function clearNamedCookie(context: Context, presented: 'expired' | 'absent' | undefined): void {
  const session = namedSession(context.req);
  if (bearerOf(context.req) !== undefined || session === undefined) return;
  // A renewable cookie's token runs out every hour and is renewed from it.
  if (presented === 'expired' && namedCookieOf(context.req)?.renewable === true) return;
  deleteCookie(context, cookieNameFor(session), SESSION_COOKIE_OPTIONS);
  if (carriesRenewable(context.req, session)) {
    deleteCookie(context, renewableCookieNameFor(session), SESSION_COOKIE_OPTIONS);
  }
}

/**
 * SSE carries no read domain. Where the Realtime mint is mounted, a domain hands
 * the whole join to it through a bare 404; with no mint the stream closes each
 * domain alone (its page keeps its own floor) and serves the rest.
 */
function streamTopics(context: Context, asked: readonly string[], minted: boolean) {
  const named = topicsOf(asked);
  if (named === undefined) {
    return refuse(context, refuseCommand('FIELD_VALUE_INVALID', ['topic'], [TOPICS]));
  }
  return minted && named.domains.length > 0 ? context.body(null, 404) : named;
}

export function createApi(options: ApiOptions): Hono {
  const api = new Hono();
  const now = options.agentCredentials?.now ?? (() => new Date());
  const quota = createAgentQuota(
    options.agentCredentials?.limits ?? DEFAULT_AGENT_LIMITS,
    now,
    recordsIn,
  );

  // The routes beside the surface answer the detector as a surface route does,
  // so a failed sign-in or a cross-scope refusal on the session, live, account
  // or availability routes counts toward the same alerts; a request that tried
  // no credential counts nothing.
  for (const [path, command] of BESIDE_THE_SURFACE) {
    api.use(path, async (context, next) => {
      await next();
      observeAnswer(options, context, command);
    });
  }

  // The browser trades the provider's token for the session cookie here, and
  // gives it back at `/end`; both only from this application's own pages.
  api.post(SESSION_PATH, async (context) => {
    if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
    const token = bearerOf(context.req);
    const presented = token === undefined ? undefined : await options.verify(context.req);
    if (presented === 'unavailable') return unavailable(context);
    if (presented === 'expired') {
      // Past the 12 hours: only a session already renewing trades, by its idle rule.
      const late =
        token === undefined ? undefined : await lateRenewableTrade(context, options, token);
      return late ?? refuse(context, refuseCommand('AUTH_SESSION_EXPIRED', [], EXPIRED_FIXES));
    }
    // Only a verified subject is traded for a cookie: every other verdict is refused.
    if (token === undefined || typeof presented !== 'object' || presented === null) {
      if (token === undefined || presented === 'absent')
        (context as Context).set(NO_CREDENTIAL, true);
      return refuse(context, refuseCommand('AUTH_UNKNOWN_LOGIN', [], [SIGN_IN]));
    }
    (context as Context).set(PRESENTED, presented);
    // A trade that asks to renew gets a renewable cookie (`auth/renewal.ts`).
    const renewable = await renewableTrade(context, options, presented, token);
    if (renewable !== undefined) return renewable;
    // The cookie lives what is left of the 12-hour limit (C58); the verifier
    // has refused a token past it. Each sign-in its own cookie, named by the tab.
    const session = sessionIdOf(token);
    const signedInAt = presented.assurance?.signedInAt ?? null;
    const maxAge = cookieMaxAge(signedInAt, Math.floor(Date.now() / 1000));
    setCookie(context, cookieNameFor(session), token, { ...SESSION_COOKIE_OPTIONS, maxAge });
    return context.json({ ok: true, session }, 200);
  });
  api.post(`${SESSION_PATH}/end`, (context) => {
    if (!fromOwnPages(context.req)) return refuse(context, CROSS_SITE());
    // Only the named sign-in's cookie: a late answer cannot end any other.
    const session = namedSession(context.req);
    if (session !== undefined) {
      deleteCookie(context, cookieNameFor(session), SESSION_COOKIE_OPTIONS);
    }
    return context.json({ ok: true }, 200);
  });

  /** One route per surface declaration under `prefix`, each through the door. */
  function mountSurface(
    prefix: string,
    entry: Entry,
    run: (
      context: Context,
      declaration: CommandDeclaration,
      admitted: Admitted,
    ) => Promise<Response>,
  ): void {
    const routes = new Hono();
    for (const declaration of COMMAND_SURFACE) {
      routes.post(pathOf(declaration.name), async (context) => {
        const admitted = await admit(options, context, entry, true, quota);
        const response =
          admitted instanceof Response ? admitted : await run(context, declaration, admitted);
        observeAnswer(options, context, declaration.name);
        return response;
      });
    }
    api.route(prefix, routes);
  }

  mountSurface(`${PREFIX.person}:businessKey`, PERSON, async (context, declaration, admitted) => {
    const { presented, businessId, body } = admitted;
    // The command comes from the route, never from the body, so a caller
    // cannot post to one endpoint and have another operation run. Nothing
    // here reads the body: each envelope parses it once against the route's
    // own row, and a body that does not match is refused there.
    const { name } = declaration;
    if (isReadName(name)) {
      // An absent or mistyped operand is refused by the read itself, inside its audited
      // transaction (`reads/dispatch.ts`), not here. The name comes from the route here
      // too, so a caller cannot post to one read and have another one run.
      const read = await options.executeRead(options.database, businessId, presented, {
        ...body,
        read: name,
      });
      if (isCommandRefusal(read)) return refuse(context, read);
      context.set(HANDED_OUT, recordsIn(read));
      // C34: the operations view's service-health section, read only after
      // the grant check above let the caller in, and outside the serving
      // transaction, so a refused caller asks no source and no source call
      // holds a transaction open. Service health and the error sink are the
      // installation's: only the business that operates it is shown them, as
      // with its security alerts, and any other is shown neither and asks no source.
      if (name === 'operations.read') {
        if (!(await operatesInstallation(options.database, businessId))) {
          return context.json({ ...read, errorSink: null }, 200);
        }
        const serviceHealth = await readServiceHealth(options.health ?? {}, new Date());
        return context.json({ ...read, serviceHealth, errorSink: options.errorSink ?? null }, 200);
      }
      return context.json(read, 200);
    }

    const asked = { ...body, command: name };
    // A browser page's saves carry their order beside the body (`save-order.ts`, #716).
    const result = await withSaveOrder(context.req.header(SAVE_ORDER_HEADER), () =>
      options.executeCommand(options.database, businessId, presented, 'api', asked),
    );
    if (isCommandRefusal(result)) return refuse(context, result);
    // C58 and C59: the provider steps the act owes, tried as soon as it
    // commits, in transactions of their own after the act's
    // (`settle-after-commit.ts`); what fails stays owed for the retry.
    const settled = await settleAfterCommit(options, businessId, name, result);
    const token = bearerOf(context.req) ?? sessionCookieOf(context.req);
    if (asksForPieces(context, options, name)) {
      return streamedReply(context, options, businessId, presented, settled, token);
    }
    const reply = await replyTo(options, businessId, presented, settled, undefined, token);
    return context.json({ ...settled, ...(reply === null ? {} : { reply }) }, 200);
  });

  // The second entry point. Same surface table, same paths, a different
  // prefix and a different envelope: `/api/a/b/alpha/task/pickup` is the agent
  // asking, `/api/b/alpha/task/pickup` is a person asking, and neither can be
  // mistaken for the other by a proxy, a log reader or the server.
  const agentExecutor = options.executeAgentCommand;
  if (agentExecutor !== undefined) {
    mountSurface(`${PREFIX.agent}:businessKey`, AGENT, async (context, declaration, admitted) => {
      const { presented, businessId, body, credential } = admitted;
      if (credential !== undefined) {
        const run = options.executeCredentialCommand;
        if (run === undefined) return refuse(context, AGENT.unresolved());
        const call = { credential, now: now(), quota };
        const answer = await run(options.database, businessId, call, {
          ...body,
          command: declaration.name,
        });
        if (isCommandRefusal(answer)) return refuse(context, answer);
        // Shaped as the person prefix shapes it: a read flat, a command its handle.
        if (declaration.kind === 'read') context.set(HANDED_OUT, recordsIn(answer));
        return context.json({ ...answer }, 200);
      }
      // From the route, never from the body, exactly as on the person path: a
      // caller must not be able to post to one endpoint and have another
      // operation run. `operationId` is passed as the JSON carried it, absent
      // included: the envelope asks `typeof` itself and refuses anything that
      // is not a string, so the rule lives in one place.
      const execute = executorFor(declaration.name, options, agentExecutor);
      // The bearer goes on to `model.call` alone: a carried call's line is joined with it (#1703).
      // Every other executor takes the request last, as command parity reads it.
      const bearer: [] | [string | undefined] =
        execute === agentExecutor ? [] : [bearerOf(context.req)];
      const result = await execute(
        options.database,
        businessId,
        presented,
        context.req.header(DELEGATION_HEADER),
        { ...body, command: declaration.name },
        ...bearer,
      );
      if (isCommandRefusal(result)) return refuse(context, result);
      // An agent's read hands out records too (security line 9, download volume): its queue, a task.
      if (declaration.kind === 'read') context.set(HANDED_OUT, recordsIn(result.detail ?? {}));
      return context.json(agentAnswer(declaration.name, result), 200);
    });
  }

  // #1277: the Realtime token, through the same door, outside the surface as the streams are.
  if (options.liveRealtime !== undefined) {
    mountLiveRealtime(api, options.liveRealtime, {
      database: options.database,
      admit: async (context) => await admit(options, context, PERSON),
      refuse,
    });
  }

  // T2f: a GET beside the POST-only surface, through the same door; no surface
  // row, so its own isolation case (`tests/api/t2f-live-channel.test.ts`).
  const { live } = options;
  if (live !== undefined) {
    api.get(`${PREFIX.person}:businessKey/live/task/:recordId`, async (context) => {
      const admitted = await admit(options, context, PERSON, false);
      if (admitted instanceof Response) return admitted;
      const asks = watching(options, live, context, admitted.businessId);
      const [taskId] = await asks.atDoor([context.req.param('recordId')]);
      if (taskId === undefined) throw new Error('the door answered no topic');
      if (taskId === UNANSWERED) return unavailable(context);
      if (typeof taskId !== 'string') return refuse(context, taskId);
      // Batch 1's dedicated task stream: its frames carry no identifier (REVB1ENDFIXAPID).
      return liveStream(context, async (stream) => {
        await follow(
          stream,
          live,
          admitted.businessId,
          taskId,
          async () => await asks.again(taskId),
        );
      });
    });

    // C4: one stream per tab carries every topic its pages follow. Each topic
    // is asked about at join as T2f asks about its one task; one refused is
    // closed alone, all refused is the first refusal (`tests/api/c4-live-stream.test.ts`).
    // `board` is the board's stream (INB-1f) as one topic beside them, its every
    // frame labelled `board`; naming no topic at all is that stream on its own
    // (`tests/api/c4-notifications-live.test.ts`).
    api.get(`${PREFIX.person}:businessKey/live`, async (context) => {
      const admitted = await admit(options, context, PERSON, false);
      if (admitted instanceof Response) return admitted;
      const { businessId } = admitted;
      const asked = context.req.queries('topic');
      if (asked === undefined) return await boardStream(options, live, context, businessId);
      const named = streamTopics(context, asked, options.liveRealtime !== undefined);
      if (named instanceof Response) return named;
      const asks = watching(options, live, context, businessId);
      const tasks = named.watches;
      const answers =
        tasks.length === 0
          ? []
          : await asks.atDoor(
              tasks.map((each) => each.taskId),
              tasks,
            );
      const board = named.board ? await mayJoinBoard(options, context, businessId) : undefined;
      if (board === UNANSWERED || answers.includes(UNANSWERED)) return unavailable(context);
      const watched = tasks.filter((_, at) => typeof answers[at] === 'string');
      const joined = board === undefined || isCommandRefusal(board) ? undefined : board;
      const [first] = answers;
      const refused =
        first !== undefined && first !== UNANSWERED && typeof first !== 'string' ? first : board;
      // A domain closed on SSE is no refusal: the stream says so beside the rest.
      const none = watched.length === 0 && joined === undefined && named.domains.length === 0;
      if (none && refused !== undefined && isCommandRefusal(refused))
        return refuse(context, refused);
      return liveStream(context, async (stream) => {
        const refusedTasks = tasks.filter((each) => !watched.includes(each));
        for (const label of [...named.domains, ...refusedTasks.map((each) => each.label)]) {
          // eslint-disable-next-line no-await-in-loop -- written in the order named.
          await stream.writeSSE({ event: 'closed', data: label });
        }
        if (named.board && joined === undefined) {
          await stream.writeSSE({ event: 'closed', data: BOARD });
        }
        const shares = sharesOf(stream, [
          ...(watched.length > 0 ? [undefined] : []),
          ...(joined === undefined ? [] : [BOARD]),
        ]);
        const forTasks = watched.length > 0 ? shares.shift() : undefined;
        const forBoard = shares.shift();
        const seated = forTasks && (await seatOf(options, live, context, asks));
        await Promise.all([
          forTasks && followTopics(forTasks, live, watched, asks, seated),
          joined && forBoard && followBoardOn(forBoard, options, live, context, businessId, joined),
        ]);
      });
    });

    // C2: presence on the stream's seat. Both routes check their input before
    // anything is read, resolve the caller as a recheck does and ask about the
    // task again, and write nothing (`tests/api/c2-presence-live.test.ts`).
    const { presence } = live;
    if (presence !== undefined) {
      api.post(`${PREFIX.person}:businessKey/live/mark`, async (context) => {
        // The door first, then the body, as every other route reads it.
        const asked = async () => {
          const body = await readObject(context);
          return body === undefined
            ? refuseCommand('COMMAND_BODY_INVALID', [], [OBJECT])
            : markOf(body);
        };
        return await onSeat(options, live, context, asked, (mark, viewer, businessId) =>
          presence.mark(businessId, mark.taskId, mark.seat, viewer, mark.field)
            ? { marked: true }
            : undefined,
        );
      });
      api.get(`${PREFIX.person}:businessKey/live/presence`, async (context) => {
        const asked = () => presenceAskOf(context.req.queries());
        return await onSeat(options, live, context, asked, (ask, viewer, businessId) => {
          const seenBy = presence.seenBy(businessId, ask.taskId, ask.seat, viewer);
          return seenBy === undefined ? undefined : { seenBy };
        });
      });
    }
  }
  const factors = options.factors;
  if (factors !== undefined) {
    mountFactorRoutes(api, options, factors, {
      prefix: PREFIX.person,
      admit: async (context) => await admit(options, context, PERSON),
      refuse,
      unknownLogin: () => refuseCommand('AUTH_UNKNOWN_LOGIN', [], [SIGN_IN]),
    });
  }
  mountPublicLegal(api, options);
  // A renewable sign-in's next token, and its cookie given back (`auth/renewal.ts`).
  mountRenewal(api, options);
  mountGiveBack(api, options);
  // #1999 PR 1: the login's one business found after sign-in, and the installation's legal pages.
  mountSignInRoutes(api, options);

  for (const [path, act] of [
    [ACCOUNT_PROFILE_PATH, saveOwnProfile],
    [ACCOUNT_PROFILES_PATH, listStaffProfiles],
  ] as const) {
    api.post(`${PREFIX.person}:businessKey${path}`, async (context) => {
      const received = Date.now();
      const admitted = await admit(options, context, PERSON);
      if (admitted instanceof Response) return admitted;
      const { businessId, presented, body } = admitted;
      const result = await act(options.database, businessId, presented, body);
      if (isCommandRefusal(result)) return refuse(context, result);
      const connected = live?.topics.connectedPeople?.(
        businessId,
        'profiles' in result && result.activeForMs > 0
          ? { personId: result.personId, activeUntil: received + result.activeForMs }
          : undefined,
      );
      // No board streams reach this process (hosted): withhold presence, never Offline.
      const withStatus = <T extends { personId: string }>(profile: T) =>
        connected === undefined
          ? profile
          : { ...profile, presence: connected.get(profile.personId) ?? 'offline' };
      context.header('Cache-Control', 'private, no-store');
      if ('profile' in result) return context.json({ profile: withStatus(result.profile) }, 200);
      // A tab's 30-second presence refresh, not an export: it hands out no items to the volume detector.
      return context.json(
        { personId: result.personId, profiles: result.profiles.map(withStatus) },
        200,
      );
    });
  }

  // MP-7-10: the person's own availability, on the person prefix alone (their
  // own account; no agent holds it), audited with its row.
  api.post(`${PREFIX.person}:businessKey${ACCOUNT_AVAILABILITY_PATH}`, async (context) => {
    const admitted = await admit(options, context, PERSON);
    if (admitted instanceof Response) return admitted;
    const { database } = options;
    const result = await setOwnAvailability(
      database,
      admitted.businessId,
      admitted.presented,
      admitted.body,
      context.req.header(SAVE_ORDER_HEADER),
    );
    return isCommandRefusal(result) ? refuse(context, result) : context.json(result, 200);
  });

  return api;
}

/**
 * A presence route: the door, then its input (read only once the door has
 * passed), the caller's standing (nothing recorded), the task asked about again as the stream asks, then
 * `answer` for the caller's own person; undefined from it is no such seat.
 */
async function onSeat<A extends SeatAsk>(
  options: ApiOptions,
  live: LiveOptions,
  context: Context,
  ask: () => A | CommandRefusal | Promise<A | CommandRefusal>,
  answer: (asked: A, personId: string, businessId: string) => object | undefined,
): Promise<Response> {
  const admitted = await admit(options, context, PERSON, false);
  if (admitted instanceof Response) return admitted;
  const asked = await ask();
  if (isCommandRefusal(asked)) return refuse(context, asked);
  const { businessId, presented } = admitted;
  const viewer = await (live.viewer ?? viewerOf)(options.database, businessId, presented);
  if (isCommandRefusal(viewer)) return refuse(context, viewer);
  const task = { read: 'task.execution' as const, recordId: asked.taskId };
  const again = await live.admit(options.database, businessId, presented, [task], 'recheck');
  const [admission] = isCommandRefusal(again) ? [again] : again;
  if (admission === undefined || isCommandRefusal(admission)) {
    return refuse(context, admission ?? refuseNotFound());
  }
  // Only for the person the recheck admitted: a login remapped since never acts through another's seat.
  if (admission.personId !== viewer.personId) return refuse(context, refuseNotFound());
  const answered = answer(asked, viewer.personId, businessId);
  return answered === undefined ? refuse(context, refuseNotFound()) : context.json(answered);
}

/** Whether `businessId` operates the installation (`ops.installation.operator_business_id`). */
async function operatesInstallation(database: Database, businessId: string): Promise<boolean> {
  const [row] = await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query<{ operates: boolean }>(
        'select exists (select 1 from ops.installation where operator_business_id = $1) as operates',
        [businessId],
      ),
  );
  return row?.operates === true;
}

/** The stream's seat in the presence book, for a caller whose standing still resolves. */
async function seatOf(
  options: ApiOptions,
  live: LiveOptions,
  context: Context,
  asks: DoorWatching,
): Promise<Seated | undefined> {
  const { presence } = live;
  if (presence === undefined) return undefined;
  const seated = await seatFor(presence, async () => {
    const presented = await options.verify(context.req);
    if (presented === 'unavailable') return UNANSWERED;
    if (typeof presented !== 'object') return;
    const viewer = await (live.viewer ?? viewerOf)(options.database, asks.businessId, presented);
    return isCommandRefusal(viewer) ? undefined : viewer;
  });
  // The person the door admitted, or no seat: a login remapped since never sits in their place.
  return seated?.session.personId === asks.admitted() ? seated : undefined;
}

/**
 * INB-1f: the board's one stream per tab, through the same door. It digests
 * the reads of the person the join resolves, asked again on every run, and
 * hears that person's inbox topic (`live-board.ts`).
 */
async function boardStream(
  options: ApiOptions,
  live: LiveOptions,
  context: Context,
  businessId: string,
): Promise<Response> {
  const joined = await mayJoinBoard(options, context, businessId);
  if (joined === UNANSWERED) return unavailable(context);
  if (isCommandRefusal(joined)) return refuse(context, joined);
  return liveStream(context, async (stream) => {
    await followBoardOn(stream, options, live, context, businessId, joined);
  });
}

/** One per live channel: the board streams of one credential share a signal's run (`gather.ts`). */
const gathers = new WeakMap<LiveOptions, Gather>();
function gatherOf(live: LiveOptions): Gather {
  const known = gathers.get(live) ?? createGather();
  gathers.set(live, known);
  return known;
}

/** The board's questions on `stream` (the whole stream, or its `board` share), for the person the join resolved. */
async function followBoardOn(
  stream: LiveStream,
  options: ApiOptions,
  live: LiveOptions,
  context: Context,
  businessId: string,
  joined: { readonly personId: string },
): Promise<void> {
  await followBoard(
    stream,
    live.topics,
    { businessId, personId: joined.personId, recheckMs: live.recheckMs ?? RECHECK_MS },
    boardQuestions(options, context, businessId, gatherOf(live)),
  );
}

const noop = (): void => {};
const RANK = { check: 0, invalidate: 1, resync: 2 } as const;

/**
 * One open stream: `resync` once subscribed, then each signal once the caller
 * is asked again, and `closed` the first time the answer is no. Signals that
 * arrive while one is pending merge into it, the strongest kept. Stopping it
 * (the tab leaving, or the topics closing) lets go only once no question it
 * asked is in flight. A stream that ended before this ran (the tab left at the
 * door) is taken as ended: no abort listener added now is ever called.
 */
export async function follow(
  stream: SSEStreamingApi,
  live: { readonly topics: LiveTopics; readonly recheckMs?: number },
  businessId: string,
  taskId: string,
  may: () => Promise<string | CommandRefusal | Unanswered>,
): Promise<void> {
  const ended = new Promise<void>((resolve) => {
    if (stream.aborted) resolve();
    else stream.onAbort(resolve);
  });
  let pending: LiveSignal | 'check' | null = null;
  // What a delivery the provider could not answer still owes, for the next check.
  let owed: LiveSignal | 'check' | null = null;
  let chain = Promise.resolve();
  const send = async (): Promise<void> => {
    const signal = pending;
    pending = null;
    if (signal === null || stream.aborted) return;
    if (!(await deliver(stream, signal, await may()))) owed = signal;
  };
  const want = (signal: LiveSignal | 'check'): void => {
    if (pending === null) chain = chain.then(send).catch(() => stream.abort());
    const was = pending ?? owed;
    owed = null;
    pending = was === null || RANK[signal] > RANK[was] ? signal : was;
  };
  let finished = noop;
  const done = new Promise<void>((resolve) => {
    finished = resolve;
  });
  const stop = async (): Promise<void> => {
    stream.abort();
    await done;
  };
  const unsubscribe = live.topics.subscribe(businessId, taskId, want, stop);
  const timer = setInterval(() => want('check'), live.recheckMs ?? RECHECK_MS);
  try {
    // Topics closing stop a stream as it subscribes: nothing is written after.
    if (!stream.aborted) await stream.writeSSE({ event: 'resync', data: '' });
    await ended;
  } finally {
    clearInterval(timer);
    await chain;
    unsubscribe();
    finished();
  }
}

/**
 * One delivery, once the caller was asked: `closed` when refused, the signal
 * when allowed. False when the provider gave no answer, so it is still owed.
 */
async function deliver(
  stream: SSEStreamingApi,
  signal: LiveSignal | 'check',
  answer: string | CommandRefusal | Unanswered,
): Promise<boolean> {
  // The tab may have left while the caller was asked: nothing is written after.
  if (stream.aborted) return true;
  if (answer === UNANSWERED) return false;
  if (typeof answer !== 'string') {
    await stream.writeSSE({ event: 'closed', data: '' });
    stream.abort();
  } else if (signal !== 'check') await stream.writeSSE({ event: signal, data: '' });
  return true;
}

/** The person prefix's routes beside the surface, each with the name the detector reads it by. */
const BESIDE_THE_SURFACE = [
  // The trade, its end and the sign-in steps (#1999); Hono's `/*` takes the path itself too.
  [`${SESSION_PATH}/*`, 'session'],
  // Hono's `/live/*` takes `/live` itself too.
  [`${PREFIX.person}:businessKey/live/*`, 'live'],
  [`${PREFIX.person}:businessKey/account/*`, 'account'],
] as const;

/**
 * One answer to the detector: its security signal, unless the request tried no
 * credential, and (security line 9, download volume) the records it handed out.
 */
function observeAnswer(options: ApiOptions, context: Context, command: string): void {
  const outcome = outcomeOf(context, command);
  const tried = context.get(NO_CREDENTIAL) !== true;
  const signal = options.observe && tried && signalOf(outcome);
  if (signal) options.observe?.(signal);
  const { business, person: who, items } = outcome;
  if (items > 0) options.observe?.({ kind: 'export', business, who, items });
}

/** The answer's outcome, as the detector reads it: no content, only scopes and a code. */
function outcomeOf(context: Context, command: string): Outcome {
  const presented = context.get(PRESENTED) as VerifiedSubject | undefined;
  return {
    business: context.req.param('businessKey') ?? '',
    person: presented === undefined ? '' : `${presented.provider}\u0000${presented.subject}`,
    refusal: context.get(REFUSAL) as string | undefined,
    items: (context.get(HANDED_OUT) as number | undefined) ?? 0,
    command,
  };
}
