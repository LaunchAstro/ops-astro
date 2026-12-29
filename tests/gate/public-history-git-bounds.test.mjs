// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { firstPushFixture, installHook, source } from './first-push-fixture.mjs';

const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
const reader = pathToFileURL(join(source, 'scripts/history-objects.mjs')).href;
const sentinel = 'withheld-fixture-material';

function cleanOwnedPids(t, pidFile) {
  t.after(() => {
    if (!existsSync(pidFile)) return;
    for (const pid of readFileSync(pidFile, 'utf8').trim().split('\n').map(Number)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  });
}

// The stop is asked for before the reader answers, but the system carries it out and
// clears the process away a moment later, longer on a busy machine (#3729). So this
// looks again until each one has ended. One that has ended and waits to be cleared is
// a `Z` to ps. The planted ones never end by themselves, so one left running is named,
// and ended here: the fixture's folder, with their numbers in it, goes before `cleanOwnedPids`.
const ENDED_WITHIN_MS = 5000;
function leftRunning(pids) {
  const until = Date.now() + ENDED_WITHIN_MS;
  for (;;) {
    const running = pids.filter((pid) => {
      const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
      return !/^(Z|$)/u.test(stdout.trim());
    });
    if (running.length === 0) return running;
    if (Date.now() > until) {
      for (const pid of running) process.kill(pid, 'SIGKILL');
      return running;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

function fault(t, root, mode, baseline) {
  const bin = join(root, 'fault-bin');
  mkdirSync(bin);
  const pidFile = join(root, 'owned-pids');
  writeFileSync(
    join(bin, 'git'),
    `#!${process.execPath}
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--no-replace-objects' && (${JSON.stringify(mode)} === 'legacy-baseline' ? args.includes('refs/remotes/origin/main^{commit}') : ${JSON.stringify(mode)}.startsWith('baseline') ? args.includes('cat-file') && args.includes('-t') && args.at(-1) === ${JSON.stringify(baseline ?? null)} : args.includes('--is-shallow-repository'))) {
  appendFileSync(${JSON.stringify(pidFile)}, process.pid + '\\n');
  if (${JSON.stringify(mode)} === 'baseline-failed') { process.stderr.write(${JSON.stringify(sentinel)}); process.exit(1); }
  if (${JSON.stringify(mode)} === 'pipes') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 1, 2] });
    appendFileSync(${JSON.stringify(pidFile)}, child.pid + '\\n');
    child.unref();
    process.exit(0);
  }
  if (${JSON.stringify(mode)} === 'size') { process.stdout.write('x'.repeat(8192)); }
  else if (${JSON.stringify(mode)} === 'stderr-size') { process.stderr.write(${JSON.stringify(sentinel)}.repeat(8192)); }
  else if (${JSON.stringify(mode)} === 'slow') {
    setTimeout(() => { process.stdout.write('false\\n'); }, 80);
  } else { process.stderr.write(${JSON.stringify(sentinel)}); setInterval(() => {}, 1000); }
} else {
  const child = spawn(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 1));
}
`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  // Git prepends its exec directory before running hooks. Restore this fixture's
  // fault PATH inside Node so the public checker, rather than the hook, stalls.
  writeFileSync(
    join(bin, 'node'),
    `#!/bin/sh\nPATH='${bin}':"$PATH"\nexport PATH\nexec '${process.execPath}' "$@"\n`,
  );
  chmodSync(join(bin, 'node'), 0o755);
  cleanOwnedPids(t, pidFile);
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HISTORY_GIT_TIMEOUT_MS: '1500' },
    pidFile,
  };
}

for (const mode of ['blocked', 'pipes']) {
  test(`a ${mode} Git read returns a content-free operation diagnostic and cleans its tree`, (t) => {
    const f = firstPushFixture(t, { hooked: false });
    const { env, pidFile } = fault(t, f.scratch, mode);
    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { historyReader } from ${JSON.stringify(reader)};
      try { historyReader(${JSON.stringify(f.repo)}); process.exitCode = 2; }
      catch (error) { console.error(error.message); process.exitCode = 1; }
    `,
      ],
      { env, encoding: 'utf8', timeout: 7000 },
    );
    assert.equal(result.error, undefined, 'the reader must enforce its own deadline');
    assert.equal(result.status, 1);
    assert.ok(Date.now() - started < 6000);
    assert.equal(result.stderr.trim(), 'history Git rev-parse timed out');
    assert.ok(!result.stderr.includes(sentinel));
    const pids = readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
    assert.equal(pids.length, mode === 'pipes' ? 2 : 1, 'the injected process must have started');
    assert.deepEqual(leftRunning(pids), [], 'a stopped Git read is still running');
  });
}

test('a slow Git read within its deadline passes', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  const { env } = fault(t, f.scratch, 'slow');
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { historyReader } from ${JSON.stringify(reader)};
    historyReader(${JSON.stringify(f.repo)});
  `,
    ],
    { env, encoding: 'utf8', timeout: 7000 },
  );
  assert.equal(result.status, 0, result.stderr);
});

for (const mode of ['size', 'stderr-size']) {
  test(`Git ${mode} output exceeding the configured size is refused`, (t) => {
    const f = firstPushFixture(t, { hooked: false });
    const { env } = fault(t, f.scratch, mode);
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { historyReader } from ${JSON.stringify(reader)};
    try { historyReader(${JSON.stringify(f.repo)}); process.exitCode = 2; }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `,
      ],
      { env: { ...env, HISTORY_GIT_MAX_BYTES: '1024' }, encoding: 'utf8', timeout: 7000 },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), 'history Git rev-parse output limit exceeded');
  });
}

for (const value of ['0', '-1', 'NaN', 'Infinity', '', '1.5', '2147483648']) {
  test(`invalid Git limits ${JSON.stringify(value)} cannot disable the bound`, (t) => {
    const f = firstPushFixture(t, { hooked: false });
    for (const name of ['HISTORY_GIT_TIMEOUT_MS', 'HISTORY_GIT_MAX_BYTES']) {
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import { historyReader } from ${JSON.stringify(reader)};
        try { historyReader(${JSON.stringify(f.repo)}); process.exitCode = 2; }
        catch (error) { console.error(error.message); process.exitCode = 1; }
      `,
        ],
        { env: { ...process.env, [name]: value }, encoding: 'utf8', timeout: 7000 },
      );
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), 'history Git limits invalid');
    }
  });
}

