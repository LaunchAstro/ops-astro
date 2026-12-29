// SPDX-License-Identifier: AGPL-3.0-only
// Structural dependency rules, checked.
//
// Item 9 of the PG0 product ticket. The rules are the ones that are true of
// this tree today and that a person would otherwise have to notice in review.
//
// Read scripts/deps-cruise.mjs before changing the scope below. This
// configuration is run through that script and not through `depcruise`
// directly, because dependency-cruiser 18.4.0 exits 0 after cruising nothing
// at all, and a gate that passes when it read no files is not a gate.
//
// `parser: 'swc'` is load-bearing. dependency-cruiser 18.4.0 supports
// `typescript >=2.0.0 <7.0.0` and this tree pins typescript 7.0.2, so its
// default TypeScript path reads no .ts file here and says nothing about it.
// @swc/core parses TypeScript without the TypeScript compiler, so the whole
// configured tree is read, and a file it cannot parse stops the cruise with
// an error rather than being skipped.

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'A cycle has no entry point, so it cannot be read, tested or replaced one part ' +
        'at a time. Break it with a module both sides depend on.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-scripts-to-tests',
      severity: 'error',
      comment:
        'The checks are what the tests are run against. A check that imports a test ' +
        'fixture proves the fixture, not the tree.',
      from: { path: '^scripts/' },
      to: { path: '^tests/' },
    },
    {
      name: 'no-orphan-checks',
      severity: 'error',
      comment:
        'Every module under scripts/ is either reachable from another module or is run ' +
        'by a pnpm script. One that is neither is dead code wearing a gate badge.',
      from: { path: '^scripts/.+\\.mjs$', orphan: true },
      to: {},
    },
    {
      name: 'layer-records-is-the-bottom',
      severity: 'error',
      comment:
        'The packages are layered: records at the bottom, the runtime on it, the command ' +
        'package on both, and the apps on top. The wire contract and the payload digest are ' +
        'leaves beside them. Records imports none of the others.',
      from: { path: '^packages/core-records/' },
      to: { path: '^packages/core-(runtime|commands|wire|digest)/' },
    },
    {
      name: 'layer-runtime-below-commands',
      severity: 'error',
      comment: 'The runtime sits under the command package and never imports it.',
      from: { path: '^packages/core-runtime/' },
      to: { path: '^packages/core-commands/' },
    },
    {
      name: 'layer-wire-and-digest-are-leaves',
      severity: 'error',
      comment:
        'The web and the command line load the wire contract and the digest, so neither ' +
        'may reach the runtime or the command package. The wire contract takes records ' +
        'types only; the digest imports nothing of the product.',
      from: { path: '^packages/core-(wire|digest)/' },
      to: { path: '^packages/core-(runtime|commands)/' },
    },
    {
      name: 'layer-digest-imports-no-package',
      severity: 'error',
      comment: 'The digest is a leaf: it imports no other package.',
      from: { path: '^packages/core-digest/' },
      to: { path: '^packages/', pathNot: '^packages/core-digest/' },
    },
    {
      name: 'sandbox-imports-no-package',
      severity: 'error',
      comment:
        "The sandbox's grammars decide what reaches the Docker daemon, so they read only " +
        'their own modules: no record, credential or connector code can widen them.',
      from: { path: '^packages/core-sandbox/' },
      to: { path: '^packages/', pathNot: '^packages/core-sandbox/' },
    },
    {
      name: 'custody-process-imports-no-package',
      severity: 'error',
      comment:
        "Custody's process holds every provider credential, so adapter, connector and " +
        'database code never load in it (AW-01): its entry and every module it runs on ' +
        'import no other package.',
      from: {
        path: '^packages/core-custody/src/(custody-main|custody-request|custody-plan|egress|egress-answer|egress-lookup|egress-routes|object-xml|object-answers|object-signature|object-send|object-message|object-call|object-operands|credentials|secret-spellings|redaction|research-destination|research-echo|brave-answer|stream-decode|carry-rule|plan-answer|json-depth|plan-words|plan-fragments|plan-shape|plan-token|plan-token-production|plan-unsent|token-file|token-lock|token-refresh)\\.ts$',
      },
      to: { path: '^packages/', pathNot: '^packages/core-custody/' },
    },
    {
      name: 'connectors-take-the-digest-only',
      severity: 'error',
      comment:
        'Provider operations say what a call is, what it may carry and to where. They hold ' +
        'no credential and take the payload digest and nothing else of the product, so no ' +
        'path from them reaches a record, a grant or a command.',
      from: { path: '^packages/core-connectors/' },
      to: { path: '^packages/', pathNot: '^packages/core-(connectors|digest)/' },
    },
    {
      name: 'index-only',
      severity: 'error',
      comment:
        "An app or package enters another package only through that package's index.ts, " +
        'stylesheets included, with two exceptions: custody also has agent.ts, its carriage, ' +
        "seals and custody's process alone, because the model agent must hold no database and " +
        "custody's index reaches it through the broker, and media-gate.ts, the store calls alone, " +
        "for the hosted media gate and the same reason. The web's brand voice questionnaire " +
        'also enters the voice definition, its rules and the Scaling Roadmap score directly: all ' +
        'three are pure, and the records ' +
        "package's index reaches the database. Tests and scripts prove modules, not " +
        'the interface, and may reach in. The commands also have login-jobs.ts, the four ' +
        "settlements of the hosted auth-admin function: the commands' index loads names " +
        "Supabase's runtime does not have (#4014).",
      from: { path: '^((?:apps|packages)/[^/]+)/' },
      to: {
        path: '^packages/[^/]+/src/',
        pathNot: [
          '^$1/',
          '^packages/[^/]+/src/index\\.ts$',
          '^packages/core-custody/src/agent\\.ts$',
          '^packages/core-custody/src/media-gate\\.ts$',
          '^packages/core-records/src/site/locate\\.ts$',
          '^packages/core-records/src/voice/(definition|rules|roadmap-score)\\.ts$',
          '^packages/core-commands/src/login-jobs\\.ts$',
        ],
      },
    },
    {
      name: 'media-gate-takes-its-entry-only',
      severity: 'error',
      comment:
        "#4003: the hosted media gate holds the file store's key, so it loads its own files, " +
        "custody's entry for it and Node's crypto, and nothing else: no package from outside, " +
        'no database, no socket. scripts/build-media-gate.mjs holds the built file to the same.',
      from: { path: '^apps/media-gate/' },
      to: {
        pathNot: [
          '^apps/media-gate/',
          '^packages/core-custody/src/media-gate\\.ts$',
          '^(node:)?crypto$',
        ],
      },
    },
    {
      name: 'media-gate-entry-imports-no-package',
      severity: 'error',
      comment: "#4003: custody's entry for the media gate reaches no other package.",
      from: { path: '^packages/core-custody/src/(media-gate|custody-object)\\.ts$' },
      to: { path: '^(apps|packages)/', pathNot: '^packages/core-custody/src/' },
    },
    {
      name: 'locate-writes-are-the-runners',
      severity: 'error',
      comment:
        "#1693: the locate's pin, stamp and supersede add facts the site runner read through " +
        'custody, and only the runner may vouch for a version. `core-records/src/site/locate.ts` ' +
        'is in no index; the site runner alone imports it, by path. Tests may reach in.',
      from: {
        pathNot: ['^apps/site-runner/', '^tests/', '^packages/core-records/src/site/locate\\.ts$'],
      },
      to: { path: '^packages/core-records/src/site/locate\\.ts$' },
    },
    {
      name: 'worker-holds-no-database',
      severity: 'error',
      comment:
        'The worker is a client of the API and never connects (T2b, spike RN-04): neither it ' +
        'nor the command-line client it posts through imports a database package, the API or ' +
        'a Postgres driver. tests/worker/worker-boundary.test.ts walks the whole graph. The ' +
        "model agent and custody's agent entry hold the same line " +
        '(tests/worker/model-agent-boundary.test.ts).',
      from: {
        path: '^(apps/(worker/|model-agent/|cli/client\\.ts$)|packages/core-custody/src/agent\\.ts$)',
      },
      to: {
        path: ['^packages/core-(records|runtime|commands)/', '^apps/api/', '(^|/)(postgres|pg)/'],
      },
    },
    {
      name: 'pre-review-attribution-stays-in-its-read',
      severity: 'error',
      comment:
        'AW-04: attribution by digest is pre-review. It may floor a declaration of reach and ' +
        'nothing else, so no evaluation set, promotion input or conformance claim takes it: ' +
        'only its catalogue row loads the read.',
      from: {
        path: '^(apps|packages)/',
        pathNot: '^packages/core-commands/src/reads/(attribution|catalogue)\\.ts$',
      },
      to: { path: '^packages/core-commands/src/reads/attribution\\.ts$' },
    },
    {
      name: 'shippable-never-reaches-tests',
      severity: 'error',
      comment:
        'Test fixtures, the declining usage reporter first (specification 12.3), are for a ' +
        'test build only. Nothing under apps/ or packages/ imports from tests/.',
      from: { path: '^(apps|packages)/' },
      to: { path: '^tests/' },
    },
    {
      name: 'fixture-reporter-is-test-only',
      severity: 'error',
      comment:
        'T3b: the second, independent barrier. The declining usage reporter drives ' +
        'liability_unknown in tests, so it is named on its own: only a module under tests/ ' +
        'may import it, and relaxing the rule above does not open it. ' +
        'tests/runtime/t3b-shipped-graph.test.ts deletes that rule and plants the import.',
      from: { pathNot: '^tests/' },
      to: { path: '^tests/support/declining-reporter\\.ts$' },
    },
    {
      name: 'no-unresolvable',
      severity: 'error',
      comment: 'An import that does not resolve is a module that was never read.',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    parser: 'swc',
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      mainFields: ['module', 'main'],
    },
    exclude: { path: '(^|/)node_modules/' },
    // The orphan rule needs the pnpm scripts' entry points to count as reachable.
    // They are, because every one of them is named in package.json and the
    // runner passes them in as cruise targets.
    reporterOptions: { text: { highlightFocused: true } },
  },
};
