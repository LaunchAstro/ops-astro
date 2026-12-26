# Cloud mail

Ops Astro mail runs as the Supabase `ops-mail` Edge Function. A minute cron job
invokes its protected `/tick` route with an empty object. The website records
authorised invitations and inbox work; it holds no Resend key. The function's
`/events` route accepts signed Resend delivery and bounce evidence only.

`ops.mail_control` starts **off**. Neither the scheduler credential nor the mail
database login may open it. `owner_test` names one permanent job and the digest
of its approved address. Acceptance, cancellation or an uncertain test result
returns the mode to off. A second invocation, restart or repeat of the operator
test command cannot replenish that allowance. `live` requires a separate owner
release naming recipient classes and recorded evidence. No live-release command
is included in the deployment tooling.

## Credentials and boundaries

The vault of record is Bitwarden. Install values through the authorised vault
wrapper in the M5 GUI session, never as command arguments or output. Supabase
holds these runtime setting names:

- `RESEND_API_KEY`, `MAIL_PAYLOAD_KEY`, `MAIL_TRIGGER_SECRET`, `MAIL_WEBHOOK_SECRET`
- `DATABASE_MAIL_URL`, `MAIL_DATABASE_LOOKUP_URL`, `MAIL_BUSINESS_KEYS`
- `MAIL_DOMAIN_ID`, `MAIL_FROM`, `MAIL_REPLY_TO`, `MAIL_APP_ORIGIN`, `MAIL_OWNER_TEST_TO`

`MAIL_FROM` uses the verified `send.agencyastro.com` domain, reply-to uses
`agencyastro.com`, and links use `https://ops.agencyastro.com`. Messages identify
Ops Astro and Agency Astro. Other products on the shared Resend account are
unchanged. The webhook ignores events from their senders. There is no hosted
`MAIL_DELIVERY` flag or M5 mail service to start.

The dedicated mail login belongs to `ops_astro_mail`, which inherits the existing
application permissions. It has no ownership, DDL, role-management or row-security
bypass. Every business operation uses the tenancy wrapper. Its private ledger is
in `ops`, inaccessible to the API group and Data API. Business lookup uses the
existing id/key-only lookup identity. Both connections require TLS.

This is an explicitly accepted change from the M5's process custody: Supabase
secrets are project-wide and other function code can access them. The project's
injected administrative credentials also exist, though this function does not
use them. The scheduler receives a separate trigger-only secret from Vault; no
Resend or administrative key enters pg_net's request queue.

## Retry and revocation

The broker's token/asked observation and encrypted payload commit together.
AES-256-GCM binds the payload to its business, job and format version. The raw
link token is never persisted. Retries decrypt the original bytes and use the
same Resend idempotency key. Payloads are erased after acceptance, cancellation,
expiry or reconciliation hold. Rotate the encryption key only after draining
or reconciling retained jobs; keep its recovery copy in Bitwarden.

The durable schedule is 1 minute, 5 minutes, 15 minutes, 1 hour, 6 hours, then
daily while the underlying act remains valid. A lost response or crashed
dispatch is uncertain. Such an attempt may retry only within 23 hours of its
first possible send, leaving margin inside Resend's 24-hour protection. Later
refusals cannot erase that uncertainty. An accepted or bounced message never
becomes a fresh send. Four failures or a reconciliation hold sets
`needs_attention`. Inspect it independently of the mail provider.

One global lease and per-job generations fence overlapping ticks. The worker
rechecks authority, recipient, token lifetime, sender verification and the
operator gate after lock waits. Access, token and worker locks remain held
through the bounded provider call. A revocation that wins first sends nothing;
an already handed-off message cannot be recalled. Signed webhook evidence can
arrive before settlement and is retained without message content for seven days.

## Build and deployment

1. Run the focused database and boundary tests, typechecks, lint, security and
   conformance checks on the exact committed head. Obtain Opus, Sol and the
   director's security read. Review the complete change before deployment.
