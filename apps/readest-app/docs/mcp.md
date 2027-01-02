# MCP server

AI apps that speak the [Model Context Protocol](https://modelcontextprotocol.io)
can read a user's library, highlights and notes from Readest Cloud at
`https://web.readest.com/api/mcp`. It is a route of the web app, so a
self-hosted Readest serves it at its own address.

| Part | Where |
| --- | --- |
| Protocol | `src/app/api/mcp/route.ts` |
| Tools, key and token check | `src/libs/mcp.ts` |
| Signing in with OAuth | `src/libs/mcpOAuth.ts`, the routes under `src/app/api/mcp/` and `src/app/.well-known/` |
| The page that asks the user | `src/app/authorize/` |
| Making and deleting the key | `src/app/api/mcp/key/route.ts` |
| Settings → Integrations → MCP Server | `src/components/settings/integrations/MCPForm.tsx` |
| Key table and queries | `docker/volumes/db/migrations/041_mcp.sql` |
| OAuth tables | `docker/volumes/db/migrations/043_mcp_oauth.sql` |

## Connecting an app

Give the app the server URL. It opens Readest in the browser, where the user
signs in and allows it, and it then shows up under Connected Apps in Settings →
Integrations → MCP Server. In Claude Code, run `/mcp` after:

```bash
claude mcp add --transport http readest https://web.readest.com/api/mcp
```

For an app that can't sign in, make a key on the same page and send it as the
header `Authorization: Bearer <key>`. Most of them take the `mcp.json` the page
copies. In Claude Code:

```bash
claude mcp add --transport http readest https://web.readest.com/api/mcp \
  --header "Authorization: Bearer <key>"
```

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

## What an AI app can read

Everything the tools return. The MCP Server page in Settings lists the same for
users, before they make a key. `mcp-route.test.ts` fails when a tool returns a
field that is not here; add it to both lists first.

| Data | Fields | Tools |
| --- | --- | --- |
| Book | `title`, `author`, `format`, `group` | `list_books`, `get_book` |
| The book's ID, a fingerprint (partial MD5) of its file, which tells the same file apart from other editions | `book_id` | all |
| Reading | `status`, `progress_percent`, `added_at`, `updated_at` (changes when the book is read or edited) | `list_books`, `get_book` |
| Counts | `highlight_count`; `note_count` and `bookmark_count` in `get_book` | `list_books`, `get_book` |
| Metadata | `subtitle`, `publisher`, `published`, `language`, `identifier` (such as an ISBN), `subject`, `series`, `seriesIndex`, `description` | `get_book` |
| The user's notebook for the book, in full | `notebook` | `get_book` |
| Highlights, and text saved with Copy to Notebook | `text`, `note`, `color`, `page`, `created_at`, `book_title`, `book_author` | `list_highlights` |
| A web link to the book or highlight. A highlight's link has its ID and position in the book | `link` | all |

It can't read anything else Readest Cloud stores:

- book files, covers, and the text of a book that was not highlighted or copied
- bookmarks (only how many there are), drawings, entries in PDF forms
- deleted books, highlights and notes
- reading statistics, vocabulary, settings, dictionaries, fonts, bookshelves
- the account's email, plan and payments, and catalogs and other services it is
  connected to

An app that was cut off keeps what it already read, and so does its provider.

## The key

- One per account. A new key replaces the old one, which stops working at once.
- Only its SHA-256 is stored, so it can be shown only when it is made.
- It is not a session: it opens `/api/mcp` and no other route, and can't make or
  delete keys.
- `mcp_keys` and both functions are open to the service role only. The functions
  take the user id as an argument, so granting them to `authenticated` would let
  any account read any other.

## Signing in with OAuth

Readest is its own small OAuth 2.1 server for `/api/mcp`. Supabase has one too,
but its tokens are whole account sessions, and an AI app should only get to read.

| Step | Address |
| --- | --- |
| The `401` of `/api/mcp` names the resource metadata (RFC 9728) | `/.well-known/oauth-protected-resource/api/mcp` |
| That names the server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` |
| The app registers itself (RFC 7591) | `POST /api/mcp/register` |
| The user allows it | `/authorize`, which uses `/api/mcp/authorize` |
| The app trades the code, and later the refresh token | `POST /api/mcp/token` |
| The app signs itself out (RFC 7009) | `POST /api/mcp/revoke` |
| The user disconnects it | `DELETE /api/mcp/apps/<id>` |

- There is one scope, `library:read`. A token opens `/api/mcp` and no other
  route. All codes, tokens and secrets are stored as SHA-256 only.
- PKCE with `S256` is required. A redirect address must be the registered one,
  over `https`, or on the user's own device, where the port may differ. Schemes
  such as `cursor://` are refused: any app on the device can claim one.
- A code lasts 10 minutes and works once. Used again later, it ends the
  connection it made. An access token lasts an hour, and a connection ends after 180 days
  without a refresh.
- A public client gets a new refresh token each time. The one before it still
  works for a minute, in case the answer was lost. Any other one that was
  replaced ends the connection when it is used, however long ago that was, since
  two parties have its tokens: a refresh token names its connection. Google's apps are the exception:
  [they need the same token back](https://developers.google.com/connected-apps/mcp/oauth),
  so a client that redirects to `*.googleusercontent.com` keeps it, as does one
  with a secret.
- Any app can register under any name, so `/authorize` shows the address the
  answer goes to, with its path: on hosts such as `storage.googleapis.com` anyone
  can put a page. It never goes there before the user presses a button, not even
  with an error, or a link to Readest could lead anywhere. An app nobody allowed is deleted after a week.
- A Client ID Metadata Document is not supported: the server would have to fetch
  addresses that strangers give it, and the known apps can all register.
- Web AI apps open `/authorize` in a popup and listen for its answer.
  `Cross-Origin-Opener-Policy` would cut the two apart, so `src/middleware.ts`
  leaves it out there, and on `/auth/callback` while a social sign-in is on its
  way back to `/authorize`.
- Behind a reverse proxy a request names the server's own address. A self-hosted
  Readest takes its public one from `API_BASE_URL`, which the Docker setup sets.

## Protocol

The server keeps no session and never streams: each `POST` gets one JSON answer,
and `GET` gets `405`. It speaks `2026-07-28`, where every request describes
itself, and `2025-11-25` and `2025-06-18`, which start with `initialize`.

An account can make 30 requests a minute, counted apart from sync. See the
[sync throttle](sync-throttle.md).
