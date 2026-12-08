// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in page over the real API (#1999 PR 3): PR 1's sign-in world
// (`tests/api/sign-in-world.ts`: the real routes, the real verifier over signed
// test tokens, the sign-in role on the owner connection, a stand-in provider
// for factor and sign-out), a password grant that signs a session-bearing
// token as GoTrue issues one, and a browser that keeps cookies as a browser
// does: by `Path`, by name, deleted by `Max-Age=0`, applied in the order the
// answers reach the page. A case can hold any request before it is sent, or
// its answer before the page sees it; a hold delays, it never answers.

import { randomUUID } from 'node:crypto';
import { act, type ReactElement } from 'react';
import { expect } from 'vitest';
import { SignIn } from '../../apps/web/src/screens/SignIn.tsx';
import type { Interruption, Session } from '../../apps/web/src/session/token.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { api, tokenFor } from '../api/sign-in-world.ts';

export const GOTRUE = 'http://identity.invalid';
const atProvider = (url: string): boolean => URL.canParse(url) && new URL(url).origin === GOTRUE;
const nothing = (): void => {};

/** `ms` of the clock, for a page left to settle. */
export const pause = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};
const WRONG = { error: 'invalid_grant', error_description: 'Invalid login credentials' };

/** A made-up person the stand-in password grant knows. */
export interface Person {
  readonly email: string;
  readonly password: string;
  readonly subject: string;
}

/** One password grant the stand-in made: the provider session it began and its token. */
export interface Grant {
  readonly email: string;
  readonly sessionId: string;
  readonly token: string;
}

/** A request the page sent, as the API or provider saw it. */
export interface Sent {
  readonly path: string;
  readonly authorization: string | null;
  readonly session: string | null;
  readonly cookies: readonly string[];
  readonly keepalive: boolean;
}

interface Hold {
  readonly matches: (path: string) => boolean;
  readonly at: 'request' | 'answer';
  readonly reached: Promise<void>;
  arrive: () => void;
  readonly released: Promise<void>;
  release: () => void;
  used: boolean;
}

export interface Browser {
  readonly fetch: typeof globalThis.fetch;
  /** Cookie name to value, as the browser holds them now. */
  readonly jar: Map<string, { readonly value: string; readonly path: string }>;
  readonly sent: Sent[];
  /** What the API answered, in the order the page received it. */
  readonly answered: { readonly path: string; readonly status: number; readonly text: string }[];
  readonly grants: Grant[];
  /** Hold the next request matching `matches` before it is sent, or its answer before the page. */
  readonly hold: (
    matches: (path: string) => boolean,
    at: 'request' | 'answer',
  ) => { readonly reached: Promise<void>; readonly release: () => void };
  /** The next request matching `matches` is lost on the way, as a dropped connection is: it never reaches the API. */
  readonly drop: (matches: (path: string) => boolean) => void;
  /**
   * The next request matching `matches` goes to `answer` instead of the
   * world's API: another real composition (one with no sign-in login answers
   * 503 as a deployed API without it does), or, where a case says so, a
   * stand-in for one answer the real API cannot be made to give on cue.
   */
  readonly instead: (
    matches: (path: string) => boolean,
    answer: (request: Request) => Promise<Response>,
  ) => void;
  /** What the password grant says to a refused password, when not GoTrue's usual words. */
  refusedWith: Record<string, unknown>;
  /** The password grant's status for a refusal. */
  refusedStatus: number;
}

/** A person the provider knows, with an address and password of their own. */
export function person(subject: string = `page-${randomUUID()}`): Person {
  return { email: `${subject}@example.test`, password: `pw-${subject}`, subject };
}

// eslint-disable-next-line max-lines-per-function -- one browser's jar, holds and log, shared by its fetch and its hooks
export function browser(people: readonly Person[]): Browser {
  const jar = new Map<string, { readonly value: string; readonly path: string }>();
  const sent: Sent[] = [];
  const grants: Grant[] = [];
  const holds: Hold[] = [];
  const answered: Browser['answered'] = [];
  const drops: ((path: string) => boolean)[] = [];
  const insteads: {
    matches: (path: string) => boolean;
    answer: (request: Request) => Promise<Response>;
  }[] = [];
  const self: Browser = {
    jar,
    sent,
    answered,
    grants,
    refusedWith: WRONG,
    refusedStatus: 400,
    fetch: async (input, init) => {
      const url = String(input);
      const path = atProvider(url) ? url.slice(GOTRUE.length) : url;
      const headers = new Headers(init?.headers);
      const omit = init?.credentials === 'omit';
      const cookies = omit
        ? []
        : [...jar].filter(([, held]) => path.startsWith(held.path)).map(([name]) => name);
      sent.push({
        path,
        authorization: headers.get('authorization'),
        session: headers.get('x-ops-astro-session'),
        cookies,
        keepalive: init?.keepalive === true,
      });
      const held = (at: Hold['at']) => {
        const hold = holds.find((one) => !one.used && one.at === at && one.matches(path));
        if (hold === undefined) return Promise.resolve();
        hold.used = true;
        hold.arrive();
        return hold.released;
      };
      await held('request');
      const lost = drops.findIndex((matches) => matches(path));
      if (lost !== -1) {
        drops.splice(lost, 1);
        throw new TypeError('Failed to fetch');
      }
      const other = insteads.findIndex((one) => one.matches(path));
      const by = other === -1 ? api.fetch : (insteads.splice(other, 1)[0]?.answer ?? api.fetch);
      const response = atProvider(url)
        ? await grant(self, people, init)
        : await toApi(path, init, headers, cookies, jar, by);
      await held('answer');
      if (atProvider(url)) return response;
      keep(jar, response);
      answered.push({ path, status: response.status, text: await response.clone().text() });
      return response;
    },
    instead: (matches, answer) => {
      insteads.push({ matches, answer });
    },
    drop: (matches) => {
      drops.push(matches);
    },
    hold: (matches, at) => {
      let arrive = nothing;
      let release = nothing;
      const reached = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const hold: Hold = { matches, at, reached, arrive, released, release, used: false };
      holds.push(hold);
      return { reached, release: () => hold.release() };
    },
  };
  return self;
}

