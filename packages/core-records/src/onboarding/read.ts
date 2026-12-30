// SPDX-License-Identifier: AGPL-3.0-only
//
// One client's onboarding as it stands (#4199), for `onboarding.read`. The caller has judged who may read it.

import type { TenantQuery } from '../tenancy/database.ts';
import type { StepState } from './onboardings.ts';
import type { StepKind } from './template.ts';

export interface OnboardingStepRead {
  readonly key: string;
  readonly taskId: string;
  readonly title: string;
  readonly phase: string;
  readonly kind: StepKind;
  readonly dependsOn: readonly string[];
  readonly state: StepState;
  readonly failures: number;
  readonly ownerPersonId: string | null;
  readonly result: string | null;
}

export interface OnboardingRead {
  readonly onboardingId: string;
  readonly templateKey: string;
  readonly templateVersion: number;
  readonly state: 'running' | 'stopped' | 'done';
  readonly steps: readonly OnboardingStepRead[];
}

/**
 * The client's name, whether it is archived, and its one onboarding with the steps in template
 * order, or null without one.
 * A step whose task is in the trash or was moved to another client is left out, as it takes no
 * result either (`lockStepOfTask`). Whose move a ready person or client step is follows `moves.ts`:
 * the task's assignee, else who started it. A step's result is the comment `onboarding.step_result`
 * wrote and named on the step; no other comment on the task is one, whatever kind it was sent as.
 */
export async function readOnboarding(
  tx: TenantQuery,
  clientId: string,
): Promise<{
  readonly clientName: string;
  readonly archived: boolean;
  readonly onboarding: OnboardingRead | null;
}> {
  const [client] = await tx.query<{ readonly name: string; readonly archived: boolean }>(
    `select name, archived_at is not null as archived
       from public.clients where business_id = $1 and id = $2`,
    [tx.businessId, clientId],
  );
  const clientName = client?.name ?? '';
  const archived = client?.archived ?? true;
  const [held] = await tx.query<Omit<OnboardingRead, 'steps'>>(
    `select id as "onboardingId", template_key as "templateKey",
            template_version as "templateVersion", state
       from public.onboardings where business_id = $1 and client_id = $2`,
    [tx.businessId, clientId],
  );
  if (held === undefined) return { clientName, archived, onboarding: null };
  const steps = await tx.query<OnboardingStepRead>(
    `select s.step_key as key, s.task_id as "taskId", coalesce(r.data ->> 'title', '') as title,
            s.phase, s.kind, s.depends_on as "dependsOn", s.state, s.failures,
            case when o.state = 'running' and s.state = 'ready' and s.kind in ('person', 'client')
                 then coalesce(r.uuid_2, a.person_id) end as "ownerPersonId",
            c.data ->> 'body' as result
       from public.onboarding_steps s
       join public.onboardings o on o.business_id = s.business_id and o.id = s.onboarding_id
       join public.actors a on a.business_id = o.business_id and a.id = o.started_by_actor_id
       join public.records r on r.business_id = s.business_id and r.id = s.task_id
       left join public.records c on c.business_id = s.business_id and c.id = s.result_comment_id
         and c.uuid_1 = s.task_id and c.deleted_at is null
      where s.business_id = $1 and s.onboarding_id = $2
        and r.uuid_7 = o.client_id and r.deleted_at is null
      order by s.position`,
    [tx.businessId, held.onboardingId],
  );
  return { clientName, archived, onboarding: { ...held, steps } };
}
