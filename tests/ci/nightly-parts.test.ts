// SPDX-License-Identifier: AGPL-3.0-only
// #2302: scripts/ops/nightly-parts.sh, the M5's nightly run of the suites
// tests/db/shard-plan.json splits into parts, the only place they now run.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = resolve(import.meta.dirname, '../..');
const script = join(repo, 'scripts/ops/nightly-parts.sh');
const planParts = (root: string): string[] =>
  Object.keys(
    (
      JSON.parse(readFileSync(join(root, 'tests/db/shard-plan.json'), 'utf8')) as {
        parts: Record<string, number>;
      }
    ).parts,
  );
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

describe('the nightly parts list', () => {
  it("is the shard plan's parts, every one of them", () => {
    const done = run(['--list', repo]);
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout.trim().split('\n')).toEqual(planParts(repo));
  });

  it('takes a part added to the plan with no edit to the runner', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'nightly-parts-plan-'));
    try {
      mkdirSync(join(scratch, 'tests/db'), { recursive: true });
      const plan = JSON.parse(readFileSync(join(repo, 'tests/db/shard-plan.json'), 'utf8')) as {
        parts: Record<string, number>;
      };
      plan.parts['tests/tenancy/a-new-long-suite.test.ts'] = 3;
      writeFileSync(join(scratch, 'tests/db/shard-plan.json'), JSON.stringify(plan));
      const done = run(['--list', scratch]);
      expect(done.status, done.stderr).toBe(0);
      expect(done.stdout.trim().split('\n')).toEqual(planParts(scratch));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('refuses a plan with no parts rather than running nothing green', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'nightly-parts-empty-'));
    try {
      mkdirSync(join(scratch, 'tests/db'), { recursive: true });
      writeFileSync(join(scratch, 'tests/db/shard-plan.json'), '{"parts":{}}');
      expect(run(['--list', scratch]).status).not.toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

const title = 'nightly parts: tests/tenancy/restricted-calls-prefixes.test.ts red on main';
const MARKER = 'planted-token-marker-2302';
const BOT: Record<string, string> = { NIGHTLY_GH_USER: 'nightly-bot' };
// A fake gh: records each call, answers `issue list` from OPEN_ISSUES.
const withGh = (
  openIssues: string,
  check: (calls: string, out: string, status: number | null) => void,
  env: Record<string, string> = BOT,
) => {
  const scratch = mkdtempSync(join(tmpdir(), 'nightly-parts-gh-'));
  try {
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    const calls = join(scratch, 'calls');
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/bash
{ printf 'CALL'; printf ' [%s]' "$@"; printf ' token=%s\\n' "\${GH_TOKEN:-}"; } >>"${calls}"
for a in "$@"; do [ -f "$a" ] && { echo BODY; cat "$a"; } >>"${calls}"; done
case "$1 $2" in
"auth token") [ "\${GH_FAIL:-}" = token ] && [ -e "${calls}.once" ] && exit 1; : >"${calls}.once"; printf '%s\\n' '${MARKER}' ;;
"issue list") printf '%s' "$OPEN_ISSUES" ;;
"issue create") [ "\${GH_FAIL:-}" = create ] && { echo 'HTTP 403: Forbidden' >&2; exit 1; }
  echo https://github.com/LaunchAstro/ops-astro/issues/9001 ;;
