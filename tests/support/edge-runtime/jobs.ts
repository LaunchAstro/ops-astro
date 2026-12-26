// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows behind each of the auth-admin function's jobs, in one made-up
// business, written straight to the tables as the API leaves them: an owed
// login, an ended access, a factor to clear, and a password reset whose link
// has just been spent under an open window.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AdminConnection } from '../../../packages/core-records/src/tenancy/database.ts';
import { passwordJob } from './functions.ts';

export const BUSINESS_KEY = 'made-up';
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const soon = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);

export interface Job {
  /** What the API sends the function. */
  readonly request: Readonly<Record<string, string>>;
  /** The login's own id at the login service. */
  readonly subject: string;
  /** The login's row here. */
  readonly login: string;
}

export class MadeUpBusiness {
  readonly #admin: AdminConnection;
  readonly #id = randomUUID();
  readonly #person = randomUUID();
  readonly #worker = randomUUID();

  constructor(admin: AdminConnection) {
    this.#admin = admin;
  }

  async open(): Promise<void> {
    await this.#put('public.businesses', { id: this.#id, key: BUSINESS_KEY, name: 'Made up' });
    await this.#put('public.people', { id: this.#person, display_name: 'Made-up person' });
    await this.#put('public.actors', { id: this.#worker, kind: 'worker' });
  }

  async #put(table: string, row: Readonly<Record<string, unknown>>): Promise<void> {
    const whole = table.startsWith('public.') ? { business_id: this.#id, ...row } : row;
    const columns = Object.keys(whole);
    const places = columns.map((_, at) => `$${at + 1}`).join(', ');
    const text = `insert into ${table} (${columns.join(', ')}) values (${places})`;
    await this.#admin.execute(text, Object.values(whole));
  }

  async #login(): Promise<{ login: string; subject: string }> {
    const [login, subject] = [randomUUID(), randomUUID()];
    await this.#put('public.logins', { id: login, provider: 'supabase', subject });
    return { login, subject };
  }

  #job(name: string, row: string): Job['request'] {
    return { job: name, business: this.#id, id: row };
  }

  async password(): Promise<Job> {
    const { login, subject } = await this.#login();
    const [window, row] = [randomUUID(), randomUUID()];
    const link = randomBytes(32).toString('base64url');
    const request = passwordJob({ business: this.#id, id: row, token: link });
    await this.#put('ops.subject_resets', { id: window, subject_digest: digest(subject) });
    const token = { token_hash: digest(link), expires_at: soon(10) };
    const spent = { spent_at: new Date(), dispatch_window: window };
    await this.#put('public.password_reset_tokens', {
      id: row,
      login_id: login,
      ...token,
      ...spent,
    });
    return { request, subject, login };
  }

  async provision(address: string): Promise<Job> {
    const { login, subject } = await this.#login();
    const [invitation, row] = [randomUUID(), randomUUID()];
    const invited = { person_id: this.#person, role_key: 'member', address };
    const accepted = { state: 'accepted', ended_at: new Date(), expires_at: soon(60) };
    await this.#put('public.invitations', {
      id: invitation,
      created_by_actor_id: this.#worker,
      ...invited,
      ...accepted,
    });
    const owed = { id: row, invitation_id: invitation, login_id: login };
    await this.#put('public.login_provisions', owed);
    return { request: this.#job('provision', row), subject, login };
  }

  async ban(): Promise<Job> {
    const { login, subject } = await this.#login();
    const row = randomUUID();
    const ended = { person_id: this.#person, login_id: login, ended_by_actor_id: this.#worker };
    await this.#put('public.access_endings', { id: row, ...ended });
    return { request: this.#job('ban', row), subject, login };
  }

  async factor(factorId: string): Promise<Job> {
    const { login, subject } = await this.#login();
    const row = randomUUID();
    const reset = { person_id: this.#person, login_id: login, reset_by_actor_id: this.#worker };
    await this.#put('public.factor_resets', { id: row, ...reset, provider_factor_id: factorId });
    return { request: this.#job('factor', row), subject, login };
  }
}
