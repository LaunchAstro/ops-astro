// SPDX-License-Identifier: AGPL-3.0-only
// `pnpm type:census`: every text style in the product on the declared scale (MP-1-4).
//
// The scale is the 23 `--type-<name>` styles the token file declares, each a
// `font` shorthand with `--type-<name>-tracking` and `--type-<name>-case`
// beside it (TOKENS.md DS-TOK-107 to 129). A rule sets text in one way only:
//
//   font: var(--type-<name>);
//   letter-spacing: var(--type-<name>-tracking);
//   text-transform: var(--type-<name>-case);
//
// all three together, so nothing leaks in from a parent; or `inherit`, for form
// controls. Any other size, weight, family, line height, tracking or case is
// refused, unless its rule carries a marker naming the ruling that keeps it:
//
//   /* type-exception DR-6: the run hero's mono 20 number */
//
// Component files may not style text inline or through SVG font attributes.
// The census counts the rules drawing each style: 20 or fewer beyond the three
// figure sizes (`--type-num-*`), and every exception listed with its ruling.
//
//   node scripts/type-census.mjs [--json] [--tokens <file>] [--css <file>]... [--tsx <file>]...

import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import generate from 'css-tree/generator';
import parse from 'css-tree/parser';
import { ident } from 'css-tree/utils';
import walk from 'css-tree/walker';

const root = fileURLToPath(new URL('..', import.meta.url));
const STYLES = `${root}packages/ui/src/styles`;
const DEFAULT_TOKENS = `${STYLES}/1-tokens.css`;
const DEFAULT_CSS = [STYLES, `${root}apps/web/src/styles`];
const DEFAULT_TSX = [`${root}packages/ui/src`, `${root}apps/web/src`];

const TEXT = new Set([
  'font',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-transform',
]);
/** Conditional blocks hold style rules; keyframes hold animated declarations. */
const CONDITIONAL = new Set(['media', 'supports', 'container', 'layer', 'scope', 'starting-style']);
const NUMBER = /^--type-num-/u;
const RULING = /^type-exception\s+(R\d+|DR-\d+|DS-[A-Z]+-\d+)\s*:\s*\S/u;
const LIMIT = 20;

const KEYFRAMES = new Set(['keyframes', '-webkit-keyframes']);
const normal = (text) => text.replaceAll(/\s+/gu, ' ').trim();
const decoded = (name) => ident.decode(name).toLowerCase();
const inside = (at, node) => at >= node.loc.start.offset && at < node.loc.end.offset;

/** Parse CSS before selecting rules, refusing any recovery that would conceal source. */
function checkedSheet(css, file) {
  const comments = [];
  const fail = (line, message) => {
    throw new Error(`${file}:${line}: ${message}`);
  };
  const ast = parse(css, {
    positions: true,
    onComment: (value, loc) => comments.push({ value: value.trim(), at: loc.start.offset }),
    onParseError: (error) => fail(error.line, error.message),
  });
  walk(ast, (node) => {
    if (node.type === 'Block' || node.type === 'StyleSheet')
      node.children.forEach((child) => {
        if (child.type === 'Raw') fail(child.loc.start.line, 'unreadable CSS');
      });
    if (
      node.type === 'Declaration' &&
      typeof node.important === 'string' &&
      decoded(node.important) !== 'important'
    )
      fail(node.loc.start.line, 'invalid priority');
  });
  return { ast, comments };
}

