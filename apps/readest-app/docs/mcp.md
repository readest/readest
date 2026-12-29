# MCP server

AI apps that speak the [Model Context Protocol](https://modelcontextprotocol.io)
can read a user's library, highlights and notes from Readest Cloud at
`https://web.readest.com/api/mcp`. It is a route of the web app, so a
self-hosted Readest serves it at its own address.

| Part | Where |
| --- | --- |
| Protocol | `src/app/api/mcp/route.ts` |
| Tools and key check | `src/libs/mcp.ts` |
| Making and deleting the key | `src/app/api/mcp/key/route.ts` |
| Settings → Integrations → MCP Server | `src/components/settings/integrations/MCPForm.tsx` |
| Key table and queries | `docker/volumes/db/migrations/041_mcp.sql` |

## Connecting an app

Make a key in Settings → Integrations → MCP Server, then give the app the
server URL and the header `Authorization: Bearer <key>`. Most apps take the
`mcp.json` the page copies. In Claude Code:

```bash
claude mcp add --transport http readest https://web.readest.com/api/mcp \
  --header "Authorization: Bearer <key>"
```

An app that can only sign in with OAuth can't connect yet.

## Tools

| Tool | Reads |
| --- | --- |
| `list_books` | Books by title, author or status, with progress and number of highlights |
| `get_book` | One book: metadata, progress, counts and the user's notebook |
| `list_highlights` | Highlights and notes of one book or all, by text or date |

- They only read, and never return the text of a book beyond what the user
  highlighted.
- Results are ready to use: a percentage, a status by name, an ISO date, a link
  that opens the place in Readest. A raw field the model has to work out is one
  it will get wrong. Links open on web.readest.com, as in the exports.
- A page has at most 50 items. `total` counts every match and `next_offset`
  gives the next page.
- "Highlight" means what the exporters mean: an annotation or excerpt with text
  or a note. Those of deleted books are left out.
- Highlights and descriptions are text from outside, so the server's
  instructions tell the model not to follow anything written in them.

The queries run in Postgres and return one JSON value, since PostgREST cuts a
result off at 1000 rows without saying so.

## The key

- One per account. A new key replaces the old one, which stops working at once.
- Only its SHA-256 is stored, so it can be shown only when it is made.
- It is not a session: it opens `/api/mcp` and no other route, and can't make or
  delete keys.
- `mcp_keys` and both functions are open to the service role only. The functions
  take the user id as an argument, so granting them to `authenticated` would let
  any account read any other.

## Protocol

The server keeps no session and never streams: each `POST` gets one JSON answer,
and `GET` gets `405`. It speaks `2026-07-28`, where every request describes
itself, and `2025-11-25` and `2025-06-18`, which start with `initialize`.

Requests count toward the burst tier of the [sync throttle](sync-throttle.md).
