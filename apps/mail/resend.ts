// SPDX-License-Identifier: AGPL-3.0-only
import {
  checkSender,
  readEmailAnswer,
  type SenderReport,
} from '../../packages/core-connectors/src/index.ts';
import type { MailOutcome } from '../../packages/core-custody/src/index.ts';

export interface CloudMailProvider {
  sender(): Promise<SenderReport>;
  send(payload: string, jobId: string, deadline: number): Promise<MailOutcome>;
}

/** A finite body, including when Content-Length is absent or dishonest. */
export async function mailResponseBytes(response: Response, limit: number): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    void reader.cancel().catch(() => {});
  }, 5000);
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- consume the stream in order
      const chunk = await reader.read();
      if (expired) throw new Error('Mail body timed out.');
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new Error('Mail response is too large.');
      chunks.push(chunk.value);
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

const readMailJson = async (response: Response, limit: number): Promise<unknown> =>
  JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(await mailResponseBytes(response, limit)),
  ) as unknown;

async function sendResend(
  request: typeof fetch,
  headers: Record<string, string>,
  payload: string,
  jobId: string,
  deadline: number,
): Promise<MailOutcome> {
  if (!/^[a-f0-9-]{36}$/u.test(jobId)) return { kind: 'permanent' };
  const timeout = Math.min(10_000, deadline - Date.now());
  if (timeout <= 0) return { kind: 'unsent' };
  try {
    const response = await request('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      body: payload,
      headers: { ...headers, 'Idempotency-Key': `ops-mail/${jobId}` },
      signal: AbortSignal.timeout(timeout),
    });
    if (response.ok) {
      const answer = readEmailAnswer(await readMailJson(response, 4096));
      return answer === undefined
        ? { kind: 'uncertain' }
        : { kind: 'accepted', messageId: answer.text };
    }
    await response.body?.cancel();
    // Validation/auth errors are terminal. Never retain or log the provider's error body.
    if ([400, 401, 403, 404, 422].includes(response.status)) return { kind: 'permanent' };
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      return {
        kind: 'unsent',
        retryAfterMs:
          Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 86_400_000) : 60_000,
      };
    }
    return { kind: 'uncertain' };
  } catch {
    // Includes timeout, truncated response, redirect, and network loss after transmission.
    return { kind: 'uncertain' };
  }
}

/** The secret is presented to exactly two fixed Resend endpoints, never a redirect. */
export function cloudResend(
  apiKey: string,
  domainId: string,
  request: typeof fetch = fetch,
): CloudMailProvider {
  if (!/^[a-f0-9-]{36}$/u.test(domainId)) throw new Error('MAIL_DOMAIN_ID is invalid.');
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  return {
    sender: async () =>
      await checkSender(
        {
          mock: false,
          domain: async () => {
            const response = await request(`https://api.resend.com/domains/${domainId}`, {
              headers,
              redirect: 'error',
              signal: AbortSignal.timeout(10_000),
            });
            if (!response.ok) {
              await response.body?.cancel();
              throw new Error('Sender check failed.');
            }
            return await readMailJson(response, 16 * 1024);
          },
          // DMARC is reported by the installation proof; it is not a fourth sending requirement.
          dmarc: async () => await Promise.resolve([]),
        },
        'send.agencyastro.com',
        'agencyastro.com',
      ),
    send: async (payload, jobId, deadline) =>
      await sendResend(request, headers, payload, jobId, deadline),
  };
}