test('a real local push with a public history timeout publishes no ref or receipt', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  f.git('push', '-q', 'origin', 'main');
  f.git('fetch', '-q', 'origin');
  f.git('checkout', '-q', '-b', 'feature');
  // Export the candidate implementation, including uncommitted red-first code.
  for (const file of [
    'scripts/history-objects.mjs',
    'scripts/gate/public-history-git.mjs',
    'scripts/gate/public-branch.mjs',
  ]) {
    const candidate = readFileSync(join(source, file), 'utf8');
    const published = join(f.repo, file);
    if (!existsSync(published) || readFileSync(published, 'utf8') !== candidate)
      f.commit(file, candidate, 'candidate reader');
  }
  f.commit('fresh.txt', 'clean\n', 'fresh');
  installHook(f.repo);
  const { env, pidFile } = fault(t, f.scratch, 'blocked');
  const result = f.push('origin', 'feature', { env });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /history Git rev-parse timed out/u);
  assert.ok(existsSync(pidFile), 'the blocked public-reader operation must have started');
  assert.equal(f.published('origin', 'feature'), '');
  for (const name of ['gate-passed', 'gate-public-passed']) {
    const receipt = join(f.repo, '.git', name);
    assert.ok(!existsSync(receipt) || readFileSync(receipt, 'utf8').trim() === '');
  }
  assert.ok(!result.output.includes(sentinel));
});

for (const mode of ['baseline-blocked', 'baseline-failed']) {
  test(`a ${mode} pinned baseline refuses the public checker`, (t) => {
    const f = firstPushFixture(t, { hooked: false });
    const tip = f.commit('fresh.txt', 'clean\n', 'fresh');
    assert.notEqual(tip, f.base, 'the endpoint and pinned baseline must be distinct');
    const { env, pidFile } = fault(t, f.scratch, mode, f.base);
    const checker = pathToFileURL(join(source, 'scripts/public-content-check.mjs')).href;
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { publicHistory } from ${JSON.stringify(checker)};
      try { publicHistory(${JSON.stringify(f.repo)}, 'HEAD', { baseline: ${JSON.stringify(f.base)} }); process.exitCode = 2; }
      catch (error) { console.error(error.message); process.exitCode = 1; }
    `,
      ],
      { env, encoding: 'utf8', timeout: 7000 },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.ok(existsSync(pidFile), 'the pinned-baseline read must have started');
    assert.equal(
      result.stderr.trim(),
      `history Git cat-file ${mode === 'baseline-blocked' ? 'timed out' : 'failed'}`,
    );
    assert.ok(!result.stderr.includes(sentinel));
  });
}

test('a legacy baseline timeout cannot become a successful full-history fallback', (t) => {
  const f = firstPushFixture(t, { hooked: false });
  f.git('update-ref', 'refs/remotes/origin/main', f.base);
  const { env } = fault(t, f.scratch, 'legacy-baseline');
  const checker = pathToFileURL(join(source, 'scripts/public-content-check.mjs')).href;
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { publicHistory } from ${JSON.stringify(checker)};
    try { publicHistory(${JSON.stringify(f.repo)}, 'HEAD', { main: ${JSON.stringify(f.base)}, fingerprint: '0'.repeat(40) }); process.exitCode = 2; }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `,
    ],
    { env, encoding: 'utf8', timeout: 7000 },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'history Git rev-parse timed out');
  assert.equal(result.stdout, '');
});
