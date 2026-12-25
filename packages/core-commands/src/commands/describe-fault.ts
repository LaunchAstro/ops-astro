// SPDX-License-Identifier: AGPL-3.0-only
//
// The words both entries' failed-attempt fallbacks log about a fault.

/**
 * What a log may say about a fault: the driver's code and constraint, or the
 * error's class. Never the message, which can quote what a caller sent.
 */
export function describeFault(cause: unknown): string {
  const fault: Readonly<Record<string, unknown>> =
    typeof cause === 'object' && cause !== null ? (cause as Record<string, unknown>) : {};
  const code =
    bounded(fault['code'], FAULT_CODE) ?? bounded(fault['name'], IDENTIFIER) ?? 'unknown';
  const constraint = bounded(fault['constraint_name'], IDENTIFIER);
  return constraint === undefined ? code : `${code} on ${constraint}`;
}

function bounded(value: unknown, shape: RegExp): string | undefined {
  return typeof value === 'string' && shape.test(value) ? value : undefined;
}

// A SQLSTATE (`22P02`) or a runtime's code (`ECONNREFUSED`); an identifier or class name.
const FAULT_CODE = /^[0-9A-Z_]{1,40}$/u;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u;
