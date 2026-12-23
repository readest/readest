import fs from 'node:fs';
import path from 'node:path';

/**
 * Copy the main checkout's Tauri iOS gen into a new worktree, skipping
 * rebuildable artifacts, so the worktree owns its own Xcode project.
 * `project.yml` and the Xcode build script walk up to `../../src` /
 * `../../Cargo.toml`, which resolve to the worktree's Rust source, so an iOS
 * build from a worktree builds the worktree's code. A symlink would silently
 * route it through the main checkout.
 *
 * Git already checked out the tracked files of `gen/apple`; the build also
 * needs the git-ignored ones (`ExportOptions.plist`, `Sources/`, ...). The
 * branch's own copy of a file always wins.
 *
 * Skipped: `build/` (~300 MB of Xcode derived output), `Externals/<arch>/
 * {debug,release}/` (Rust static libs, rebuilt against the worktree's
 * src-tauri), per-user Xcode state, and `Pods/` (defensive; Readest's iOS
 * uses SPM, not Cocoapods).
 */
export const copyAppleGen = (srcAppleGen: string, dstAppleGen: string): void => {
  fs.cpSync(srcAppleGen, dstAppleGen, {
    recursive: true,
    dereference: false,
    force: false,
    filter: (src) => {
      const rel = path.relative(srcAppleGen, src);
      if (rel === 'build' || rel.startsWith('build/')) return false;
      if (/^Externals\/[^/]+\/(debug|release)(\/|$)/.test(rel)) return false;
      if (rel.endsWith('/xcuserdata') || rel.includes('/xcuserdata/')) return false;
      if (rel.endsWith('.xcuserstate')) return false;
      if (rel === 'Pods' || rel.startsWith('Pods/')) return false;
      return true;
    },
  });
};
