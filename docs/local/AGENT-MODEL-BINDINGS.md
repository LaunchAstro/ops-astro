<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Binding an agent to its model provider

An operator declares which model provider uses an agent identity. The supported
bindings are `claude` and `chatgpt`. Use a separate identity and credential for
each provider. Never share one identity between Claude and Codex.

The binding is a declaration, not an attestation of the model behind a bearer.
A wrongly labelled or shared credential can defeat that declaration. Operators
must keep credential custody and the provider assignment together.

## Issue, change and revoke

Run the operator command with Node 24 from the repository root. It requires
the person's `operations:manage` authority over the business, checked again
after lock waits. Agent credentials and delegations cannot operate it.

The environment follows the agent-login operator tool: `OPS_ASTRO_TOKEN`,
`OPS_ASTRO_BUSINESS`, `OPS_ASTRO_DEPLOYMENTS`, `DATABASE_URL`,
`DATABASE_ADMIN_URL`, `GOTRUE_URL`, `STAGING_PROJECT_REF` and
`PRODUCTION_PROJECT_REF`. Both database connections must require TLS and name
the selected project. Supply credentials through custody, never command-line
arguments. A provider service key and an agent password are not needed.

```sh
node scripts/ops/agent-model-binding.mjs bind --agent <actor-id> --provider claude
node scripts/ops/agent-model-binding.mjs bind --agent <actor-id> --provider chatgpt
node scripts/ops/agent-model-binding.mjs revoke --agent <actor-id>
```

`bind` issues or replaces the assignment. `revoke` clears it. The actor must
be an active agent in the operator's business. `--production` selects the
production project checks; deployment and production approval rules still
apply. Every completed change records the acting person and a digest of the
agent and provider in the audit chain in the same transaction as the binding.

## Client reads

Existing agents start unbound after migration. No binding is inherited from
the person who issued a credential, an actor label or a request field. An
operator must bind each standing credential's agent actor and each delegated
login's agent actor separately.

A delegated `questionnaire.get`, including the website onboarding form,
requires the acting agent's binding, the client's current AI permission for
that provider and an assessed provider entry. Health-data clients remain
closed. Admission and the content read share a transaction, so a permission
withdrawal waits for an admitted read to finish; a read behind withdrawal
sees the withdrawn state. Binding changes follow the same ordering. A fresh
request or replay checks again. These holds end at transaction completion,
before HTTP delivery.

Missing or revoked binding, withdrawn permission, an unlisted or unassessed
provider, health data and an invisible client produce the same content-boundary
refusal, `CLIENT_MODEL_USE_OFF`. Authentication and delegation checks retain
their earlier refusal codes. Standing credentials remain excluded from
`questionnaire.get`. Provider permission grants no additional authority.

The runtime role can read bindings but cannot insert, update or delete them.
Operator changes have a five-second deadline, including bearer verification,
to bound their hold on the business access lock.
