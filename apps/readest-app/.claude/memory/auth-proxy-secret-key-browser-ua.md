---
name: auth-proxy-secret-key-browser-ua
description: "The auth-proxy Worker can't forward a browser User-Agent: Supabase rejects its sb_secret_ key (\"Forbidden use of secret API key in browser\"); #7945's forwarding broke prod sign-in"
metadata:
  node_type: memory
  type: project
  originSessionId: edb78c02-cea8-4a44-964e-6b0134da033c
  modified: 2026-11-28T05:56:11.121Z
---

`workers/auth-proxy` sends password and refresh_token grants to Supabase with `apikey: SUPABASE_SECRET_KEY` (needed so Supabase honours Sb-Forwarded-For). Supabase refuses a secret key on any request whose User-Agent looks like a browser. #7945 added `user-agent` to the forwarded headers so sessions would name their device. Deployed 2026-11-28 05:00 UTC (version 5bce4a60), every web/app password sign-in failed with "Forbidden use of secret API key in browser" until rollback to 961ca5e2 at 05:54 UTC. Refreshes failed too. supabase-js keeps the session on a failed *proactive* refresh, but drops it when the access token had already expired (cold starts in the window).

**Why:** The deploy was verified by reading the diff only. Nothing sent a browser-agent request through the proxy afterwards.

**How to apply:**
- Fixed in #8046 (merged, Worker version 0d05185d deployed 2026-11-28): the Worker sends `ReadestAuthProxy/1 <base64 of the agent's UTF-8 bytes>` and `describeUserAgent` decodes it. workerd hands header values over as UTF-8 text, so plain `btoa` 502'd on a non-Latin-1 device model (CodeRabbit caught it). Node's undici can't hold such a value, so unit tests must stub `headers.get`. After the deploy, a real iPhone session showed as "Safari on iPhone" in Manage Sync.
- Test a Worker change against real Supabase before deploying: `wrangler dev --remote --port <p>` (uses the deployed secrets, not the live route), then curl `http://127.0.0.1:<p>` with `--noproxy '*'`. On 11-28, main's Worker gave the 401 Forbidden there and #8046 gave 400 invalid_credentials.
- After any auth-proxy deploy, send a fake-account password grant with a Chrome agent through auth-cf.readest.com. It must answer `invalid_credentials` (400), not Forbidden.
- Roll back with `wrangler rollback <version> --name readest-auth-proxy`.

Related: [[signin-every-launch-auth-proxy-7538]]
