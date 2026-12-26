---
name: pr-gate-pull-request-target-blocked
description: "Since 2026-12-03 every PR gate run is a startup_failure: GitHub now blocks pull_request_target on public repos by default"
metadata:
  node_type: memory
  type: project
  originSessionId: f4a66406-2e73-4aff-86f2-0dfc915326f1
  modified: 2026-12-03T07:10:14.644Z
---

From 2026-12-02 GitHub enforces a default Actions event policy that blocks `pull_request_target` on public repos. `.github/workflows/pr-gate.yml` is our only `pull_request_target` workflow, so every run since 2026-12-03 02:46 UTC ends `startup_failure` with no jobs. Each one emails "Run failed at startup: PR gate". The last success was 2026-12-02 20:00 UTC. The run page's annotation reads "GitHub restricts `pull_request_target` on public repositories by default".

**Why:** the run itself shows only "likely failed because of a workflow file issue", though the workflow didn't change. The real error is only on the run page's Annotations (or check the docs: gh.io/securely-using-pull_request_target).

**How to apply:** don't debug the workflow file. PR gate isn't a required check, so merges aren't blocked. The `gate` jobs in pull-request.yml and codeql.yml use `pull_request` and still run. Only the labels and comments that `pr-gate.mjs --report` posts on outside PRs are lost. The fix is the owner's choice: allow `pull_request_target` under repo Settings → Actions → Policies, or move the reporting to a `workflow_run` job. On 2026-12-03 ~07:20 UTC the owner had me create repo Actions policy 20437, "Allow pull_request_target for PR gate": Active, targets only `.github/workflows/pr-gate.yml`, with Restrict events on and its default list (every event, `pull_request_target` included). Saving it asks for a passkey (sudo mode), which only the owner can do. Runs that failed at startup can't be re-run. Verified: the next run, 47057734118 (07:24 UTC), ran its job and passed.
