# Independent revision review

A new self-approval of a review revision needs an independent agent verdict for that exact revision and digest. Single-operator mode and the one-operator check still apply. Existing decisions remain unchanged.

Astra here means an authenticated agent using a dedicated `astra_review` delegation carrying `review:write`. Its agent actor and delegation must both differ from the revision author's. This records an authority boundary, not a provider or model attestation (director 49e, D2532-1 and D2532-2; #2532).

## Run the review

1. Read the latest revision as a person with access. Put its identifier, digest and review material in the task proposal's approved payload. The external reviewer receives its input through that payload; this change adds no agent access to `review.read`.
2. End the author's active lease and settle its reservation before proposing review work. A task admits one live lease and one held reservation. Use a different agent identity when an agent authored the revision.
3. Propose and approve work on the reviewed task with purpose `astra_review`. The approving person needs business-wide `review:write` as well as the ordinary task authority. The pickup mint uses the same business-wide grant ceiling as other pickups.
4. The authenticated external agent picks up the approved work. Its dedicated delegation carries `write` on `task` and `review`, and the existing optional `run` collection. It receives no decision key.
5. Submit `review.record_run_review` with `leaseId`, `fence`, `revisionId`, `digest`, `verdict` (`approve` or `changes_requested`) and `review` (1 to 20,000 characters). Use a stable `operationId` to retry a lost answer. Actor, person and delegation come from the authenticated lease, never request fields.
6. A person calls `review.decide` on the exact digest. A later revision needs a new independent verdict. A later `changes_requested` entry from either an agent or a person blocks approval until a new qualifying agent approval. While the review's task is in the trash, `review.decide`, `review.record_astra_review`, `review.record_run_review`, `review.capture`, `review.propose_change` and `review.decide_change` answer `NOT_FOUND`; once it is restored they work as before.

`review.record_astra_review` remains a person-only notes/refusal command under `gate:decide`. A personal `approve` entry cannot unlock self-approval or override a refusal. Review text stays in the review evidence row and out of audit events.

An expired lease, stale fence, revoked delegation or lost review authority refuses the write, including expiry while waiting for the final audit lock. Replays check current review authority and do not create another verdict row.

At decision time, a revoked reviewer delegation makes its approval ineligible. Normal settlement or expiry after the review run preserves the verdict. The decision holds the qualifying delegation against concurrent revocation until the transaction ends. Decisions already recorded remain unchanged.

Built-in generation and scheduling are tracked in [#3105](https://github.com/LaunchAstro/ops-astro/issues/3105). Until then the operator arranges an authenticated external reviewer. `live_correction.record_review` retains its existing policy and is outside #2532.

## Rollout check

Apply the new migration through the normal migration runner with the application stopped. It adds nullable provenance columns and insert guards. Historical notes retain null provenance; no note is promoted to agent evidence and no decision is rewritten.

The deploy owner can run this read-only query to count undecided latest revisions whose authors previously relied on personal approvals. It reports potential workflow impact, not a count of blocked single operators. No production count was collected during this build.

```sql
with latest as (
  select distinct on (business_id, review_id) business_id, review_id, id, digest
  from public.review_revisions
  order by business_id, review_id, number desc
)
select count(*) as undecided_revisions_with_personal_approval
from latest v
where not exists (
  select 1 from public.review_decisions d
  where d.business_id = v.business_id and d.revision_id = v.id
)
and exists (
  select 1 from public.review_astra_reviews r
  where r.business_id = v.business_id and r.revision_id = v.id
    and r.digest = v.digest and r.verdict = 'approve'
    and r.delegation_id is null
);
```