/** Applicable rules and their own comments, with ignored keyframe priorities removed. */
export function parseSheet(css, file = 'stylesheet') {
  const { ast, comments } = checkedSheet(css, file);
  const rules = [];
  const source = (node) => normal(css.slice(node.loc.start.offset, node.loc.end.offset));
  const visit = (children, context = '', keyframe = false) => {
    children.forEach((node) => {
      if (node.type === 'Atrule' && node.block !== null) {
        const name = decoded(node.name);
        if (CONDITIONAL.has(name) || KEYFRAMES.has(name))
          visit(
            node.block.children,
            `${context}@${node.name} ${node.prelude ? source(node.prelude) : ''} `,
            KEYFRAMES.has(name),
          );
      } else if (node.type === 'Rule') {
        const decls = [];
        const nested = [];
        node.block.children.forEach((child) => {
          if (child.type !== 'Declaration') {
            nested.push(child);
            return;
          }
          const important = child.important !== false;
          // Important declarations never participate in a CSS keyframe.
          if (keyframe && important) return;
          const prop = ident.decode(child.property);
          decls.push({
            prop: prop.startsWith('--') ? prop : prop.toLowerCase(),
            value: normal(generate(child.value)),
            important,
          });
        });
        const ownComments = comments
          .filter(({ at }) => inside(at, node.block) && !nested.some((child) => inside(at, child)))
          .map(({ value }) => value);
        rules.push({ selector: source(node.prelude), context, decls, comments: ownComments });
        visit(nested, context);
      }
    });
  };
  visit(ast.children);
  return rules;
}

/** The styles a token file declares: `--type-<name>` in its `:root` blocks, with their companions. */
export function declaredStyles(tokensCss, file = 'tokens') {
  const names = new Set();
  for (const rule of parseSheet(tokensCss, file)) {
    if (rule.selector !== ':root' || rule.context !== '') continue;
    for (const { prop } of rule.decls) if (prop.startsWith('--type-')) names.add(prop);
  }
  const styles = [...names].filter((name) => !/-(tracking|case)$/u.test(name));
  const missing = styles.flatMap((name) =>
    ['tracking', 'case']
      .filter((part) => !names.has(`${name}-${part}`))
      .map((part) => `${name}: no ${name}-${part} declared beside it`),
  );
  return { styles, missing };
}

/**
 * A rule's font: `inherit` with its companions, or one declared type style
 * with its tracking and case set to that style's own. Marks what it accounts
 * for, records what is wrong, and returns the style it drew, if any.
 */
function fontOf(value, declared, accounted, violations, where) {
  const font = value('font');
  if (font === 'inherit') {
    accounted.add('font');
    for (const prop of ['letter-spacing', 'text-transform'])
      if (value(prop) === 'inherit' || value(prop) === undefined) accounted.add(prop);
    return;
  }
  const name = /^var\(\s*(--type-[a-z0-9-]+)\s*\)$/u.exec(font ?? '')?.[1];
  // Any other font is a stray: refused, or listed under the ruling that keeps it.
  if (name === undefined || !declared.includes(name)) return;
  accounted.add('font');
  for (const [prop, part] of [
    ['letter-spacing', 'tracking'],
    ['text-transform', 'case'],
  ]) {
    if (value(prop) === `var(${name}-${part})`) accounted.add(prop);
    else if (value(prop) === undefined)
      violations.push(`${where}: ${name} without ${prop}: var(${name}-${part})`);
  }
  return name;
}

/** One sheet's rules against the declared styles: what each rule draws, its exception and its strays. */
function censusSheet(file, css, declared) {
  const used = [];
  const exceptions = [];
  const violations = [];
  for (const rule of parseSheet(css, file)) {
    const where = `${file}: ${rule.context}${rule.selector}`;
    const text = rule.decls.filter(({ prop }) => TEXT.has(prop));
    const markers = rule.comments.filter((comment) => /^type-exception\b/u.test(comment));
    const ruling = markers.map((marker) => RULING.exec(marker)?.[1]).find(Boolean);
    for (const marker of markers)
      if (!RULING.test(marker)) violations.push(`${where}: exception marker names no ruling`);
    // The declaration the cascade applies: the last important one, else the last.
    const value = (prop) => {
      const set = text.filter((decl) => decl.prop === prop);
      return (set.findLast((decl) => decl.important) ?? set.at(-1))?.value;
    };
    const accounted = new Set();
    const name = fontOf(value, declared, accounted, violations, where);
    if (name !== undefined) used.push(name);
    const strays = text.filter(({ prop }) => !accounted.has(prop));
    if (ruling !== undefined && strays.length > 0) {
      exceptions.push({
        file,
        selector: rule.selector,
        ruling,
        overrides: strays.map(({ prop, value: v }) => `${prop}: ${v}`),
      });
    } else {
      if (ruling !== undefined)
        violations.push(`${where}: exception marker on a rule with no override`);
      for (const { prop, value: v } of strays)
        violations.push(`${where}: ${prop}: ${v} is not a declared type style`);
    }
  }
  return { used, exceptions, violations };
}