2. `node scripts/build-mail.mjs` produces `.local/ops-mail/supabase`, bundling the
   pinned, patched Postgres dependency. Prove that bundle in Supabase's actual
   runtime; a proof in Node or plain Deno is insufficient.
   `tests/ci/the-built-functions-answer-in-supabases-runtime.test.ts` does it in
   the pinned runtime image with made-up settings and mail off. Do not replace
   the dependency with an unpatched registry one to make a deploy pass.
3. Rehearse the migration using the production Supabase image and non-superuser
   migration role. Deploy the migration through the normal deploy window. It
   creates no cron job and leaves mail off. The Edge Function is deployed after
   that window, never before its schema exists.
4. With a new password saved in Bitwarden, run the operator's `provision` action
   with `MAIL_DATABASE_PASSWORD` and `MAIL_TEST_BUSINESS_ID` supplied privately.
   It creates the dedicated mail login and, only if none is active, a worker actor.
   An existing login is checked and its password is never silently rotated.
   Install the named runtime secrets. Compare the
   old unused M5 credential with the vault, remove that runtime copy and install
   the Supabase value through a no-output path. Recover from Bitwarden on failure;
   do not revoke the shared account key. Back up any DNS records before changes;
   never modify MX. Existing verified subdomains need no DNS changes.
5. Register the dedicated Resend webhook for `/functions/v1/ops-mail/events`
   without changing other services' webhooks. Store its signing secret by vault
   name and as `MAIL_WEBHOOK_SECRET`. Do not log the returned secret.
6. With `DATABASE_ADMIN_URL` supplied privately, run
   `node scripts/ops/cloud-mail.ts schedule`. It reads `SUPABASE_URL` and
   `MAIL_TRIGGER_SECRET`, installs a minute schedule inactive, and requires mail
   off. The project must provide Vault. Run the `extensions` action to enable Supabase's
   bundled pg_cron and pg_net extensions if absent; it creates no job and opens no
   send gate. A plan limit
   requiring money stops deployment for a director decision.
7. Run `status`, then `enable-schedule`. The scheduler is running but general
   sends are off. For the separately approved single test, run `owner-test` with
   `MAIL_TEST_BUSINESS_ID`, `MAIL_TEST_WORKER_ID`, `MAIL_OWNER_TEST_AUTHORISATION`
   and the cloud settings privately supplied. The command reserves one message
   permanently. Verify the provider receipt and the `delivered` job state, then
   verify mode off and zero other recipients. Do not rerun a test after an
   uncertain response; reconcile it using the ledger and provider evidence.

## Pause, rollback and later release

Run `node scripts/ops/cloud-mail.ts pause`. It first closes admission, waiting
for any send holding the gate lock, then disables future cron triggers. Queued
pg_net requests can still arrive but cannot send. Wait for the lease to drain,
then change schema or replace the function. Preserve the intentional off state
on failure or rollback. Never start the former M5 worker as a fallback.

`status` reports mode, the spent test allowance, queue counts by recipient class,
oldest age and attention counts without addresses or payloads. It also counts
invitation acts and first-password links still waiting to be prepared while off. Before a later live release,
bring those counts and the intended staff/client scope to the owner. Existing
expired or revoked links remain stopped. First-client and client-login gates
still apply. Release does not regenerate old links or authorise new invitations.

No paid plan, additional service or purchase is assumed by this setup.

## Forgotten passwords

The public `/forgot-password/` page posts an address to `/api/password/request`.
The route is enabled with `PASSWORD_SET=on` and returns the same confirmation
for unknown, unmapped and authenticator-protected logins. Authenticator users
are directed to their administrator. The request stores no token and one row
per mapped login limits repeated requests to one every 30 minutes.

The cloud pass prepares recovery mail through the same encrypted outbox and
release gate as other mail. Mode `off` sends nothing. Delivery requires the
recipient class to be released; client recovery also requires first-client
readiness. The worker rechecks the address, mapping, access and authenticator
before sending. Each link lasts 30 minutes and uses the existing password-set
endpoint, which spends it once and ends the login's sessions. No provider key
or delivery credential is added to the website.
