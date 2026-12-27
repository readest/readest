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
 * tools that build and upload. `releases` holds what the release script was
 * given on each run.
 */
const setup = (version = '1.2.3') => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-testflight-')));
  dirs.push(tmp);
  const origin = path.join(tmp, 'origin');
  const repo = path.join(tmp, 'readest');
  const bin = path.join(tmp, 'bin');
  const log = path.join(tmp, 'release.log');

  const app = path.join(origin, 'apps/readest-app');
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(app, 'scripts/nightly-testflight.sh'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', version }));
  fs.writeFileSync(path.join(origin, '.gitignore'), 'target\n');
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'config', 'user.email', 'test@example.com');
  git(origin, 'config', 'user.name', 'Test');
  git(origin, 'config', 'commit.gpgsign', 'false');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-q', '-m', 'first');
  git(tmp, 'clone', '-q', origin, repo);
  fs.mkdirSync(path.join(repo, 'target'));

  fs.mkdirSync(bin);
  const stub = (name: string, body: string) =>
    fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  stub('osascript', `echo notified >> '${tmp}/notified'`);
  stub('caffeinate', 'shift; exec "$@"');
  stub(
    'pnpm',
    `set -e
if [ "$1" = worktree:new ]; then
  git fetch -q origin
  git worktree remove --force '${tmp}/readest-nightly-testflight' 2>/dev/null || true
  git worktree add -q -B "$2" '${tmp}/readest-nightly-testflight' origin/main
  ln -s '${repo}/target' '${tmp}/readest-nightly-testflight/target'
else
  node -e 'const [log, ...args] = process.argv.slice(1);
    require("fs").appendFileSync(log, JSON.stringify({ args, cwd: process.cwd(),
      version: require(process.cwd() + "/package.json").version,
      target: require("fs").realpathSync("../../target") }) + "\\n")' '${log}' "$@"
  exit "\${RELEASE_EXIT:-0}"
fi`,
  );

  return {
    tmp,
    origin,
    repo,
    notified: () => fs.existsSync(path.join(tmp, 'notified')),
    run: (env: Record<string, string> = {}) =>
      spawnSync('bash', [path.join(repo, 'apps/readest-app/scripts/nightly-testflight.sh')], {
        encoding: 'utf8',
        env: { ...baseEnv, ...env, PATH: `${bin}:${process.env['PATH']}` },
      }),
    releases: () =>
      fs.existsSync(log)
        ? fs
            .readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : [],
  };
};

describe.skipIf(process.platform === 'win32')('nightly-testflight.sh', () => {
  it('builds main under a later version, with a build number below the real release', () => {
    const { run, releases, tmp, repo } = setup();
    const result = run();
    expect(result.stderr + result.stdout).not.toContain('No such file');
    expect(result.status).toBe(0);

    const [release] = releases();
    expect(release.args.slice(0, 2)).toEqual(['release-ios-appstore', '--config']);
    const config = JSON.parse(release.args[2]);
    // 1.2.3 is live, so App Store Connect takes no more builds under it.
    expect(config.version).toBe('1.2.4');
    // The release of 1.2.4 uploads as build 1.2.4 and must be the higher one.
    expect(config.bundle.iOS.bundleVersion).toMatch(/^0\.0\.20\d{8}$/);
    // What the app shows matches the other platforms' nightlies.
    expect(release.version).toMatch(/^1\.2\.3-20\d{8}$/);

    // Built in its own worktree and cargo target, not the main checkout's.
    expect(release.cwd).toBe(path.join(tmp, 'readest-nightly-testflight/apps/readest-app'));
    expect(release.target).toBe(`${repo}/target-testflight`);
    expect(git(repo, 'status', '--porcelain', '--', 'apps')).toBe('');
  });

  it('goes under NEXT_READEST_VERSION until main reaches it', () => {
    const { run, releases, origin } = setup();
    expect(run({ NEXT_READEST_VERSION: '1.2.10' }).status).toBe(0);
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'second');
    expect(run({ NEXT_READEST_VERSION: '1.2.3' }).status).toBe(0);
    const versions = releases().map(({ args }) => JSON.parse(args[2]).version);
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
    expect(run({ RELEASE_EXIT: '1' }).status).not.toBe(0);
    expect(notified()).toBe(true);

    expect(run().status).toBe(0);
    expect(releases()).toHaveLength(2);
  });
});
