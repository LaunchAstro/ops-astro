// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's entry, a Supabase Edge Function (docs/local/MEDIA-GATE.md).
// It reads its own six settings by name, once, and serves. The function's
// environment holds the provider's keys too: nothing here lists it.

import { createMediaGateHandler } from './handler.ts';
import { sendByFetch } from './send.ts';
import { gateSettings } from './settings.ts';

declare const Deno: {
  readonly env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): unknown;
};

const settings = gateSettings((name) => Deno.env.get(name));
Deno.serve(createMediaGateHandler({ settings, send: sendByFetch(settings.origin) }));
