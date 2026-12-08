// SPDX-License-Identifier: AGPL-3.0-only
//
// SQL that a statement runs as SQL of its own, for record-link-reads.ts
// (#2673): a PL/pgSQL function's queries (from Postgres's PL/pgSQL parser),
// a SQL function's body, a DO block, and a string constant that reads like a
// query (PL/pgSQL's EXECUTE). Each is judged as the walker judges any SQL,
// every finding placed at the statement or string that runs it.

import { parsePlPgSQLSync, parseSync } from 'libpg-query';
import {
  child,
  type Found,
  isTree,
  list,
  location,
  NAMES_TABLE,
  text,
  type Tree,
} from './record-link-tree.ts';

/** record-link-reads.ts's judgeSql, given in so the two modules do not import each other. */
export type JudgeSql = (sql: string, found: Found) => void;

/** Every query text a PL/pgSQL function's tree holds. */
function bodyQueries(tree: unknown, out: string[] = []): string[] {
  if (Array.isArray(tree)) {
    for (const item of tree) bodyQueries(item, out);
  } else if (isTree(tree)) {
    const query = text(child(tree, 'PLpgSQL_expr'), 'query');
    if (query !== undefined) out.push(query);
    for (const value of Object.values(tree)) bodyQueries(value, out);
  }
  return out;
}

const parses = (sql: string): boolean => {
  try {
    parseSync(sql);
    return true;
  } catch {
    return false;
  }
};

/**
 * Each query a PL/pgSQL function runs, judged. The parser gives some as
 * expressions (`exists (...)`, `v := (...)`); those are read as the select
 * PL/pgSQL runs them as.
 */
function judgeFunction(create: string, judge: JudgeSql, found: (why: string) => void): void {
  let queries: string[];
  try {
    queries = bodyQueries(parsePlPgSQLSync(create));
  } catch {
    found('a PL/pgSQL body that does not parse');
    return;
  }
  for (const query of queries.filter((each) => NAMES_TABLE.test(each))) {
    const value = query.replace(/^\s*[\w.]+\s*:=/u, '');
    const sql = [query, `select ${value}`].find((each) => parses(each));
    if (sql === undefined) found('a PL/pgSQL query that does not parse');
    else judge(sql, (_byte, why) => found(why));
  }
}

/** A dollar quote no text of the body uses. */
function quoteFor(body: string): string {
  let tag = 'body';
  while (body.includes(`$${tag}$`)) tag += '_';
  return `$${tag}$`;
}

/** One statement of a SQL text: where it starts, and its own text. */
export interface Statement {
  readonly start: number;
  readonly text: string;
}

/** A function a statement creates: its language and body. */
function created(node: Tree): { language: string | undefined; body: string | undefined } {
  const options = list(child(node, 'CreateFunctionStmt'), 'options').map((each) =>
    child(each, 'DefElem'),
  );
  const option = (name: string): unknown =>
    options.find((each) => text(each, 'defname') === name)?.['arg'];
  return {
    language: text(child(option('language'), 'String'), 'sval'),
    body: text(child(list(child(option('as'), 'List'), 'items')[0], 'String'), 'sval'),
  };
}

/** Judge the function bodies, blocks and strings a node runs as SQL of their own. */
export function judgeRun(node: Tree, statement: Statement, judge: JudgeSql, found: Found): void {
  const { language, body } = created(node);
  if (body !== undefined && NAMES_TABLE.test(body)) {
    if (language === 'plpgsql') {
      judgeFunction(statement.text, judge, (why) => found(statement.start, why));
    } else if (language === 'sql') {
      judge(body, (_byte, why) => found(statement.start, why));
    } else {
      found(statement.start, `a ${language ?? 'unnamed'} function body this reader does not read`);
    }
  }
  const run = child(list(child(node, 'DoStmt'), 'args')[0], 'DefElem');
  const block = text(child(run?.['arg'], 'String'), 'sval');
  if (block !== undefined && NAMES_TABLE.test(block)) {
    const quote = quoteFor(block);
    const create = `create function pg_temp.block() returns void language plpgsql as ${quote}${block}${quote}`;
    judgeFunction(create, judge, (why) => found(statement.start, why));
  }
  const constant = child(node, 'A_Const');
  const value = text(child(constant, 'sval'), 'sval');
  if (value !== undefined && NAMES_TABLE.test(value) && /\b(?:from|join)\b/iu.test(value)) {
    judge(value, (_byte, why) => found(location(constant), `a string run as SQL ${why}`));
  }
}
