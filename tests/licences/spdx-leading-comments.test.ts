// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'spdx-leading-'));
const checker = resolve('scripts/spdx-check.mjs');
const marker = 'SPDX-License-Identifier: AGPL-3.0-only';
beforeAll(() => execFileSync('git', ['init', '-q', root]));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function check(file: string, source: string, status: number) {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, source);
  try {
    const result = spawnSync(process.execPath, [checker, root], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(status);
    if (status === 1) expect(result.stderr).toContain(file);
  } finally {
    rmSync(target);
  }
}

it.each([
  ['JS line comment', 'a.js', `// ${marker}\nexport {};`, 0],
  ['TS block comment', 'a.ts', `/* ${marker} */\nexport {};`, 0],
  ['JS multiline block', 'a.mjs', `/**\n * ${marker}\n */\nexport {};`, 0],
  ['JS shebang', 'a.cjs', `#!/usr/bin/env node\n// ${marker}\n`, 0],
  ['Python comment', 'a.py', `# ${marker}\npass`, 0],
  ['shell shebang', 'a.sh', `#!/bin/sh\n# ${marker}\nexit 0`, 0],
  ['hook comment', '.husky/pre-test', `#!/bin/sh\n# ${marker}\nexit 0`, 0],
  ['SQL comment', 'a.sql', `-- ${marker}\nselect 1;`, 0],
  ['SQL block comment', 'a.sql', `/* ${marker} */\nselect 1;`, 0],
  ['SQL nested comment', 'a.sql', `/* outer /* nested */\n * ${marker}\n */`, 0],
  ['JS template string', 'a.ts', `const value = \`\n// ${marker}\n\`;`, 1],
  ['Python multiline string', 'a.py', `value = """\n# ${marker}\n"""`, 1],
  ['shell multiline string', 'a.sh', `value='\n# ${marker}\n'`, 1],
  ['SQL string', 'a.sql', `select '\n-- ${marker}\n';`, 1],
  ['JS code before comment', 'a.ts', `export {};\n// ${marker}\n`, 1],
  ['JS code between comments', 'a.ts', `/* notice */ const x = 1; /*\n * ${marker}\n */`, 1],
  ['JS decrement syntax', 'a.ts', `-- ${marker}\n`, 1],
  ['Python slash syntax', 'a.py', `// ${marker}\n`, 1],
  ['SQL hash syntax', 'a.sql', `# ${marker}\n`, 1],
  ['duplicate comment headers', 'a.ts', `// ${marker}\n/* ${marker} */`, 1],
  ['wrong licence', 'a.ts', '// SPDX-License-Identifier: MIT\n', 1],
  ['unterminated block', 'a.ts', `/*\n// ${marker}\n`, 1],
  ['line-six header', 'a.ts', `\n\n\n\n\n// ${marker}\n`, 0],
  ['line-seven header', 'a.ts', `\n\n\n\n\n\n// ${marker}\n`, 1],
] as const)('checks %s as source syntax', (_name, file, source, status) => {
  check(file, source, status);
});

it.each(['\n', '\r\n', '\r', '\u2028', '\u2029'])(
  'counts JavaScript source lines separated by %j',
  (ending) => {
    check('a.ts', ending.repeat(5) + `// ${marker}${ending}`, 0);
    check('a.ts', ending.repeat(6) + `// ${marker}${ending}`, 1);
  },
);

it.each(['\n', '\r\n', '\r'])('counts Python and SQL physical lines with %j', (ending) => {
  check('a.py', ending.repeat(5) + `# ${marker}${ending}`, 0);
  check('a.py', ending.repeat(6) + `# ${marker}${ending}`, 1);
  check('a.sql', ending.repeat(6) + `-- ${marker}${ending}`, 1);
});

it.each(['\u2028', '\u2029'])('keeps %j inside a Python comment', (separator) => {
  check('a.py', `# notice${separator}# ${marker}\npass`, 1);
  check('a.py', `# notice${separator.repeat(8)}\n# ${marker}\npass`, 0);
});

it.each(['a.sh', '.husky/pre-test'])('counts only LF as a source line in %s', (file) => {
  check(file, `# notice\r# ${marker}\nexit 0`, 1);
  check(file, `# notice${'\r'.repeat(8)}\n# ${marker}\nexit 0`, 0);
  check(file, '\n'.repeat(6) + `# ${marker}\nexit 0`, 1);
});