/** Text styled from a component file: inline style keys and SVG font attributes. */
const INLINE =
  /(?<![\w-])(fontSize|fontWeight|fontFamily|lineHeight|letterSpacing|textTransform|font-size|font-weight|font-family|line-height|letter-spacing|text-transform)\s*[:=]|['"](font|font-size|font-weight|font-family|line-height|letter-spacing|text-transform|fontSize|fontWeight|fontFamily|lineHeight|letterSpacing|textTransform)['"]\s*:|(?<=[{,]\s*)font\s*:/gu;

/** A string, kept whole so `//` inside one is no comment, or a comment, dropped. */
const STRING_OR_COMMENT =
  /(['"])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|[^\\`])*`|\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gmu;

function censusComponent(file, source) {
  const code = source.replaceAll(STRING_OR_COMMENT, (match) =>
    match.startsWith('/') ? '' : match,
  );
  return [...code.matchAll(INLINE)].map(
    (match) => `${file}: text styled inline (${match[0].replace(/\s*[:=]$/u, '')})`,
  );
}

/** The census over the given sheets and component files. */
export function census({ tokens, css, tsx }) {
  const { styles: declared, missing } = declaredStyles(readFileSync(tokens, 'utf8'), tokens);
  const used = {};
  const exceptions = [];
  const violations = [...missing];
  for (const path of css) {
    const file = relative(root, path);
    const sheet = censusSheet(file, readFileSync(path, 'utf8'), declared);
    for (const name of sheet.used) used[name] = (used[name] ?? 0) + 1;
    exceptions.push(...sheet.exceptions);
    violations.push(...sheet.violations);
  }
  for (const path of tsx)
    violations.push(...censusComponent(relative(root, path), readFileSync(path, 'utf8')));
  const aboveTwenty = declared.filter((name) => NUMBER.test(name));
  for (const [what, names] of [
    ['declared', declared],
    ['drawn', Object.keys(used)],
  ]) {
    const beyond = names.filter((name) => !NUMBER.test(name));
    if (beyond.length > LIMIT)
      violations.push(
        `${String(beyond.length)} styles ${what} beyond the figure sizes (limit ${String(LIMIT)})`,
      );
  }
  const unused = declared.filter((name) => used[name] === undefined);
  return { declared, used, unused, aboveTwenty, exceptions, violations };
}

/** Every file under `dir` (recursively) whose name ends in one of `endings`. */
const files = (dir, endings) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && endings.some((ending) => entry.name.endsWith(ending)))
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();

// The entry point by real path, so a checkout under a space or reached through a link still runs.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  const args = process.argv.slice(2);
  const all = (flag) => args.flatMap((arg, at) => (arg === flag ? [args[at + 1]] : []));
  const css = all('--css');
  const tsx = all('--tsx');
  // Named files alone when any is named, sheet or component; else the product's.
  const named = css.length > 0 || tsx.length > 0;
  const result = census({
    tokens: all('--tokens')[0] ?? DEFAULT_TOKENS,
    css: named ? css : DEFAULT_CSS.flatMap((dir) => files(dir, ['.css'])),
    tsx: named ? tsx : DEFAULT_TSX.flatMap((dir) => files(dir, ['.ts', '.tsx'])),
  });
  for (const line of result.violations) console.error(`type census: ${line}`);
  if (args.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    const drawn = Object.keys(result.used);
    console.log(
      `type census: ${String(drawn.length)} of ${String(result.declared.length)} styles drawn, ` +
        `${String(drawn.filter((name) => !NUMBER.test(name)).length)} beyond the figure sizes; ` +
        `${String(result.exceptions.length)} listed exceptions`,
    );
    for (const e of result.exceptions)
      console.log(`  exception ${e.ruling}: ${e.file} ${e.selector} (${e.overrides.join('; ')})`);
  }
  if (result.violations.length > 0) process.exit(1);
}
