// SPDX-License-Identifier: AGPL-3.0-only
//
// AW-13: what the trace target answered, for the export's bodies and
// retention's deletes alike. Delivery is custody's egress (`Deliver`);
// anything short of a 2xx JSON reply is a gap with a fixed code.

/** What delivery answers: custody's `Outbound`, narrowed to what the exporter reads. */
export type Delivered =
  | { readonly ok: true; readonly status: number; readonly body: string }
  | { readonly ok: false; readonly fault: string; readonly status: number | null };

export type Deliver = (body: string) => Promise<Delivered>;

export type GapCode =
  | 'target_unreachable'
  | 'target_redirect'
  | 'target_timeout'
  | 'target_oversized_reply'
  | 'target_oversized_body'
  | 'target_malformed_reply'
  | 'target_refused'
  | 'target_forbidden';

const FAULT_GAP: Readonly<Record<string, GapCode>> = {
  redirect: 'target_redirect',
  timeout: 'target_timeout',
  too_large: 'target_oversized_reply',
  forbidden: 'target_forbidden',
  unlisted: 'target_forbidden',
  bad_path: 'target_forbidden',
  status: 'target_refused',
  network: 'target_unreachable',
};

/** Null for a landed delivery; otherwise the gap's fixed code. Retention reads its deletes the same way. */
export function gapOf(answer: Delivered): GapCode | null {
  if (answer.status === 413) return 'target_oversized_body';
  if (!answer.ok) return FAULT_GAP[answer.fault] ?? 'target_unreachable';
  if (answer.status < 200 || answer.status > 299) return 'target_refused';
  try {
    const parsed: unknown = JSON.parse(answer.body);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? null
      : 'target_malformed_reply';
  } catch {
    return 'target_malformed_reply';
  }
}

/** Terminal acknowledgements belong to export, never retention's delete protocol. */
export type TerminalCode = 'target_partial_rejection' | 'target_partial_warning';
export type ExportGapCode = GapCode | TerminalCode;

/** OTLP JSON uses camelCase only and ignores unknown fields, including snake_case aliases. */
export function exportGapOf(answer: Delivered): ExportGapCode | null {
  const gap = gapOf(answer);
  if (gap !== null || !answer.ok) return gap;
  const parsed = JSON.parse(answer.body) as Record<string, unknown>;
  const partial = parsed['partialSuccess'];
  if (partial === undefined || partial === null) return null;
  if (typeof partial !== 'object' || Array.isArray(partial)) return 'target_malformed_reply';
  const fields = partial as Record<string, unknown>;
  const message = fields['errorMessage'];
  if (message !== undefined && message !== null && typeof message !== 'string')
    return 'target_malformed_reply';
  const rejected = rejectionCount(fields['rejectedSpans']);
  if (rejected === null) return 'target_malformed_reply';
  return rejected > 0n ? 'target_partial_rejection' : 'target_partial_warning';
}

/** Int64 decimal strings avoid rounding; numeric counts must already be exact. */
function rejectionCount(value: unknown): bigint | null {
  if (value === undefined || value === null) return 0n;
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/u.test(value)) return null;
  const count = BigInt(value);
  return count <= 9223372036854775807n ? count : null;
}

export function isTerminal(code: ExportGapCode | null): code is TerminalCode {
  return code === 'target_partial_rejection' || code === 'target_partial_warning';
}
