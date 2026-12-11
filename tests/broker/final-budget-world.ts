// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import type { Work } from '../runtime/schedules-harness.ts';
import { s } from './broker-world.ts';

/** A never-topped-up control; real top-up history is covered separately. */
export async function finalAsk(work: Work): Promise<void> {
  for (const number of [1, 2, 3]) {
    // eslint-disable-next-line no-await-in-loop
    await s.db.admin.execute(
      `insert into public.budget_asks
       (business_id,id,run_id,reservation_id,lease_id,decision_id,ask_number,kind,ceiling_minor,spent_minor,currency)
       select $1,$2,r.run_id,r.id,$3,$4,$5,$6,r.held_minor,0,'AUD'
         from public.reservations r where r.business_id=$1 and r.id=$7`,
      [
        s.business,
        randomUUID(),
        work.picked['leaseId'],
        work.decision['decisionId'],
        number,
        number === 3 ? 'consolidated' : 'stop',
        work.decision['reservationId'],
      ],
    );
  }
}

interface FinalMoney {
  readonly state: string;
  readonly cause: string | null;
  readonly held: number;
  readonly actual: number;
  readonly run: string;
  readonly asks: number;
  readonly outcomes: number;
}

export async function money(work: Work): Promise<FinalMoney | undefined> {
  const [row] = await s.db.admin.execute<FinalMoney>(
    `select r.state, r.classified_cause as cause, e.held_minor::int as held,
            e.actual_minor::int as actual, run.state as run,
            (select count(*)::int from public.budget_asks a where a.run_id=run.id) as asks,
            (select count(*)::int from public.run_outcomes o where o.planned_run_id=run.id) as outcomes
       from public.reservations r
       join public.task_envelopes e on e.business_id=r.business_id and e.id=r.envelope_id
       join public.planned_runs run on run.business_id=r.business_id and run.id=r.run_id
      where r.business_id=$1 and r.id=$2`,
    [s.business, work.decision['reservationId']],
  );
  return row;
}

export const ended = (actual: number): FinalMoney => ({
  state: 'abandoned',
  cause: 'budget_stop_ended',
  held: 0,
  actual,
  run: 'cancelled',
  asks: 3,
  outcomes: 1,
});

interface QueryPause {
  readonly reached: Promise<void>;
  readonly resume: () => void;
  readonly wrap: (tx: TenantQuery) => TenantQuery;
}

export function pausedAfter(marker: string): QueryPause {
  let reach!: () => void;
  let resume!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const continued = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return {
    reached,
    resume: () => resume(),
    wrap: (tx: TenantQuery): TenantQuery => ({
      ...tx,
      query: async <Row>(sql: string, parameters?: readonly unknown[]) => {
        const rows = await tx.query<Row>(sql, parameters);
        if (sql.includes(marker)) {
          reach();
          await continued;
        }
        return rows;
      },
    }),
  };
}
