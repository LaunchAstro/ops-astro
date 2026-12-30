// SPDX-License-Identifier: AGPL-3.0-only
//
// The writes only a client's own login makes, refused to the whole cast: a caller each is
// permitted to, and its body. A client's AI choice, and its review of its voice pack (#2740,
// #4209).

import type { CommandName } from '../../packages/core-wire/src/index.ts';
import {
  REVIEW_PROBES,
  isReviewName,
  type ReviewName,
} from '../records/questionnaire-review-made-up.ts';
import { clientAiCaller } from './client-ai-caller.ts';
import { gradeAll, packOn } from './voice-pack-seed.ts';
import type { Caller, World } from './world.ts';

type ClientOwnName = 'client.set_ai_permission' | ReviewName;

export const isClientOwn = (name: string): name is ClientOwnName & CommandName =>
  name === 'client.set_ai_permission' || isReviewName(name);

/** The one caller this write is permitted to, and a body it is applied with. */
export async function clientOwnCall(
  world: World,
  name: ClientOwnName,
): Promise<{ readonly caller: Caller; readonly body: Readonly<Record<string, unknown>> }> {
  const { caller, clientId } = await clientAiCaller(world);
  // Turning AI off passes a shut gate, as a stop control does.
  if (!isReviewName(name)) return { caller, body: { clientId, enabled: false } };
  const packId = await packOn(world, clientId);
  // Both ends of a review need every sample graded.
  if (name === 'voice_review.request_refinement' || name === 'voice_review.finish')
    await gradeAll(world, packId);
  return { caller, body: { ...REVIEW_PROBES[name], clientId, packId } };
}

/** The same as the statement capture sends it. */
export async function clientOwnCapture(
  world: World,
  name: ClientOwnName & CommandName,
): Promise<{
  readonly name: CommandName;
  readonly prefix: 'person';
  readonly token: Caller['token'];
  readonly body: Readonly<Record<string, unknown>>;
}> {
  const { caller, body } = await clientOwnCall(world, name);
  return { name, prefix: 'person', token: caller.token, body };
}
