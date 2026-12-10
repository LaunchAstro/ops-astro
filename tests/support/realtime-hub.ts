// SPDX-License-Identifier: AGPL-3.0-only
//
// A stand-in for Supabase Realtime's private broadcast channels over the test
// database and its shim (`realtime-shim.sql`), for the carriage cases.
//
// * A join is admitted by the receive policies the migrations write on
//   `realtime.messages`, asked as the token's receive role with the
//   subscriber's claims set: a probe message read back under row security,
//   as Realtime asks. Carriage claims get GoTrue's sign-in time filled in
//   unless `asGiven`; a token the API minted (#1277) is judged as given.
//   Send stays on a call topic only.
// * Access is cached per subscription, as hosted caches it per connection: a
//   joined subscriber keeps hearing after its standing is withdrawn, until it
//   leaves or presents a new token (`setAuth`), which is judged again.
// * A database broadcast (`realtime.send`, stored by the shim) is delivered
//   to the topic's admitted subscribers. A subscriber's own send is delivered
//   to the topic's other subscribers and stored nowhere.
//
// It is not evidence that a hosted project enforces the policies; the live
// probe with two real logins is.

import postgres from 'postgres';

export interface Claims {
  readonly sub: string;
  readonly [claim: string]: unknown;
}

/**
 * Claims as the provider issues them: GoTrue stamps every token's first
 * sign-in in `amr`, so claims that name none were signed in now.
 */
export function asIssued<T extends Record<string, unknown>>(claims: T): T {
  return 'amr' in claims
    ? claims
    : { ...claims, amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] };
}

export interface Heard {
  readonly event: string;
  readonly payload: unknown;
}

export interface Subscription {
  readonly topic: string;
  /** Everything delivered to this subscriber, in order. */
  readonly heard: Heard[];
  /** A WebSocket broadcast: refused without send access, else delivered to the others, never stored. */
  send(event: string, payload: unknown): 'sent' | 'refused';
  /** A new token: access is judged again, and a refusal ends the subscription. */
  setAuth(claims: Claims): Promise<boolean>;
  leave(): void;
}

export interface JoinOptions {
  /** The claims exactly as given, with no sign-in time filled in: a token the API minted (#1277). */
  readonly asGiven?: boolean;
}

export interface RealtimeHub {
  /** Joins `topic` as the holder of `claims`, or `refused` as the receive policy refuses it. */
  join(topic: string, claims: Claims, options?: JoinOptions): Promise<Subscription | 'refused'>;
  close(): Promise<void>;
}

interface Member {
  readonly topic: string;
  readonly heard: Heard[];
  mayReceive: boolean;
  maySend: boolean;
  left: boolean;
  readonly asGiven: boolean;
}

const CALL_TOPIC = /^carry:[^:]+:call:[^:]+$/u;

const JUDGED = 'judged';

/**
 * The receive policies' answer for `topic`, asked as Realtime asks it: a message on the
 * topic, then read back as the token's receive role with the claims and topic set, and rolled back.
 * Every policy on `realtime.messages` judges, so carriage and live topics share one judge.
 */
async function judged(sql: postgres.Sql, topic: string, claims: Claims): Promise<boolean> {
  let seen = false;
  await sql
    .begin(async (tx) => {
      const [probe] = await tx<{ id: string }[]>`
        insert into realtime.messages (topic, extension, event, payload, private)
        values (${topic}, 'broadcast', 'probe', '{}'::jsonb, true) returning id`;
      if (claims['role'] === 'ops_astro_live_receiver') {
        await tx`set local role ops_astro_live_receiver`;
      } else {
        await tx`set local role authenticated`;
      }
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
      await tx`select set_config('realtime.topic', ${topic}, true)`;
      const rows = await tx`select 1 from realtime.messages where id = ${probe?.id ?? null}`;
      seen = rows.length === 1;
      throw new Error(JUDGED);
    })
    .catch((cause: unknown) => {
      if ((cause as Error).message !== JUDGED) throw cause;
    });
  return seen;
}

/** A joined member's handle: its sends, its new tokens, its leaving. */
function subscription(
  sql: postgres.Sql,
  member: Member,
  members: Set<Member>,
  deliver: (topic: string, heard: Heard, except: Member) => void,
): Subscription {
  return {
    topic: member.topic,
    heard: member.heard,
    send: (event, payload) => {
      if (member.left || !member.maySend) return 'refused';
      deliver(member.topic, { event, payload }, member);
      return 'sent';
    },
    setAuth: async (next) => {
      const ok = await judged(sql, member.topic, member.asGiven ? next : asIssued(next));
      member.mayReceive = ok;
      member.maySend = ok && CALL_TOPIC.test(member.topic);
      if (!ok) member.left = true;
      return ok;
    },
    leave: () => {
      member.left = true;
      members.delete(member);
    },
  };
}

/** The hub over the database at `adminUrl`, which holds the shim and the migrations. */
export async function realtimeHub(adminUrl: string): Promise<RealtimeHub> {
  const sql = postgres(adminUrl, { max: 2 });
  const members = new Set<Member>();

  const deliver = (topic: string, heard: Heard, except?: Member): void => {
    for (const member of members) {
      if (member !== except && !member.left && member.mayReceive && member.topic === topic) {
        member.heard.push(heard);
      }
    }
  };

  const listening = await sql.listen('realtime_shim', (text) => {
    const message = JSON.parse(text) as { topic: string; event: string; payload: unknown };
    deliver(message.topic, { event: message.event, payload: message.payload });
  });

  return {
    join: async (topic, claims, options = {}) => {
      const asGiven = options.asGiven === true;
      if (!(await judged(sql, topic, asGiven ? claims : asIssued(claims)))) return 'refused';
      const member: Member = {
        topic,
        heard: [],
        mayReceive: true,
        maySend: CALL_TOPIC.test(topic),
        left: false,
        asGiven,
      };
      members.add(member);
      return subscription(sql, member, members, deliver);
    },
    close: async () => {
      await listening.unlisten();
      await sql.end();
    },
  };
}
