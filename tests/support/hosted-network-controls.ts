// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from 'vitest';

type Proof = () => void | Promise<void>;
interface NetworkProofs {
  login: Proof;
  switchRole: Proof;
  schema: Proof;
  broadcast: Proof;
  rpc: Proof;
}

// Every control changes the actual provider fixture, challenges the SAME
// refusal assertion, restores in finally, then reruns the passing assertion.
// Each hosted() case owns its database and services; no caller database is used.
export async function proveInverseControls(
  asPlatform: (sql: string) => void,
  schemas: (value: string) => Promise<void>,
  proofs: NetworkProofs,
): Promise<void> {
  await proveRoleControls(asPlatform, proofs);
  await proveServiceControls(asPlatform, schemas, proofs);
  await proveRpcControl(asPlatform, schemas, proofs.rpc);
}

async function proveRoleControls(
  asPlatform: (sql: string) => void,
  proofs: NetworkProofs,
): Promise<void> {
  await inverse(
    'a LOGIN',
    proofs.login,
    'receiver TCP login must be refused',
    () => asPlatform('alter role ops_astro_live_receiver login'),
    () => asPlatform('alter role ops_astro_live_receiver nologin'),
  );
  await inverse(
    'b SET ROLE',
    proofs.switchRole,
    'authenticator SET ROLE must be refused',
    () => {
      asPlatform('grant ops_astro_live_receiver to authenticator with inherit false, set true');
      asPlatform(
        'begin; set local session authorization authenticator; set local role ops_astro_live_receiver; select current_user; rollback;',
      );
    },
    () => asPlatform('revoke ops_astro_live_receiver from authenticator'),
  );
}

async function proveServiceControls(
  asPlatform: (sql: string) => void,
  schemas: (value: string) => Promise<void>,
  proofs: NetworkProofs,
): Promise<void> {
  await inverse(
    'c exposed schema',
    proofs.schema,
    'realtime schema must be unexposed',
    () => schemas('public,graphql_public,realtime'),
    () => schemas('public,graphql_public'),
  );
  await inverse(
    'd websocket INSERT',
    proofs.broadcast,
    'receiver websocket broadcast must be unauthorized',
    () =>
      asPlatform(`grant insert on realtime.messages to ops_astro_live_receiver;
      create policy receiver_control_send on realtime.messages for insert to ops_astro_live_receiver with check (true);`),
    () =>
      asPlatform(`drop policy receiver_control_send on realtime.messages;
      revoke insert on realtime.messages from ops_astro_live_receiver;`),
  );
}

async function proveRpcControl(
  asPlatform: (sql: string) => void,
  schemas: (value: string) => Promise<void>,
  rpc: Proof,
): Promise<void> {
  // Opening the real realtime.send route needs both the API schema and token
  // role selection. No proxy or replacement function stands in for provider send.
  await inverse(
    'e send RPC route',
    rpc,
    'receiver send RPC must be refused',
    async () => {
      asPlatform('grant ops_astro_live_receiver to authenticator with inherit false, set true');
      await schemas('public,graphql_public,realtime');
    },
    async () => {
      asPlatform('revoke ops_astro_live_receiver from authenticator');
      await schemas('public,graphql_public');
    },
  );
}

async function inverse(
  label: string,
  proof: Proof,
  assertion: string,
  plant: Proof,
  restore: Proof,
): Promise<void> {
  try {
    await plant();
    // Only the named protection assertion counts as a red proof. A timeout,
    // service failure or unrelated assertion is a failed control case.
    await expect(async () => await proof()).rejects.toThrow(assertion);
    process.stdout.write(`network control ${label}: RED on mutation\n`);
  } finally {
    await restore();
  }
  await proof();
  process.stdout.write(`network control ${label}: GREEN restored\n`);
}
