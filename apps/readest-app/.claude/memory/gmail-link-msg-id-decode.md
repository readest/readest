---
name: gmail-link-msg-id-decode
description: "A Gmail link that bounces to the inbox may carry a message id, not a thread id; how to decode it and find the thread"
metadata:
  node_type: memory
  type: reference
  originSessionId: 8d0f8c49-d4f7-4021-9b99-d3a5c152647d
  modified: 2026-12-02T03:54:12.900Z
---

Gmail URL ids like `#inbox/CXKn...` or `#inbox/QgrcJH...` are base-40 numbers over the consonant alphabet `BCDFGHJKLMNPQRSTVWXZbcdfghjklmnpqrstvwxz`. Shift the integer right a few bits (2 to 4 worked) and the bytes read as ASCII: `thread-f:<n>`, `thread-a:r-<n>` or `msg-f:<n>`.

A `msg-f:` id opened under `#inbox/` silently redirects to the inbox (seen 2026-12-02). Decode it, then find the thread whose page has `[data-message-id="#msg-f:<n>"]`. Inbox rows carry `[data-thread-id="#thread-f:<n>"]`, and a msg-f number just below a row's thread number places it in time.
