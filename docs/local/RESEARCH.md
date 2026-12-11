# Research provider boundary

Research is being built on fakes. No live Brave or model request was made for
this slice, no credential was loaded from Bitwarden and no service was changed.
The worker has no research tool yet. The pinned instructions, durable monthly
pot and client-detail check are separate tickets, #1673, #1674 and #1675.

`callResearch` in `packages/core-custody/src/broker-research.ts` accepts two
catalogued operations, `research.search` and `research.context`. Both use
`api.search.brave.com`, through custody's process alone, with no redirect.
Each declares all twelve facts. Price is USD 5 per 1,000 requests, represented
as 5,000 millionths of a dollar per request. The required reservation callback
belongs to the server's business and run. It must commit the hold before it
answers true. This boundary has no default pot, no in-memory spending counter
and no worker command. #1674 supplies the durable allowance behind that port.
A sent request keeps its hold when the answer cannot be trusted.

Custody holds the `brave` entry and sends its value in `X-Subscription-Token`.
The broker holds the entry's name only. `researchDestination()` supplies the
fixed destination and routes. Other hosts, extra paths and arbitrary headers
are refused. Tests replace only the origin with an HTTP loopback fake.

The accepted provider dialect is deliberately narrow. Web search returns
`web.results`, at most ten rows of `title`, `url` and `description`. LLM Context
returns `grounding.generic` rows with `title`, `url` and `snippets`, an empty
`grounding.map`, and `sources` metadata with `title`, `hostname`, optional
`age` and `snippet`. Unknown fields refuse the whole answer. Custody reads at
most 262,144 bytes, validates the dialect and checks for credential echoes
before returning a numbered list. No provider text is recorded by the broker.
The context result, including its numbered metadata, is bounded to one UTF-8
byte per requested token, a conservative limit independent of Brave's estimate.

Brave's [web search documentation](https://api-dashboard.search.brave.com/documentation/services/web-search)
and [LLM Context documentation](https://api-dashboard.search.brave.com/documentation/services/llm-context)
were read on 11 December 2026. LLM Context grounds a query. It does not fetch a
source URL supplied by the agent. The later run's read tool must use this
query contract and bind citations to returned sources. Richer provider fields
need an explicit schema extension before a live trial. Fakes prove this
boundary only, not compatibility with a live account or its current response.

Both answers carry `source: outside` and `dataClass: web_text`. The broker
requires a local model route before it reserves. The model data rule also
keeps `web_text` local even when the owner has a cloud subscription.

## M5 preparation, kept off

The existing owner-only loader accepts `brave` as an entry. A future authorised
operator step can pipe the password manager item named
`Brave Search - Agents Key` into `scripts/m5/site-custody.ts load --entry brave
--file <owner-only credential file>`. The value comes through standard input,
never an argument or a log. This build does not run that step.

The custody relay alone may opt into `OPS_EGRESS_RESEARCH=brave`. Its allow-list
then adds exactly `api.search.brave.com:443`. Leave the flag unset on workers
and other units. Their destinations stay as configured. This slice adds the
configuration support only and changes no running M5 addresses.

## Proofs

Run the provider boundary and catalogue proofs with:

```sh
pnpm exec vitest run tests/custody/research-through-brave.test.ts tests/custody/research-boundaries.test.ts --maxWorkers=2
pnpm exec vitest run tests/ci/research-egress.test.ts --maxWorkers=2
```

They use a fake on loopback and custody's real child process. They cover
numbering, header custody, strict schemas, byte and token limits, redirects,
secret echoes, reservation order, refusals before reservation, local routing,
the owner-only load and the M5 allow-list opt-in. They do not start a model.

The research echo check searches a finite set of credential-prefix states.
Unlike custody's four-field checker, it never enumerates permutations of the
result fields. It checks raw, base64 and percent-decoded readings, including
percent escapes split across fields. It conservatively allows a field to be
reused while checking reconstruction, so it may withhold an answer whose
pieces cannot actually be used that many times. This keeps the full ten-row
answer bounded without releasing a reconstructable key.