async function grant(
  self: Browser,
  people: readonly Person[],
  init: RequestInit | undefined,
): Promise<Response> {
  const asked = JSON.parse(String(init?.body)) as { email: string; password: string };
  const known = people.find((one) => one.email === asked.email);
  if (known?.password !== asked.password) {
    return Response.json(self.refusedWith, { status: self.refusedStatus });
  }
  const sessionId = randomUUID();
  const token = await tokenFor(known.subject, sessionId);
  self.grants.push({ email: known.email, sessionId, token });
  return Response.json({ access_token: token, expires_in: 600, refresh_token: 'never-read' });
}

async function toApi(
  path: string,
  init: RequestInit | undefined,
  headers: Headers,
  cookies: readonly string[],
  jar: Browser['jar'],
  by: (request: Request) => Promise<Response> | Response,
): Promise<Response> {
  headers.set('cookie', cookies.map((name) => `${name}=${jar.get(name)?.value ?? ''}`).join('; '));
  const { keepalive: _keepalive, signal: _signal, credentials: _credentials, ...rest } = init ?? {};
  return await by(new Request(`http://api.test${path}`, { ...rest, headers }));
}

/** The answer's cookies, as a browser keeps them: by name and path; `Max-Age=0` deletes. */
function keep(jar: Browser['jar'], response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair = '', ...attributes] = line.split(';').map((part) => part.trim());
    const [name = '', ...value] = pair.split('=');
    const path = attributes.find((one) => /^path=/iu.test(one))?.slice('path='.length) ?? '/';
    const gone = value.join('=') === '' || attributes.some((one) => /^max-age=0$/iu.test(one));
    if (gone) jar.delete(name);
    else jar.set(name, { value: value.join('='), path });
  }
}

export interface Page {
  readonly view: Mounted;
  readonly landed: Session[];
}

export async function openPage(using: Browser, ended: Interruption | null = null): Promise<Page> {
  const landed: Session[] = [];
  const element: ReactElement = (
    <SignIn
      gotrueUrl={GOTRUE}
      apiOrigin=""
      fetch={using.fetch}
      ended={ended}
      build={null}
      onSignedIn={(session) => landed.push(session)}
    />
  );
  return { view: await mount(element), landed };
}

/**
 * An element by id within one page. jsdom answers `#id` from the document's
 * first element with that id, so with two pages open (two tabs, or one case's
 * pages side by side) the second page's `#signin-email` reads as absent; the
 * attribute form looks inside the page itself.
 */
export const byId = (id: string): string => `[id="${id}"]`;

/** Type the credentials and press Sign in, as a person does. */
export async function signInAs(page: Page, who: Pick<Person, 'email' | 'password'>): Promise<void> {
  await page.view.type(byId('signin-email'), who.email);
  await page.view.type(byId('signin-password'), who.password);
  await page.view.click('form.signin__form button[type="submit"]');
  await settle();
}

/** The words under the password, or none. */
export const said = (page: Page): string | null =>
  page.view.find(byId('signin-password-error'))?.textContent ?? null;

/** Which step the page shows, read from what it draws. */
export function stepShown(page: Page): 'code' | 'credentials' | 'busy' {
  if (page.view.find('[data-sign-in="code"]') !== null) return 'code';
  const button = page.view.find('form.signin__form button[type="submit"]');
  return button?.textContent === 'Sign in' ? 'credentials' : 'busy';
}

/** Every path the page sent, in order. */
export const paths = (using: Browser): readonly string[] => using.sent.map((one) => one.path);

/** The ways a person leaves a sign-in half done: Cancel, the page unmounted, the tab hidden away. */
export type Departure = 'cancel' | 'unmount' | 'pagehide';
export const DEPARTURES: readonly Departure[] = ['cancel', 'unmount', 'pagehide'];

export async function depart(page: Page, how: Departure): Promise<void> {
  if (how === 'cancel') await page.view.click('[data-sign-in="cancel"]');
  else if (how === 'unmount') await page.view.unmount();
  else {
    await act(async () => {
      globalThis.dispatchEvent(new Event('pagehide'));
      await Promise.resolve();
    });
  }
  await settle();
}

/** Wait until `check` holds, settling the page between looks. */
export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    // eslint-disable-next-line no-await-in-loop -- one look at a time, the page settling between
    if (await check()) return;
    // eslint-disable-next-line no-await-in-loop -- as above
    await settle();
    // eslint-disable-next-line no-await-in-loop -- as above
    await pause(10);
  }
  expect.fail(`never: ${what}`);
}
