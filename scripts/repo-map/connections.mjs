// SPDX-License-Identifier: AGPL-3.0-only
// The connections file. Package edges come from each workspace package's
// manifest and from its source files' imports; section edges from the
// imports alone. A static import specifier is resolved to a tracked file, then
// to the package folder and the section that hold it. Test files are left
// out: they import across the whole tree and would connect everything to
// everything (see ../repo-map.md).
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { git, globMatcher, lines } from './map.mjs';

export const DEFAULT_CONNECTIONS = 'docs/map/connections.md';
const SOURCE = /\.(?:[cm]?[jt]sx?)$/u;
export const DEFAULT_TESTS = ['tests/**', '**/*.test.*', '**/*.spec.*'];
const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const DEP_KEYS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const SPECIFIERS = [
  /\b(?:import|export)\s+(?:type\s+)?[^'"`;]*?\bfrom\s*['"]([^'"\n]+)['"]/gu,
  /\bimport\s*['"]([^'"\n]+)['"]/gu,
  /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/gu,
  /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/gu,
];
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const pick = (v) =>
  typeof v === 'string' ? v : v && typeof v === 'object' ? pick(v.import ?? v.default) : null;
const list = (xs) => (xs.length > 0 ? xs.join(', ') : 'nothing');

/** The static module specifiers in a source text, block comments and comment lines removed. */
export function specifiers(text) {
  const code = text.replaceAll(/\/\*[\s\S]*?\*\//gu, '').replaceAll(/^\s*\/\/.*$/gmu, '');
  const found = new Set();
  for (const re of SPECIFIERS) for (const m of code.matchAll(re)) found.add(m[1]);
  return [...found];
}

/** The workspace folder globs: pnpm-workspace.yaml's packages, else package.json's workspaces. */
function workspaceGlobs(root) {
  try {
    const yaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
    const block = /^packages:\s*\n((?:\s+-.*\n?)+)/mu.exec(yaml);
    if (block) return [...block[1].matchAll(/-\s*['"]?([^'"\s#]+)/gu)].map((m) => m[1]);
  } catch {
    // no pnpm workspace file
  }
  try {
    const ws = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces;
    const globs = Array.isArray(ws) ? ws : ws?.packages;
    if (Array.isArray(globs)) return globs;
  } catch {
    // no readable root manifest
  }
  return null;
}

/** The workspace packages, by folder: from the workspace globs, else every manifest below the root. */
function workspacePackages(root, tracked) {
  const globs = workspaceGlobs(root);
  const matchers = globs?.map((g) => globMatcher(g.replace(/\/$/u, '')));
  const dirs = new Set();
  for (const file of tracked) {
    const parts = file.split('/');
    for (let n = 1; n < parts.length; n++) {
      const dir = parts.slice(0, n).join('/');
      if (
        matchers
          ? matchers.some((matches) => matches(dir))
          : parts.length === n + 1 && parts[n] === 'package.json'
      )
        dirs.add(dir);
    }
  }
  return [...dirs].toSorted(byText).map((dir) => {
    let manifest = {};
    try {
      manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) ?? {};
    } catch {
      // a folder with no manifest is still a package
    }
    return { dir, name: typeof manifest.name === 'string' ? manifest.name : null, manifest };
  });
}

/** The first tracked file among a path's TypeScript and JavaScript spellings. */
function resolveFile(path, files) {
  const p = posix.normalize(path);
  const stem = p.replace(/\.(?:[cm]?js|jsx)$/u, '');
  const tries = [p, ...EXTS.map((e) => stem + e), ...EXTS.map((e) => `${p}/index${e}`)];
  return tries.find((t) => files.has(t)) ?? null;
}

/** The file a workspace package import lands on, or null when none resolves. */
function entryOf(pkg, sub, files) {
  const exp = pkg.manifest.exports;
  const declared =
    typeof exp === 'string' && !sub
      ? exp
      : exp && typeof exp === 'object'
        ? pick(exp[sub ? `./${sub}` : '.'])
        : null;
  const tries = sub
    ? [declared, sub, `src/${sub}`]
    : [declared, pkg.manifest.module, pkg.manifest.main, 'src/index', 'index'];
  for (const t of tries) {
    if (typeof t !== 'string') continue;
    const hit = resolveFile(posix.join(pkg.dir, t), files);
    if (hit) return hit;
  }
  return null;
}

/** The section most of a package's files belong to, for an import no file resolves. */
function majorityOwner(pkg, tracked, owner) {
  const count = new Map();
  for (const f of tracked) {
    if (!f.startsWith(`${pkg.dir}/`)) continue;
    const o = owner(f);
    if (o && o !== 'shared') count.set(o, (count.get(o) ?? 0) + 1);
  }
  const best = [...count].toSorted((a, b) => b[1] - a[1] || byText(a[0], b[0]))[0];
  return best ? best[0] : null;
}

/** The tracked file one specifier in `file` lands on, or a package with no file resolved. */
function target(ctx, file, spec) {
  if (spec.startsWith('.'))
    return { file: resolveFile(posix.join(posix.dirname(file), spec), ctx.files) };
  const name = ctx.names.find((n) => spec === n || spec.startsWith(`${n}/`));
  if (!name) return { file: null };
  const pkg = ctx.byName.get(name);
  return { file: entryOf(pkg, spec.slice(name.length + 1), ctx.files), pkg };
}

/** The package folder that holds a file, or null. */
const packageOf = (ctx, file) => ctx.dirs.find((d) => file.startsWith(`${d}/`)) ?? null;

function addEdge(edges, from, to) {
  if (from && to && to !== 'shared' && from !== 'shared' && to !== from) edges.get(from)?.add(to);
}

/** Package and section edges from every non-test source file's imports. */
function importEdges(root, ctx) {
  for (const file of ctx.tracked) {
    if (!SOURCE.test(file) || ctx.isTest(file)) continue;
    let text;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    const fromSection = ctx.owner(file);
    const fromPkg = packageOf(ctx, file);
    for (const spec of specifiers(text)) {
      const hit = target(ctx, file, spec);
      const toSection = hit.file
        ? ctx.owner(hit.file)
        : hit.pkg && majorityOwner(hit.pkg, ctx.tracked, ctx.owner);
      addEdge(ctx.sectionEdges, fromSection, toSection);
      addEdge(ctx.packageEdges, fromPkg, hit.file ? packageOf(ctx, hit.file) : hit.pkg?.dir);
    }
  }
}

function packageLine(p, ctx) {
  for (const k of DEP_KEYS)
    for (const d of Object.keys(p.manifest[k] ?? {}))
      addEdge(ctx.packageEdges, p.dir, ctx.byName.get(d)?.dir);
  const deps = [...ctx.packageEdges.get(p.dir)].toSorted(byText).map((d) => `\`${d}\``);
  return `- \`${p.dir}\`${p.name ? ` (${p.name})` : ''} → ${list(deps)}`;
}

/** The connections file's text, generated from the tracked tree. */
export function connections(root, map, owner) {
  const tracked = lines(git(root, ['ls-files']));
  const packages = workspacePackages(root, tracked);
  const byName = new Map(packages.filter((p) => p.name).map((p) => [p.name, p]));
  const tests = (Array.isArray(map.tests) ? map.tests : DEFAULT_TESTS).map((g) => globMatcher(g));
  const ctx = {
    tracked,
    files: new Set(tracked),
    byName,
    names: [...byName.keys()].toSorted((a, b) => b.length - a.length),
    dirs: packages.map((p) => p.dir).toSorted((a, b) => b.length - a.length),
    owner,
    isTest: (f) => tests.some((matches) => matches(f)),
    sectionEdges: new Map(map.sections.map((s) => [s.id, new Set()])),
    packageEdges: new Map(packages.map((p) => [p.dir, new Set()])),
  };
  importEdges(root, ctx);
  return [
    '<!-- Generated by `repo-map connections --write`. Do not edit by hand. -->',
    '',
    '# Connections',
    '',
    'Generated from the code. `repo-map connections --check` fails a pull request when this file',
    'is out of date; `repo-map connections --write` brings it up to date. Test files are left out.',
    '',
    '## Packages',
    '',
    'Each workspace package folder (and its name) and the packages it depends on: through its',
    'manifest or through an import in its source.',
    '',
    ...packages.map((p) => packageLine(p, ctx)),
    '',
    '## Sections',
    '',
    'Each section and the sections its source files import from: relative imports and workspace',
    'package imports, resolved to files and then to the section that owns each file.',
    '',
    ...map.sections.map(
      (s) => `- ${s.id} → ${list([...ctx.sectionEdges.get(s.id)].toSorted(byText))}`,
    ),
    '',
  ].join('\n');
}

/** Compares the committed file with the code; returns the lines to print, or null when equal. */
export function staleLines(have, want) {
  if (have === want) return null;
  const haveLines = new Set(have.split('\n'));
  const wantLines = new Set(want.split('\n'));
  return [
    ...[...wantLines].filter((l) => !haveLines.has(l)).map((l) => `+ ${l}`),
    ...[...haveLines].filter((l) => !wantLines.has(l)).map((l) => `- ${l}`),
  ];
}
