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
release of one named class, `staff` or `client`, with recorded evidence:
[Release one class](#release-one-class). Deploying releases nothing.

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

## Which mail belongs to which class

| Mail                            | Class decided by                                                      |
| ------------------------------- | --------------------------------------------------------------------- |
| Invitation, first-password link | the invitation: `client` when it names a client, else `staff`         |
| Password reset, inbox notice    | the person now: `staff` with an active team membership, else `client` |

So `staff` covers more than invitations: password links, resets, a notice at
once for each decision and incident, and one daily mail with the rest.

`status` reports the mode, the released classes, the spent test allowance, queue
counts and, under `waiting`, everything not yet prepared, by class and kind:
`waiting` is still good, `mails` is how many emails those make, `stopped` has
run out, been taken back or is held by the first-client gate. Notices are an
upper bound: the worker also drops one whose reader has lost access or has no
confirmed address. It prints no address, name or payload.

## Release one class

Each release needs the owner's yes. Look first. A look changes nothing, sends
nothing and needs only `DATABASE_ADMIN_URL`, `PRODUCTION_PROJECT_REF` and
`STAGING_PROJECT_REF`:

```
node scripts/ops/cloud-mail.ts release staff
```

It shows what waits for that class, the switch now and after, and what is left
of today's mails. If any part is missing it names them all in one answer: the
sending function, mail's login, the worker, either scheduler part, the schedule,
the delivered owner test, or an open first-client gate. It reads the one owner
test and can never send it again.

Then release, in a terminal, as the installation's operator:

```
node scripts/ops/cloud-mail.ts release staff --apply
```

This also needs `DATABASE_URL`, `GOTRUE_URL`, `OPS_ASTRO_TOKEN`,
`OPS_ASTRO_BUSINESS`, `OPS_ASTRO_DEPLOYMENTS` and the two
`DELEGATION_CREDENTIAL_*` audit settings. It asks for the words `release staff`.
The other class stays as it was. There is no command for both at once. The
release is refused if anything it showed changed meanwhile, if another release
won, or if a sending pass is running: wait a minute and run it again. The switch
and its audit event are written together. The switch is read back and shown, and
the command ends red if it reads otherwise.

### Mail that waited while delivery was off

A release **holds it back for good**, every kind of it, however old. The hold is
written beside each invitation, password link, reset and notice as a mail that
failed, so the worker finds nothing to send on any later pass or release. A
held notice stays in the app. For an invitation, press Send again. For a
password link, Send again works six minutes after the release. For a reset, the
person asks again, 30 minutes after they last asked.

To send what waited, the owner chooses it in so many words:

```
node scripts/ops/cloud-mail.ts release staff --send-waiting --apply
```

It asks for `release staff and send what waited`. Each invitation still open
goes once, however often Send again was pressed. An invitation that ran out or
was taken back goes in neither case.

This is refused when more mails wait than today has room for. All mail shares
one daily limit, counted by UTC day, and goes in the order it was prepared. The
rest would stand in front of new invitations (7 days), password links (72 hours)
and resets (30 minutes) until those ran out. Release without `--send-waiting`,
then send again the few that matter.

### The first release, step by step

1. Finish [Build and deployment](#build-and-deployment) to the end, with the
   owner test `delivered` and the mode back to off. An invitation needs password
   setting to be on ([AUTH-ADMIN.md](AUTH-ADMIN.md)).
2. `status`. Bring the staff counts to the owner.
3. `release staff`. Every missing part must be gone.
4. With the owner's yes, `release staff --apply`.
5. Invite one made-up teammate at an address the agency owns. Wait two minutes.
   Check the mail, then `status`: mode `live`, class `staff`, one message sent.
6. Only then invite the real ones, on a day with room.
7. Clients later, on a yes of their own: the same steps with `client`, a made-up
   client first. The first-client gate's own rule is unchanged, and the command
   refuses `client` while that gate holds client mail.

## Pause and the way back

```
node scripts/ops/cloud-mail.ts pause          # everything
node scripts/ops/cloud-mail.ts pause staff    # or client: the other stays on
```

It needs `DATABASE_ADMIN_URL`, asks for no sign-in and no words, and waits only
for a send holding the gate lock. It says whether a pass was running and how
many mails may already be with the provider; those cannot be called back.
Everything else waits, unsent. Each class stopped leaves an audit event in the
mail worker's name, written with the switch, and that needs the two audit
settings. If the event or the schedule fails, the switch alone is closed and the
command ends red: the stop stands, its record does not.

When nothing is left on, the schedule is switched off too. Queued pg_net
requests can still arrive but cannot send. To release again, run
`enable-schedule`, look, and release: it asks again, and it holds back what
waited during the pause unless told otherwise.

Wait for the lease to drain, then change schema or replace the function.
Preserve the intentional off state on failure or rollback. Never start the
former M5 worker as a fallback.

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
