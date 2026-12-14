// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, timingSafeEqual } from 'node:crypto';
import { verifyEmailHook, type EmailHookEvent } from '../../packages/core-connectors/src/index.ts';
import { mailResponseBytes } from './resend.ts';

const same = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** No CORS, recipient input, arbitrary callback, or runtime switch. The database owns admission. */
export function createCloudMailHandler(options: {
  readonly triggerSecret: string;
  readonly webhookSecret: string;
  readonly from: string;
  readonly run: () => Promise<void>;
  readonly event: (event: EmailHookEvent) => Promise<void>;
}): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.search !== '') return new Response(null, { status: 404 });
    const trigger =
      url.pathname === '/ops-mail/tick' || url.pathname === '/functions/v1/ops-mail/tick';
    const webhook =
      url.pathname === '/ops-mail/events' || url.pathname === '/functions/v1/ops-mail/events';
    if (!trigger && !webhook) return new Response(null, { status: 404 });
    if (
      trigger &&
      !same(request.headers.get('authorization') ?? '', `Bearer ${options.triggerSecret}`)
    ) {
      return new Response(null, { status: 401 });
    }
    try {
      const raw = await mailResponseBytes(new Response(request.body), trigger ? 2 : 64 * 1024);
      if (trigger) {
        if (new TextDecoder().decode(raw) !== '{}') return new Response(null, { status: 400 });
        await options.run();
      } else {
        const verified = verifyEmailHook(
          raw,
          (name) => request.headers.get(name),
          options.webhookSecret,
          Date.now() / 1000,
        );
        if (!verified.ok) return new Response(null, { status: 401 });
        // The shared provider account also serves other products. Their events are not ours.
        const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as {
          data?: { from?: unknown };
        };
        if (body.data?.from === options.from || body.data?.from === `Ops Astro <${options.from}>`) {
          await options.event(verified.event);
        }
      }
      return new Response(null, { status: 204 });
    } catch {
      // Platform logs must never receive exception objects from the database or the provider.
      return new Response(null, { status: 503 });
    }
  };
}
