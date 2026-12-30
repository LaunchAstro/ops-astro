<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# The security pass

## The rule

S0-5 gate item 7, before the first real client data. This is the rule's home;
the owner's decision of 23 December 2026 added the private copy.

- **Where:** against staging, or against a private copy on the maintainers' own
  machine with the hosting gaps named in the report. Made-up data only, and
  never against production.
- **What:** a ZAP baseline scan, a ZAP API scan signed in, and an agent's
  attack-style review of sign-in, client isolation and the API.
- **Which version:** the report names the exact commit, and the pass counts for
  that commit.
- **What closes it:** every blocker and major finding, from a scan or the
  review, is fixed. Only the owner accepts a minor, in one line with its
  impact, a compensating control and an expiry after the day it is accepted. A
  finding with no severity, or an unknown one, is a blocker.
- **The report** is kept privately, and the owner records the item.

A private copy can't show what the hosts do: the web host's HTTPS, routing,
firewall and headers as served, and the hosted sign-in service, gateway,
network rules and settings. Nor does it show that production is set up as the
copy is. The report names each of these as not covered.

## The scans against staging

`.github/workflows/security-scan.yml`, started by hand from the Actions tab
with staging's address. It never runs on a pull request, a push or the merge
queue, and no required check names it. The attack-style review is recorded
apart.

**On hold:** it isn't started until its findings are kept privately, as the
rule asks (#4150). The description below is the workflow as it stands.

It refuses any target but the environment's `STAGING_WEB_URL` and runs the ZAP
baseline scan signed out. Then it makes a scan login (`scan-<12 hex>@alpha.local`,
person "Scan Alpha", a member of `alpha` with a member's grants), runs the ZAP
API scan of every command route signed in (the token sent to staging's host
only, 45 minutes at most), and removes the login whatever happened, unless another
business maps the same sign-in to a person of its own: then nothing is removed. A mapping
written while the removal runs is refused (the login subject lock). The API scan
sends attack values to real commands; staging keeps what it made until the
next reset. The findings table goes to the run's summary and, with the
baseline's reports, into the artefact for 90 days; the API scan's raw reports,
made with the token, stay on the runner.

## Severity

ZAP's high is a blocker, medium a major and low a minor. Blockers and majors
fail the run; minors pass and are listed for the owner to fix or accept in one
line (impact, compensating control, an expiry after the acceptance day).
Informational alerts are listed apart and never fail. A blank or other risk
code, a missing or unreadable report, or an API scan answered mostly 401 (not
signed in) fails the run.

## Settings

Secrets of the GitHub environment `staging-scan`, by name; none exists in
GitHub yet. Set required reviewers and deployment branches `main` only on it.
`STAGING_WEB_URL`, `STAGING_PROJECT_REF`, `PRODUCTION_PROJECT_REF`,
`DATABASE_URL` (the runtime login), `DATABASE_LOOKUP_URL` (the lookup login),
`GOTRUE_URL`, `SUPABASE_SERVICE_KEY` (makes and deletes the scan login) and
`SUPABASE_PUBLISHABLE_KEY`. It never reads `DATABASE_ADMIN_URL` and prints no
address, key, password or token.

## The scans against a private copy

The same steps by hand, with `SCAN_LOGIN_PLACE=local` (this
machine only), `DATABASE_LOOKUP_URL` set to the stack's admin address,
`SUPABASE_SERVICE_KEY` from `localServiceToken`
(`scripts/local/signing-key.mjs`) and the target
`http://host.docker.internal:<port>`. ZAP matches `ZAP_AUTH_HEADER_SITE` by
host name alone.