"issue edit") [ "\${GH_FAIL:-}" = label ] && { echo "could not add label: 'nightly-parts' not found" >&2; exit 1; } ;;
"issue comment") [ "\${GH_FAIL:-}" = comment ] && { echo 'HTTP 502' >&2; exit 1; } ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const log = join(scratch, 'suite.log');
    writeFileSync(log, 'FAIL tests/tenancy/restricted-calls-prefixes.test.ts > a case\n');
    const done = run(
      ['--file-issue', 'tests/tenancy/restricted-calls-prefixes.test.ts', log, 'abc1234'],
      { ...env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, OPEN_ISSUES: openIssues },
    );
    check(
      existsSync(calls) ? readFileSync(calls, 'utf8') : '',
      done.stdout + done.stderr,
      done.status,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

describe('a red suite files one issue', () => {
  it('opens an issue as the bot login when none is open for the suite, then labels it', () => {
    const other = 'nightly parts: tests/acceptance/d06-agent.test.ts red on main';
    withGh(JSON.stringify([{ number: 5, title: other }]), (calls, out, status) => {
      expect(status, out).toBe(0);
      expect(calls).toContain('CALL [auth] [token] [-h] [github.com] [-u] [nightly-bot]');
      const create = calls.split('\n').find((line) => line.startsWith('CALL [issue] [create]'));
      expect(create).toContain(`[--title] [${title}]`);
      // The bot may not apply labels (read-only on the repo), so a label never gates the issue.
      expect(create).not.toContain('[--label]');
      expect(calls).toContain(
        'CALL [issue] [edit] [9001] [-R] [LaunchAstro/ops-astro] [--add-label] [nightly-parts]',
      );
      expect(create).toContain(`token=${MARKER}`);
      expect(calls).toContain('a case');
      expect(calls).not.toContain('CALL [issue] [comment]');
      expect(out).not.toContain(MARKER);
    });
  });

  it('comments on the open issue for the same suite instead of opening another', () => {
    const open = [
      { number: 5, title: 'nightly parts: tests/acceptance/d06-agent.test.ts red on main' },
      { number: 77, title },
    ];
    withGh(JSON.stringify(open), (calls, out, status) => {
      expect(status, out).toBe(0);
      // Found by its exact title, labelled or not.
      expect(calls).toContain(`[--search] ["${title}" in:title]`);
      expect(calls).toContain('CALL [issue] [comment] [77]');
      expect(calls).not.toContain('CALL [issue] [create]');
      expect(out).not.toContain(MARKER);
    });
  });

  it('posts nothing, and fails, when no bot login is named', () => {
    withGh(
      '[]',
      (calls, out, status) => {
        expect(status).not.toBe(0);
        expect(calls).not.toContain('CALL');
        expect(out).toContain('NIGHTLY_GH_USER is unset');
      },
      {},
    );
  });
});

// #3665: the bot reads the repo only, so a label never gates the issue, and a
// report that does not land says so and fails.
describe('a report that cannot land as planned', () => {
  it('still files the issue when the label cannot be applied (20-23 Dec 2026)', () => {
    withGh(
      '[]',
      (calls, out, status) => {
        expect(status, out).toBe(0);
        expect(calls).toContain('CALL [issue] [create]');
        expect(out).toContain('opened');
        expect(out).toContain('label not applied');
      },
      { ...BOT, GH_FAIL: 'label' },
    );
  });

  // gh with an empty token would post as whoever is signed in on the machine.
  it('posts as nobody else when the bot token is gone after the first look', () => {
    withGh(
      '[]',
      (calls, out, status) => {
        expect(status).not.toBe(0);
        expect(calls).not.toContain('CALL [issue]');
        expect(out).toContain('NIGHTLY-REPORT FAIL');
      },
      { ...BOT, GH_FAIL: 'token' },
    );
  });

  it.each(['create', 'comment'])(
    'fails loudly, and never says it reported, when gh cannot %s',
    (step) => {
      const open = step === 'comment' ? JSON.stringify([{ number: 77, title }]) : '[]';
      withGh(
        open,
        (_calls, out, status) => {
          expect(status).not.toBe(0);
          expect(out).toContain(
            'NIGHTLY-REPORT FAIL tests/tenancy/restricted-calls-prefixes.test.ts',
          );
          expect(out).not.toMatch(/opened|commented on/u);
        },
        { ...BOT, GH_FAIL: step },
      );
    },
  );
});

// S2324-1: runs the real slot loop against a scratch HOME; the missing clone ends
// the run right after it takes a slot, before any fetch, database or issue.
const withSlots = (plant: (slots: string) => void, check: (slots: string, log: string) => void) => {
  const home = mkdtempSync(join(tmpdir(), 'nightly-parts-slots-'));
  try {
    const slots = join(home, '.oa-gate-slots');
    mkdirSync(slots);
    plant(slots);
    const logs = join(home, 'logs');
    // A quiet M5, whatever the machine running this test is doing (#3665).
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'sysctl'), '#!/bin/bash\necho "{ 1.00 1.00 1.00 }"\n', { mode: 0o755 });
    // The clone is missing and cannot be made (#3750), so the run ends there.
    writeFileSync(join(bin, 'git'), '#!/bin/bash\nexit 128\n', { mode: 0o755 });
    run([], {
      HOME: home,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      NIGHTLY_LOGS: logs,
      NIGHTLY_CLONE: join(home, 'no-clone'),
      NIGHTLY_GH_USER: '',
    });
    const [day] = spawnSync('ls', [logs], { encoding: 'utf8' }).stdout.trim().split('\n');
    check(slots, readFileSync(join(logs, day ?? ''), 'utf8'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};
const deadSlot = (slot: string) => {
  mkdirSync(slot);
  writeFileSync(join(slot, 'pid'), '99999999\n');
};

describe('the gate slot', () => {
  it('reclaims a slot whose holder is gone, and lets go of the reclaim', () => {
    withSlots(
      (slots) => deadSlot(join(slots, 'slot-1')),
      (slots, log) => {
        expect(log).toContain('nightly-parts: slot slot-1,');
        expect(existsSync(join(slots, 'slot-1.reclaim'))).toBe(false);
      },
    );
  });

  it('leaves a stale slot another runner is reclaiming, and takes the next', () => {
    withSlots(
      (slots) => {
        deadSlot(join(slots, 'slot-1'));
        mkdirSync(join(slots, 'slot-1.reclaim'));
      },
      (slots, log) => {
        expect(log).toContain('nightly-parts: slot slot-2,');
        expect(readFileSync(join(slots, 'slot-1/pid'), 'utf8')).toBe('99999999\n');
      },
    );
  });
});

describe('the LaunchAgent template', () => {
  it('starts the runner at 02:00 on the M5 (Australia/Brisbane, AEST)', () => {
    const plist = readFileSync(join(repo, 'deploy/m5/ops-astro-nightly-parts.plist'), 'utf8');
    expect(plist).toMatch(
      /<key>StartCalendarInterval<\/key>\s*<dict>\s*<key>Hour<\/key>\s*<integer>2<\/integer>\s*<key>Minute<\/key>\s*<integer>0<\/integer>\s*<\/dict>/u,
    );
    expect(plist).toContain('nightly-parts.sh');
    expect(plist).not.toContain('<key>RunAtLoad</key>');
  });
});
