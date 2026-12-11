// SPDX-License-Identifier: AGPL-3.0-only

import { expect } from 'vitest';
import type { Answer } from '../acceptance/world.ts';
import { harness, outcome } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { LINE, answer, asAgent, clientPerson, said, voiceDelegation } from './brand-voice-world.ts';
import { PHONE, WEBSITE, webAnswer } from './website-onboarding-world.ts';

export type Provider = 'claude' | 'chatgpt';
export type Form = 'brand_voice' | 'website_onboarding';
export const FORMS: readonly Form[] = ['brand_voice', 'website_onboarding'];
export const PRIVATE_VOICE = 'Synthetic private brand answer';
export const PRIVATE_WEBSITE = 'Synthetic private website answer';

export interface ProviderClient {
  readonly clientId: string;
  readonly delegation: string;
}

export async function bindProvider(provider: Provider | null): Promise<void> {
  const { db, alpha, agent, ada } = harness.world;
  await db.admin.execute(
    `insert into public.agent_model_bindings
       (business_id, agent_actor_id, provider, operator_person_id, updated_at)
     values ($1, $2, $3, $4, clock_timestamp())
     on conflict (business_id, agent_actor_id) do update
       set provider = excluded.provider, operator_person_id = excluded.operator_person_id,
           updated_at = excluded.updated_at`,
    [alpha, agent.actorId, provider, ada.personId],
  );
}

export async function permitClient(
  clientId: string,
  options: {
    readonly enabled?: boolean;
    readonly providers?: readonly Provider[];
    readonly health?: boolean;
  } = {},
): Promise<void> {
  const enabled = !options.health && (options.enabled ?? true);
  await harness.world.db.admin.execute(
    `update public.clients set model_egress = $3, model_providers = $4::text[], handles_health = $5
      where business_id = $1 and id = $2`,
    [
      harness.world.alpha,
      clientId,
      enabled,
      enabled ? (options.providers ?? ['claude', 'chatgpt']) : [],
      options.health ?? false,
    ],
  );
}

export async function assessProvider(provider: Provider, assessed = true): Promise<void> {
  const { db, alpha, ada } = harness.world;
  const rows = await db.admin.execute(
    `update public.overseas_services set in_use = true, to_confirm = $3
      where business_id = $1 and service = $2 returning id`,
    [alpha, provider, !assessed],
  );
  if (rows.length > 0) return;
  await db.admin.execute(
    `insert into public.overseas_services
       (business_id, id, service, receives, stored_where, trains_on_it, contract,
        to_confirm, in_use, updated_by_actor)
     values ($1, gen_random_uuid(), $2, 'Synthetic prompts', 'Test service', 'no', 'Test contract',
             $3, true, $4)`,
    [alpha, provider, !assessed, ada.actorId],
  );
}

export async function providerClient(name: string): Promise<ProviderClient> {
  const client = await freshClient(name);
  const person = await clientPerson(client.id);
  expect(
    outcome(await answer(client.id, LINE, said(PRIVATE_VOICE), { token: person.token })),
  ).toEqual({ status: 200, code: 'ok' });
  expect(
    outcome(await webAnswer(client.id, PHONE, said(PRIVATE_WEBSITE), { token: person.token })),
  ).toEqual({ status: 200, code: 'ok' });
  await bindProvider('claude');
  await assessProvider('claude');
  await assessProvider('chatgpt');
  await permitClient(client.id);
  return {
    clientId: client.id,
    delegation: await voiceDelegation(client.id, `questionnaire_${client.id.replaceAll('-', '')}`),
  };
}

export const readProviderClient = async (
  client: ProviderClient,
  form: Form,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<Answer> =>
  await asAgent(
    '/questionnaire/get',
    {
      clientId: client.clientId,
      ...(form === WEBSITE ? { form } : {}),
      ...extra,
    },
    client.delegation,
  );

export function noClientContent(read: Answer, clientId: string): void {
  expect(read.text).not.toContain(PRIVATE_VOICE);
  expect(read.text).not.toContain(PRIVATE_WEBSITE);
  expect(read.text).not.toContain(clientId);
  expect(read.text).not.toContain('"questionnaire"');
}

export function deniedClient(read: Answer, clientId: string): void {
  expect(outcome(read)).toEqual({ status: 403, code: 'CLIENT_MODEL_USE_OFF' });
  noClientContent(read, clientId);
}

export function admittedClient(read: Answer, form: Form): void {
  expect(outcome(read)).toEqual({ status: 200, code: 'ok' });
  expect(read.text).toContain(form === WEBSITE ? PRIVATE_WEBSITE : PRIVATE_VOICE);
}
