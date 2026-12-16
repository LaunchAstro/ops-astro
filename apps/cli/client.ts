// SPDX-License-Identifier: AGPL-3.0-only
//
// The ordinary command line: a client of the same authenticated interface the
// application uses, holding no privileged path (specification 17).
//
// It is not a second implementation of the operations — it posts to the API and
// returns what comes back, which is the half of `no_transport_only_authority`
// this file owns: there is no check to remove from it, because there is none in
// it. It is not a shorter list than the API's: every domain operation is here,
// `task.decide` included, because what a delegated agent lacks is the authority
// and not the command (17.1), and the refusal comes from the grant check inside
// the serving transaction. And it is not the operator tool, which is a separate
// binary because install, backup, restore and recovery are host control (17.3).
//
// **On "delegated actor" (#46).** A delegation is minted by `task.pickup` and
// travels as its own credential in the `x-agent-delegation` header, beside the
// agent's own login bearer, on the agent prefix `/api/a/b/:businessKey`
// (`apps/api/app.ts`). This client carries both as it was handed them: it
// chooses the prefix the caller asked for and sends the headers, and the
// server decides whether the login is an agent's, whether the delegation is
// live and whether it reaches the operation. Nothing here mints, signs or
// inspects either credential.
//
// `main.ts` beside this file is the runnable entry (`pnpm cli`); this module
// stays importable so a test can drive it with an injected transport.

import {
  COMMAND_SURFACE,
  DELEGATION_HEADER,
  PREFIX,
  pathOf,
} from '../../packages/core-wire/src/index.ts';
import type { CommandName, CommandRefusal } from '../../packages/core-wire/src/index.ts';

/**
 * How a caller reaches the API. Injected so a test drives the real Hono app.
 *
 * `delegation` is the agent's delegation credential, sent as its own header
 * when present. The person path never passes one.
 */
export type Transport = (
  path: string,
  body: string,
  credential: string,
  delegation?: string,
) => Promise<Response>;

/**
 * The API address as a failure line may show it: scheme and host. Its user
 * part, path and query can carry a secret, so they never print. An address
 * that does not parse is not shown at all, nor is one with an `@` anywhere: a
 * `/` or `\` inside a user part ends the parsed host early, so the start of
 * the secret would print as the host.
 */
export function shownAddress(api: string): string {
  const url = URL.parse(api);
  return url === null || api.includes('@')
    ? 'the configured API address'
    : `${url.protocol}//${url.host}`;
}

/**
 * The transport over HTTP to the API at `api`: the bearer as a bearer, the
 * delegation in its own header when there is one. The command line and the
 * worker both post through this one (T2b, RN-04), so there is one client.
 * A redirect is never followed: fetch would resend the delegation header to
 * whatever origin it names (#780). It comes back as a non-success answer.
 */
export function httpTransport(api: string): Transport {
  return async (path, sent, bearer, held) =>
    await fetch(`${api}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bearer}`,
        ...(held === undefined ? {} : { [DELEGATION_HEADER]: held }),
      },
      body: sent,
    }).then(statusOnlyRedirect);
}

/**
 * A redirect answer with its status only. A redirect page or message names
 * its destination, which can repeat the request path and so a secret in the
 * configured address; the command line would print it.
 */
export async function statusOnlyRedirect(response: Response): Promise<Response> {
  if (response.status < 300 || response.status >= 400) return response;
  await response.body?.cancel();
  return new Response(null, { status: response.status });
}

/**
 * Fetch that never follows a redirect: a followed 307 resends the password
 * (#780). The redirect answers by its status alone. The command line's
 * `login`, `logout`'s sign-out at the server (`sign-out-at-server.ts`) and the
 * worker's sign-in (`apps/worker/sign-in.ts`) use it.
 */
export const unredirected: typeof globalThis.fetch = async (input, init) =>
  await statusOnlyRedirect(await globalThis.fetch(input, { ...init, redirect: 'manual' }));

/**
 * `inner`, remembering the status of the last answer it passed on. The command
 * line's `login` names a refused sign-in by that status alone, never by the
 * service's words, which can echo what was sent.
 */
