// @vitest-environment node
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// The script looked only for `--dry-run`, so `--help` or a mistyped option
// started a real sweep and removed every merged worktree.

// A git hook (pre-push runs this suite) exports GIT_DIR and friends, which would
// point the git commands below at the real repository, not the temp one.
const hookEnv: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const key of Object.keys(process.env).filter((name) => name.startsWith('GIT_'))) {
    hookEnv[key] = process.env[key];
    delete process.env[key];
  }
});
afterAll(() => Object.assign(process.env, hookEnv));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, args: string) =>
  execSync(`git -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false ${args}`, {
    cwd,
    encoding: 'utf8',
  }).trim();

const SCRIPT = path.resolve(
  __dirname,
  '../../../.claude/skills/triage-github/clean-merged-worktrees.py',
);

// Runs the script with a stand-in `gh` that prints the first argument. Not a `gh`
// on the PATH: Windows skips a shell script there and starts the real one.
const RUNNER = `
import runpy, subprocess, sys
real, gh = subprocess.run, sys.argv[1]
def run(args, **options):
    return subprocess.CompletedProcess(args, 0, gh, '') if args[0] == 'gh' else real(args, **options)
subprocess.run = run
sys.stdout.reconfigure(newline='\\n')
sys.argv = sys.argv[2:]
runpy.run_path(sys.argv[0], run_name='__main__')
`;

// A temp repo with one worktree, whose PR `gh` reports as merged.
const sweep = (args: string[] = [], prepare?: (main: string) => void) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clean-merged-')));
  dirs.push(root);
  const main = path.join(root, 'readest');
  const worktree = path.join(root, 'readest-fix-x');
  fs.mkdirSync(main);
  git(main, 'init -q -b main');
  fs.writeFileSync(path.join(main, 'file.txt'), 'committed');
  git(main, 'add file.txt');
  git(main, 'commit -q -m first');
  git(main, 'worktree add -q -b fix/x ../readest-fix-x');
  const pr = JSON.stringify([{ merged_at: '2026-01-01', sha: git(main, 'rev-parse HEAD') }]);
  prepare?.(main);

  const { status, stdout, stderr } = spawnSync(
    'python3',
    ['-I', '-c', RUNNER, pr, SCRIPT, ...args],
    {
      cwd: main,
      encoding: 'utf8',
    },
  );
  return { status, stdout, stderr, kept: fs.existsSync(worktree) };
};

describe('clean-merged-worktrees', () => {
  it('removes a merged worktree when run without options', () => {
    expect(sweep()).toMatchObject({
      status: 0,
      stdout: 'REMOVED readest-fix-x (fix/x)\n',
      kept: false,
    });
  });

  it('only lists it with --dry-run', () => {
    expect(sweep(['--dry-run'])).toMatchObject({
      status: 0,
      stdout: 'WOULD REMOVE readest-fix-x (fix/x)\n',
      kept: true,
    });
  });

  it('keeps a worktree whose status cannot be read', () => {
    const result = sweep([], (main) =>
      fs.writeFileSync(path.join(main, '.git/worktrees/readest-fix-x/index'), 'not an index'),
    );
    expect(result.kept).toBe(true);
    expect(result.stdout).toContain('ERROR readest-fix-x: git status failed');
  });

  it('keeps uncommitted work that the git config hides', () => {
    const result = sweep([], (main) => {
      git(main, 'config status.showUntrackedFiles no');
      fs.writeFileSync(path.join(main, '../readest-fix-x/new.txt'), 'not committed');
    });
    expect(result.kept).toBe(true);
    expect(result.stdout).toBe('KEPT readest-fix-x (fix/x): 1 uncommitted change(s)\n');
  });

  it.each(['--skip-worktree', '--assume-unchanged'])('keeps a file edited under %s', (flag) => {
    const result = sweep([], (main) => {
      const worktree = path.join(main, '../readest-fix-x');
      git(worktree, `update-index ${flag} file.txt`);
      fs.writeFileSync(path.join(worktree, 'file.txt'), 'not committed');
    });
    expect(result.kept).toBe(true);
    expect(result.stdout).toBe('KEPT readest-fix-x (fix/x): git hides edits to 1 file(s)\n');
  });

  it('reports a worktree whose folder is gone and goes on', () => {
    const result = sweep([], (main) => {
      git(main, 'worktree add -q -b fix/a ../readest-fix-a');
      fs.rmSync(path.join(main, '../readest-fix-a'), { recursive: true });
    });
    expect(result.stdout).toContain('ERROR readest-fix-a:');
    expect(result.stdout).toContain('REMOVED readest-fix-x (fix/x)');
  });

  it('removes the worktree it checked, not one with the same name elsewhere', () => {
    let edited = '';
    let merged = '';
    sweep([], (main) => {
      git(main, 'worktree add -q -b fix/y ../elsewhere/readest-fix-y');
      git(main, 'worktree add -q -b fix/y-2 ../readest-fix-y');
      merged = path.join(main, '../elsewhere/readest-fix-y');
      edited = path.join(main, '../readest-fix-y/new.txt');
      fs.writeFileSync(edited, 'not committed');
    });
    expect(fs.existsSync(edited)).toBe(true);
    expect(fs.existsSync(merged)).toBe(false);
  });

  it('prints the usage and removes nothing with --help', () => {
    const result = sweep(['--help']);
    expect(result.kept).toBe(true);
    expect(result.stdout).toContain('--dry-run');
    expect(result.status).toBe(0);
  });

  it.each(['--dryrun', '-n', 'fix/x'])('refuses %s and removes nothing', (arg) => {
    const result = sweep([arg]);
    expect(result.kept).toBe(true);
    expect(result.stderr).toContain(`unrecognized arguments: ${arg}`);
    expect(result.status).toBe(2);
  });
});
