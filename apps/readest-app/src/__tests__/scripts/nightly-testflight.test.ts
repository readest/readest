// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../../scripts/nightly-testflight.sh');

// A git hook (pre-push runs this suite) exports GIT_DIR and friends, which
// would point every command below at the real repository. NEXT_READEST_VERSION is set
// on the Mac that runs the nightly.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !name.startsWith('GIT_') && name !== 'NEXT_READEST_VERSION',
  ),
) as NodeJS.ProcessEnv;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: baseEnv }).trim();

/**
 * A checkout of an origin repo whose app is at `version`, with stand-ins for the
 * tools that build and upload. `steps` holds the pnpm commands of every run, and
 * `releases` what the release script was given. `processes` holds the program that
 * runs at each look for a release, and `unseen` how many looks the build didn't wait for.
 */
const setup = (version = '1.2.3', processes: string[] = []) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-testflight-')));
  dirs.push(tmp);
  const origin = path.join(tmp, 'origin');
  const repo = path.join(tmp, 'readest-nightly-testflight');
  const bin = path.join(tmp, 'bin');
  const log = path.join(tmp, 'pnpm.log');
  const running = path.join(tmp, 'running');
  fs.writeFileSync(running, processes.map((line) => `${line}\n`).join(''));

  const app = path.join(origin, 'apps/readest-app');
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(app, 'scripts/nightly-testflight.sh'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', version }));
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'config', 'user.email', 'test@example.com');
  git(origin, 'config', 'user.name', 'Test');
  git(origin, 'config', 'commit.gpgsign', 'false');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-q', '-m', 'first');
  git(tmp, 'clone', '-q', origin, repo);

  fs.mkdirSync(bin);
  const stub = (name: string, body: string) =>
    fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  stub('osascript', `echo notified >> '${tmp}/notified'`);
  stub('caffeinate', 'shift; exec "$@"');
  stub('sleep', '');
  stub('timeout', 'shift; exec "$@"');
  // Sums up the commit titles by listing them. They can come from anyone, so the
  // real one must not have tools, or the settings and notes of whoever runs it.
  stub(
    'claude',
    `[ -z "\${CLAUDE_FAILS:-}" ] || { echo 'Not logged in'; exit 1; }
[[ " $* " == *" --safe-mode --tools  --strict-mcp-config "* ]] || exit 1
echo 'Here is the summary:'
sed 's/^/- /'`,
  );
  stub(
    'pgrep',
    `line="$(head -n 1 '${running}')"
tail -n +2 '${running}' > '${running}.rest' && mv '${running}.rest' '${running}'
grep -qE -- "$2" <<<"$line"`,
  );
  stub(
    'pnpm',
    `node -e 'const [log, ...args] = process.argv.slice(1);
  require("fs").appendFileSync(log, JSON.stringify({ args, cwd: process.cwd(),
    unseen: require("fs").readFileSync("${running}", "utf8").split("\\n").length - 1,
    changes: process.env.TESTFLIGHT_CHANGES,
    version: require("${repo}/apps/readest-app/package.json").version }) + "\\n")' '${log}' "$@"
[ "$1" != "\${FAIL:-}" ]`,
  );
  const steps = (): {
    args: string[];
    cwd: string;
    version: string;
    unseen: number;
    changes?: string;
  }[] =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [];

  return {
    tmp,
    origin,
    repo,
    notified: () => fs.existsSync(path.join(tmp, 'notified')),
    commit: (subject: string, dir = 'apps/readest-app') => {
      fs.mkdirSync(path.join(origin, dir), { recursive: true });
      fs.appendFileSync(path.join(origin, dir, 'code'), `${subject}\n`);
      git(origin, 'add', '-A');
      git(origin, 'commit', '-q', '-m', subject);
    },
    // The notes of every build sent to the public testers, line by line.
    notes: () =>
      steps()
        .filter(({ args }) => args[0] === 'submit-testflight-nightly')
        .map(({ changes }) => changes?.split('\n')),
    // The launchd job moves its checkout to main, then runs the script from it.
    run: (env: Record<string, string> = {}) => {
      git(repo, 'fetch', '-q', 'origin', 'main');
      git(repo, 'reset', '-q', '--hard', 'origin/main');
      return spawnSync(
        'bash',
        [path.join(repo, 'apps/readest-app/scripts/nightly-testflight.sh')],
        {
          encoding: 'utf8',
          env: { ...baseEnv, ...env, PATH: `${bin}:${process.env['PATH']}` },
        },
      );
    },
    steps,
    releases: () => steps().filter(({ args }) => args[0] === 'release-ios-appstore'),
  };
};

// Each test starts dozens of programs, some written just before, which macOS
// checks first. That takes a second, and over ten on a busy machine.
const options = { timeout: 60_000 };