export function statusWatched(inner: typeof globalThis.fetch): {
  readonly send: typeof globalThis.fetch;
  readonly status: () => number | undefined;
} {
  let last: number | undefined;
  return {
    send: async (input, init) => {
      const answer = await inner(input, init);
      last = answer.status;
      return answer;
    },
    status: () => last,
  };
}

export interface CliOptions {
  readonly transport: Transport;
  /**
   * Which business the caller is acting in, as the path prefix spells it.
   *
   * It is the same named-and-verified business the browser client sends: the
   * key says what the caller means and the server decides whether they are a
   * member of it. A command line that could pick a business the server did not
   * check would be exactly the privileged path specification 17 says this tool
   * does not have.
   */
  readonly businessKey: string;
  /**
   * What the client presents. An agent presents its own agent login, never the
   * person's (specification 17.2); this client does not know which it holds and
   * must not, because a client that can tell is a client that can choose.
   */
  readonly credential: string;
  /**
   * Which entry point to call. `person` (the default) posts to
   * `/api/b/:businessKey`; `agent` posts to `/api/a/b/:businessKey`, where the
   * server checks that the login is an agent's. Choosing the prefix is not
   * choosing an actor: a person's login on the agent prefix is refused there.
   */
  readonly entry?: 'person' | 'agent';
  /** The delegation credential a pickup returned, sent on the agent prefix only. */
  readonly delegation?: string;
}

export interface CliAnswer {
  readonly status: number;
  /** The parsed JSON body, or `undefined` when the body was not JSON. */
  readonly body: unknown;
  /** The body as it came, for an answer that was not JSON. */
  readonly text?: string;
}

/**
 * The verbs this client accepts, built from the declared surface.
 *
 * Built rather than written out: a hand-kept verb list is drift, and it would
 * put the drift in the place least likely to be read.
 * `tests/acceptance/surface-inventory.test.ts` asks this client, not
 * `COMMAND_SURFACE`, whether each declaration is reachable.
 */
const VERBS: ReadonlySet<string> = new Set(COMMAND_SURFACE.map((command) => command.name));

/** Does the command line take this verb? The real answer, asked the real way. */
export function accepts(verb: string): boolean {
  return VERBS.has(verb);
}

/**
 * Is this verb a write? The registry's `kind` says, and only a write carries an
 * operation identity: a read has nothing to replay.
 */
export function isWrite(verb: string): boolean {
  return COMMAND_SURFACE.some((command) => command.name === verb && command.kind === 'write');
}

/**
 * Did the API refuse? A refusal is a body flagged `refused: true` with a code,
 * as `apps/api/app.ts` writes it and the web client reads it. A non-2xx without
 * the flag is the server failing, not an authority decision.
 */
export function isRefusal(answer: CliAnswer): boolean {
  // The server's own refusal type, loosened to what an answer may be missing:
  // the body crossed a network, so each field is checked, not assumed.
  const body = answer.body as Partial<CommandRefusal> | null | undefined;
  return body?.refused === true && typeof body.code === 'string';
}

/**
 * The one answer this file gives on its own, and it is not an authority check:
 * it is "no such command", which the API would answer with a 404 and no
 * operation would ever see. A caller can tell the two apart.
 */
export function unknownVerb(verb: string): CliAnswer {
  const body = { code: 'COMMAND_UNKNOWN', names: [verb], fixes: [USAGE] };
  return { status: 404, body, text: JSON.stringify(body) };
}

export type Run = (verb: string, payload: Readonly<Record<string, unknown>>) => Promise<CliAnswer>;

export function createCli(options: CliOptions): { readonly run: Run } {
  return {
    run: async (verb, payload) => {
      if (!accepts(verb)) return unknownVerb(verb);
      const entry = options.entry ?? 'person';
      const path = `${PREFIX[entry]}${options.businessKey}${pathOf(verb as CommandName)}`;
      const body = JSON.stringify(payload);
      const response =
        entry === 'agent' && options.delegation !== undefined && options.delegation !== ''
          ? await options.transport(path, body, options.credential, options.delegation)
          : await options.transport(path, body, options.credential);
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      return { status: response.status, body: parsed, text };
    },
  };
}

const USAGE = 'Run with no arguments to list the operations this command line offers.';

/** What `--help` prints. The same set, in the same order, from the same table. */
export function usage(): readonly string[] {
  return COMMAND_SURFACE.map((command) => command.name);
}
