// SPDX-License-Identifier: AGPL-3.0-only
//
// C40 (ORCH77-C40B): a reset's new password set at the login provider under
// the catalogued `auth.update_user_password`, through custody, so the service
// key stays in custody's process. The broker's process sends the login's id
// and the password once and keeps neither.
//
// What comes back is read by the operation's answer schema to the user's id
// alone, and it must be the id asked for. The provider's 422 is `refused`: its
// no to the password itself, with nothing changed. Any other answer, one that
// names another user, carries the password however written, or is oversized,
// redirected, malformed or slow, is a `fault`: the password may or may not be
// set.

import {
  AUTH_UPDATE_USER_PASSWORD,
  PASSWORD_REFUSED_STATUS,
  readProviderTime,
  type AdapterRequest,
} from '../../core-connectors/src/index.ts';
import type { Broker } from './broker-types.ts';
import type { Admit } from './custody.ts';

export type LoginPasswordSet = 'set' | 'refused' | 'fault';

/** What a set password's answer told beyond its outcome: when the provider set it (#1042). */
export interface PasswordHeard {
  providerAt?: Date;
}

/** A set answer: its provider time, when it carries one, left in `heard`. */
export function setHeard(body: unknown, heard: PasswordHeard | undefined): 'set' {
  const providerAt = readProviderTime(body);
  if (heard !== undefined && providerAt !== undefined) heard.providerAt = providerAt;
  return 'set';
}

/**
 * Set the password of the login whose provider id is `id`: set, refused, or a fault. With
 * `admit`, custody sends only once it admits; not admitted is a fault with nothing sent.
 * A set answer's provider time, when it carries one, goes into `heard`.
 */
export async function setLoginPassword(
  broker: Broker,
  id: string,
  password: string,
  admit?: Admit,
  deadlineAt?: number,
  heard?: PasswordHeard,
): Promise<LoginPasswordSet> {
  const operation = broker.operations.get(AUTH_UPDATE_USER_PASSWORD.key);
  const route = broker.routes.find((entry) => entry.provider === operation?.provider);
  const adapter = operation === undefined ? undefined : broker.providers.get(operation.provider);
  if (operation === undefined || route === undefined || adapter === undefined) return 'fault';
  let built: AdapterRequest;
  try {
    built = adapter.build({ id, password });
  } catch {
    return 'fault';
  }
  const outcome = await broker.custody.dispatch(
    route.credentialRef,
    {
      destination: operation.destination,
      path: built.path,
      method: built.method,
      body: built.body,
      timeoutMs: operation.timeoutMs,
      maxResponseBytes: operation.maxResponseBytes,
    },
    undefined,
    admit,
    undefined,
    deadlineAt,
  );
  if (outcome.kind !== 'answered') return 'fault';
  const { outbound } = outcome;
  if (!outbound.ok) {
    return outbound.fault === 'status' && outbound.status === PASSWORD_REFUSED_STATUS
      ? 'refused'
      : 'fault';
  }
  let body: unknown;
  try {
    body = JSON.parse(outbound.body);
  } catch {
    return 'fault';
  }
  if (echoes(outbound.body, id, password)) return 'fault';
  return operation.answer(body)?.text === id ? setHeard(body, heard) : 'fault';
}

/** A JSON text's string literals, one by one. */
const STRING = /"(?:[^"\\]|\\.)*"/gu;

/**
 * Whether a JSON answer carries the password: a string
 * in it, key or value, read with its escapes, holds it, or the text does (a
 * number, say). A string that is the id asked for is ours and is left out,
 * whatever password it holds part of.
 */
function echoes(text: string, id: string, password: string): boolean {
  let held = false;
  const rest = text.replaceAll(STRING, (literal) => {
    const value = JSON.parse(literal) as string;
    if (value === id) return '""';
    held ||= value.includes(password);
    return literal;
  });
  return held || rest.includes(password);
}