describe.skipIf(process.platform === 'win32')('nightly-testflight.sh', options, () => {
  it('builds main under a later version, with a build number below the real release', () => {
    const { run, releases, repo } = setup();
    const result = run();
    expect(result.stderr + result.stdout).not.toContain('No such file');
    expect(result.status).toBe(0);

    const release = releases()[0]!;
    expect(release.args.slice(0, 2)).toEqual(['release-ios-appstore', '--config']);
    const config = JSON.parse(release.args[2]!);
    // 1.2.3 is live, so App Store Connect takes no more builds under it.
    expect(config.version).toBe('1.2.4');
    // The release of 1.2.4 uploads as build 1.2.4 and must be the higher one.
    expect(config.bundle.iOS.bundleVersion).toMatch(/^0\.0\.20\d{8}$/);
    // What the app shows matches the other platforms' nightlies.
    expect(release.version).toMatch(/^1\.2\.3-20\d{8}$/);
    expect(release.cwd).toBe(path.join(repo, 'apps/readest-app'));
  });

  it('updates the dependencies, uploads the build, then sends it to the public testers', () => {
    const { run, steps } = setup();
    expect(run().status).toBe(0);
    expect(steps().map(({ args }) => args[0])).toEqual([
      'install',
      'setup-vendors',
      'release-ios-appstore',
      'submit-testflight-nightly',
    ]);
  });

  it('waits for a release to finish, also between two of its steps', () => {
    const { run, releases } = setup('1.2.3', [
      'bash scripts/release-mac-appstore.sh',
      'bash scripts/release-ios-appstore.sh --config {}',
      '',
      'bash scripts/release-google-play.sh',
      '',
      '',
    ]);
    expect(run().status).toBe(0);
    expect(releases().map(({ unseen }) => unseen)).toEqual([0]);
  });

  it('does not wait for a program that only mentions a release script', () => {
    const { run, releases } = setup('1.2.3', [
      'vim scripts/release-google-play.sh',
      'zsh -c tail -f release.log # bash scripts/release-google-play.sh',
      'not looked at',
    ]);
    expect(run().status).toBe(0);
    expect(releases().map(({ unseen }) => unseen)).toEqual([1]);
  });

  it('goes under NEXT_READEST_VERSION until main reaches it', () => {
    const { run, releases, origin } = setup();
    expect(run({ NEXT_READEST_VERSION: '1.2.10' }).status).toBe(0);
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(run({ NEXT_READEST_VERSION: '1.2.3' }).status).toBe(0);
    const versions = releases().map(({ args }) => JSON.parse(args[2]!).version);
    expect(versions).toEqual(['1.2.10', '1.2.4']);
  });

  it('skips a night with no new commits and builds again after one', () => {
    const { run, releases, origin } = setup();
    expect(run().status).toBe(0);
    expect(run().status).toBe(0);
    expect(releases()).toHaveLength(1);

    git(origin, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(run().status).toBe(0);
    expect(releases()).toHaveLength(2);
  });

  it('reports a failed release and tries the same commit again', () => {
    const { run, releases, notified } = setup();
    expect(run({ FAIL: 'release-ios-appstore' }).status).not.toBe(0);
    expect(notified()).toBe(true);

    expect(run().status).toBe(0);
    expect(releases()).toHaveLength(2);
  });

  it('reports a build that did not go to the public testers and sends it on the next run', () => {
    const { run, steps, releases, notified } = setup();
    expect(run({ FAIL: 'submit-testflight-nightly' }).status).not.toBe(0);
    expect(notified()).toBe(true);

    expect(run().status).toBe(0);
    expect(steps().at(-1)!.args[0]).toBe('submit-testflight-nightly');
    expect(steps().filter(({ args }) => args[0] === 'submit-testflight-nightly')).toHaveLength(2);
    expect(releases()).toHaveLength(1);
  });

  it('has Claude Code sum up the commits to the app for the testers', () => {
    const { run, commit, notes } = setup();
    expect(run().status).toBe(0);

    commit('feat(reader): open links in a popup (#13)');
    commit('feat(lite): show the cover (#14)', 'apps/readest-lite');
    commit('fix(reader): keep the place (#15)');
    expect(run().status).toBe(0);
    expect(notes().at(-1)).toEqual([
      '- fix(reader): keep the place (#15)',
      '- feat(reader): open links in a popup (#13)',
    ]);
  });

  it('gives the testers five lines at most', () => {
    const { run, commit, notes } = setup();
    expect(run().status).toBe(0);

    for (const n of [1, 2, 3, 4, 5, 6, 7]) commit(`fix ${n}`);
    expect(run().status).toBe(0);
    expect(notes().at(-1)).toEqual(['- fix 7', '- fix 6', '- fix 5', '- fix 4', '- fix 3']);
  });

  it('sends the build without a summary when Claude Code fails', () => {
    const { run, commit, notes, notified } = setup();
    expect(run().status).toBe(0);

    commit('fix(reader): first');
    expect(run({ CLAUDE_FAILS: '1' }).status).toBe(0);
    expect(notes()).toHaveLength(2);
    expect(notes().at(-1)).toEqual(['']);
    expect(notified()).toBe(false);
  });

  it('tells the testers about every change since the build they last got', () => {
    const { run, commit, notes } = setup();
    expect(run().status).toBe(0);

    commit('first fix');
    expect(run({ FAIL: 'submit-testflight-nightly' }).status).not.toBe(0);
    expect(run({ FAIL: 'submit-testflight-nightly' }).status).not.toBe(0);
    commit('second fix');
    expect(run().status).toBe(0);
    expect(notes().slice(1)).toEqual([
      ['- first fix'],
      ['- first fix'],
      ['- second fix', '- first fix'],
    ]);
  });

  it('leaves the notes of a build the testers have alone', () => {
    const { run, notes } = setup();
    expect(run().status).toBe(0);
    expect(run().status).toBe(0);
    expect(notes()).toHaveLength(1);
  });
});
