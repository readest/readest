#!/usr/bin/env python3
"""Remove every worktree whose PR on readest/readest is merged.

Sweeps `git worktree list`, not the loop's watch list, so worktrees made by
interactive sessions and `pnpm worktree:new <N>` checkouts are cleared too. A
worktree is removed only when its PR is merged, its HEAD and branch both sit
at the PR's merged head sha, and `git status --porcelain` (submodules
included) prints nothing. Everything else is kept and printed with the reason.
Only a PR's merge state and head sha are read, never its text.
"""

import argparse
import json
import os
import re
import subprocess

REPO = "readest/readest"


def run(*args, cwd=None):
    return subprocess.run(args, capture_output=True, text=True, cwd=cwd, timeout=600)


def git(*args, cwd=None):
    return run("git", *args, cwd=cwd).stdout.strip()


def find_pr(branch):
    """The PR a local branch belongs to: `pr-N[-suffix]` from `worktree:new <N>`, else by head ref."""
    m = re.fullmatch(r"pr-(\d+)(-.*)?", branch)
    path = f"repos/{REPO}/pulls/{m.group(1)}" if m else f"repos/{REPO}/pulls?state=all&head=readest:{branch}"
    out = run("gh", "api", path, "--jq", "[.] | flatten | map({merged_at, sha: .head.sha})")
    if out.returncode != 0:
        raise RuntimeError(f"gh api {path}: {(out.stderr.strip().splitlines() or ['no output'])[0][:200]}")
    prs = json.loads(out.stdout)
    return next((p for p in prs if p["merged_at"]), None), bool(prs)


def clear(path, name, ref, main_root, dry):
    """Remove one worktree if it is safe to, and return the line to print."""
    pr, has_pr = find_pr(ref)
    if not pr:
        return f"KEPT {name} ({ref}): {'PR not merged' if has_pr else 'no PR'}"
    head, tip = git("rev-parse", "HEAD", cwd=path), git("rev-parse", f"refs/heads/{ref}", cwd=main_root)
    if head != pr["sha"] or tip != pr["sha"]:
        return f"KEPT {name} ({ref}): HEAD {head[:9]} / branch {tip[:9]} differ from merged head {pr['sha'][:9]}"
    # Both options override a git config that would hide uncommitted work.
    status = run("git", "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none", cwd=path)
    if status.returncode != 0:
        return f"ERROR {name}: git status failed: {status.stderr.strip()[-300:]}"
    if status.stdout:
        return f"KEPT {name} ({ref}): {len(status.stdout.splitlines())} uncommitted change(s)"
    # A file marked skip-worktree (S) or assume-unchanged (lowercase) never shows in the status.
    files = run("git", "ls-files", "-v", "--recurse-submodules", cwd=path)
    if files.returncode != 0:
        return f"ERROR {name}: git ls-files failed: {files.stderr.strip()[-300:]}"
    hidden = [line for line in files.stdout.splitlines() if line[0] == "S" or line[0].islower()]
    if hidden:
        return f"KEPT {name} ({ref}): git hides edits to {len(hidden)} file(s)"
    if dry:
        return f"WOULD REMOVE {name} ({ref})"
    # Not `pnpm worktree:rm`: it takes a name, which can be another worktree's in another folder.
    # --force is needed for submodules. A locked worktree is still refused.
    rm = run("git", "worktree", "remove", "--force", path, cwd=main_root)
    if rm.returncode != 0:
        return f"ERROR {name}: git worktree remove failed: {rm.stderr.strip()[-300:]}"
    git("branch", "-D", ref, cwd=main_root)
    return f"REMOVED {name} ({ref})"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="print what would be removed, and remove nothing")
    dry = ap.parse_args().dry_run
    entries = [b.split("\n") for b in git("worktree", "list", "--porcelain").split("\n\n") if b]
    main_root = entries[0][0].removeprefix("worktree ")
    removed = False
    for e in entries[1:]:
        path = e[0].removeprefix("worktree ")
        name = os.path.basename(path)
        ref = next((line.removeprefix("branch refs/heads/") for line in e if line.startswith("branch ")), None)
        if not ref:
            print(f"KEPT {name}: detached HEAD", flush=True)
            continue
        try:
            line = clear(path, name, ref, main_root, dry)
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as err:
            line = f"ERROR {name}: {err}"
        print(line, flush=True)
        removed = removed or line.startswith("REMOVED")
    if removed:
        git("worktree", "prune", cwd=main_root)


if __name__ == "__main__":
    main()
