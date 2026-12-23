// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the gate before the first real client data and the first client invite.
//
// One fail-closed readiness check, read inside the refused command's own
// transaction by every command the catalogue classes `client-data` or
// `invitation` (from its effect metadata, never its name). A real-data
// installation refuses them while any of the eight items, the two closing
// lines or item 3's procedure line is open. A made-up installation refuses
// them too, unless it carries the test mark only the database's owner can set
// (`TEST_ONLY`, #319): every installation is provisioned made-up, so the mode
// alone never says that a database is not production.
//
// The mode and the items live in `ops`, which the application's role reads through `public.first_client_readiness()` and
// writes only through the gate's own commands (`gate-write.ts`, migration
// 0059); the readiness value itself is derived, never written. The stop and
// removal controls (`STOP_CONTROLS`) are the one exception to the class: a shut
// gate never keeps a person from stopping work or erasing data.

import { TEST_ONLY, type TenantQuery } from '../../../core-records/src/index.ts';
import { COMMAND_EFFECTS, classOf, type CommandName } from '../../../core-wire/src/index.ts';
import type { DataEffects } from '../../../core-wire/src/index.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

/**
 * The eight gate items, the two closing lines left of 0060's three and item 3's
 * privacy-request procedure line (0071), as `ops.gate_items` names them. A
 * closing line carries the owner's one line; the procedure line, its link alone.
 * The privacy opt-in line is gone (#2713, 20261208190000): the owner is not
 * required to opt in, so the gate does not ask for it.
 */
export const GATE_ITEMS = [
  'tested-backups',
  'second-factor',
  'legal-basics',
  'privacy-act-statement',
  'overseas-register',
  'breach-runbook',
  'security-pass',
  'phone-alerts',
  'cloudflare-rolled',
  'training-line',
  'privacy-procedure',
] as const;

export type GateItem = (typeof GATE_ITEMS)[number];

/** The installation as `public.first_client_readiness()` reads it, and its test mark. */
export interface Readiness {
  readonly mode: string;
  readonly open_items: readonly string[];
  readonly test_only: boolean;
}

/**
 * The commands that only stop work, withdraw authority or erase data. They
 * write client rows, so the catalogue classes them `client-data`, but they
 * bring no client data in, and a gate shut after go-live must not keep anyone
 * from cancelling a run, revoking an agent's delegation or mandate, writing off
 * a spend or trashing and purging a task.
 */
export const STOP_CONTROLS: ReadonlySet<CommandName> = new Set<CommandName>([
  'task.cancel',
  'delegation.revoke',
  'mandate.revoke',
  'run.end_at_budget_stop',
  'budget.write_off',
  'task.trash',
  'task.purge',
  // #2123: stopping an upload, and removing what a failed completion left, never waits on the gate.
  'media.upload_abandon',
  // Ending a client's login withdraws access and brings nothing in.
  'client_login.revoke',
]);

const GATE_FIXES: readonly string[] = [
  'This installation holds real client data, so client records and client invitations wait until every item on the first-client gate is done.',
  'Ask the owner to record the open items named here, each with its evidence link, then try again.',
];

const NOT_REAL_FIXES: readonly string[] = [
  'This installation is not switched to real data yet, so client records and client invitations wait.',
  'Ask the owner to record every open item on the first-client gate, each with its evidence link, then switch the installation to real.',
];

/**
 * What shuts a command with these effects: the open items, or none. A
 * made-up-safe command is never shut. A made-up installation is shut without
 * the test mark, named `installation` once no item is open and only the switch
 * to real is left. Anything but a known mode shuts every gated command, named
 * `installation` too: the check fails closed.
 */
export function gateDecision(effects: DataEffects, readiness: Readiness | null): string[] {
  if (classOf(effects) === 'made-up-safe') return [];
  if (readiness?.mode === 'real') return [...readiness.open_items];
  if (readiness?.mode !== 'made-up') return ['installation'];
  if (readiness.test_only) return [];
  return readiness.open_items.length > 0 ? [...readiness.open_items] : ['installation'];
}

/** The refusal for this command on this installation, read inside its transaction, or none. */
export async function firstClientGate(
  tx: TenantQuery,
  name: CommandName,
  operands?: Readonly<Record<string, unknown>>,
): Promise<CommandRefusal | undefined> {
  if (STOP_CONTROLS.has(name)) return undefined;
  if (name === 'client.set_ai_permission' && operands?.['enabled'] === false) return undefined;
  return await effectsGate(tx, COMMAND_EFFECTS[name]);
}

/** The same refusal for an act that is no command, judged on the effects it has. */
export async function effectsGate(
  tx: TenantQuery,
  effects: DataEffects,
): Promise<CommandRefusal | undefined> {
  if (classOf(effects) === 'made-up-safe') return undefined;
  // A database from before 0058 has neither the function nor the table, and
  // 0058 provisions it made-up. Either one alone is not that: the call below
  // then fails, and the command with it.
  const [schema] = await tx.query<{ readonly before_gate: boolean }>(
    `select to_regprocedure('public.first_client_readiness()') is null
        and to_regclass('ops.installation') is null as before_gate`,
  );
  if (schema?.before_gate === true) return undefined;
  const [readiness] = await tx.query<Readiness>(
    `select mode, open_items, ${TEST_ONLY} as test_only from public.first_client_readiness()`,
  );
  const open = gateDecision(effects, readiness ?? null);
  if (open.length === 0) return undefined;
  const fixes = readiness?.mode === 'made-up' ? NOT_REAL_FIXES : GATE_FIXES;
  return refuseCommand('GATE_SHUT', open, fixes);
}
