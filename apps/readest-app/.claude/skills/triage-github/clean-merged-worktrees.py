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


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="print what would be removed, and remove nothing")
    dry = ap.parse_args().dry_run
    entries = [b.split("\n") for b in git("worktree", "list", "--porcelain").split("\n\n") if b]
    main_root = entries[0][0].removeprefix("worktree ")
    removed = 0
    for e in entries[1:]:
        path = e[0].removeprefix("worktree ")
        name = os.path.basename(path)
        ref = next((line.removeprefix("branch refs/heads/") for line in e if line.startswith("branch ")), None)
        if not ref:
            print(f"KEPT {name}: detached HEAD")
            continue
        try:
            pr, has_pr = find_pr(ref)
        except RuntimeError as err:
            print(f"ERROR {name}: {err}")
            continue
        if not pr:
            print(f"KEPT {name} ({ref}): {'PR not merged' if has_pr else 'no PR'}")
            continue
        head, tip = git("rev-parse", "HEAD", cwd=path), git("rev-parse", f"refs/heads/{ref}", cwd=main_root)
        if head != pr["sha"] or tip != pr["sha"]:
            print(f"KEPT {name} ({ref}): HEAD {head[:9]} / branch {tip[:9]} differ from merged head {pr['sha'][:9]}")
            continue
        status = run("git", "status", "--porcelain", cwd=path)
        if status.returncode != 0:
            print(f"ERROR {name}: git status failed: {status.stderr.strip()[-300:]}")
            continue
        if status.stdout:
            print(f"KEPT {name} ({ref}): {len(status.stdout.splitlines())} uncommitted change(s)")
            continue
        if dry:
            print(f"WOULD REMOVE {name} ({ref})")
            continue
        # worktree:rm maps its argument to readest-<arg>, so pass the directory's own suffix.
        rm = run("pnpm", "-s", "worktree:rm", name.removeprefix("readest-"), cwd=main_root)
        if rm.returncode != 0:
            print(f"ERROR {name}: worktree:rm failed: {rm.stderr.strip()[-300:]}")
            continue
        git("branch", "-D", ref, cwd=main_root)
        print(f"REMOVED {name} ({ref})")
        removed += 1
    if removed:
        git("worktree", "prune", cwd=main_root)


if __name__ == "__main__":
    main()
